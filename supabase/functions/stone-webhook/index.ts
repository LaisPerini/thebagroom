// Webhook da Stone (API Pagar.me v5): mantém pagamentos e cauções em dia quando o
// status muda depois do checkout (análise antifraude, estorno, chargeback, expiração).
//
// Cadastre no painel da Stone/Pagar.me a URL:
//   https://<projeto>.supabase.co/functions/v1/stone-webhook?token=<STONE_WEBHOOK_TOKEN>
// com os eventos de cobrança (charge.*).
//
// O conteúdo recebido não é confiado: a função só usa o id da cobrança e consulta a
// cobrança direto na API da Stone com a chave secreta.
//
// Segredos no Supabase: STONE_SECRET_KEY, STONE_WEBHOOK_TOKEN.
// Implantar com verificação de JWT desligada (a Stone não envia JWT do Supabase).
import { serve } from "https://deno.land/std@0.224.0/http/server.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { resumoCobranca, stone } from "../_shared/stone.ts";

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

function tokenValido(recebido: string, esperado: string) {
  if (!recebido || !esperado || recebido.length !== esperado.length) return false;
  let diff = 0;
  for (let i = 0; i < esperado.length; i++) diff |= recebido.charCodeAt(i) ^ esperado.charCodeAt(i);
  return diff === 0;
}

serve(async (req) => {
  if (req.method !== "POST") return json({ error: "method_not_allowed" }, 405);
  try {
    const secretKey = Deno.env.get("STONE_SECRET_KEY") ?? "", webhookToken = Deno.env.get("STONE_WEBHOOK_TOKEN") ?? "";
    const url = Deno.env.get("SUPABASE_URL") ?? "", key = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "";
    if (!secretKey || !webhookToken || !url || !key) return json({ error: "server_configuration" }, 503);
    if (!tokenValido(new URL(req.url).searchParams.get("token") ?? "", webhookToken)) return json({ error: "unauthorized" }, 401);

    let payload: any; try { payload = await req.json(); } catch { return json({ error: "invalid_json" }, 400); }
    if (!String(payload?.type ?? "").startsWith("charge.")) return json({ ignored: true });
    const chargeId = String(payload?.data?.id ?? "");
    if (!/^ch_[A-Za-z0-9]+$/.test(chargeId)) return json({ error: "invalid_charge_id" }, 400);

    const r = await stone(secretKey, `/charges/${chargeId}`, "GET");
    if (!r.ok || r.data?.id !== chargeId) return json({ error: "provider_unavailable" }, 502);
    const charge = r.data;
    const supabase = createClient(url, key);

    // Cobrança de aluguel?
    const { data: pagamento } = await supabase.from("pagamentos_aluguel").select("pedido_id").eq("provider", "stone").eq("provider_payment_id", chargeId).maybeSingle();
    if (pagamento) {
      const { data, error } = await supabase.rpc("tbr_processar_pagamento_stone", { p_charge: resumoCobranca(charge, pagamento.pedido_id) });
      if (error) { console.error("stone_webhook_database_error", error.code); return json({ error: "processing_failed" }, 500); }

      // Aluguel recusado depois da análise: libera a caução que ficou reservada.
      if (charge.status === "failed" || charge.status === "canceled") {
        const { data: pedido } = await supabase.from("aluguel_pedidos").select("status").eq("id", pagamento.pedido_id).single();
        if (pedido?.status === "aguardando_pagamento") {
          const { data: caucoes } = await supabase.from("caucoes").select("id,provider_authorization_id").eq("pedido_id", pagamento.pedido_id).eq("provider", "stone").eq("status", "autorizada");
          for (const c of caucoes ?? []) {
            const cancel = await stone(secretKey, `/charges/${c.provider_authorization_id}`, "DELETE", undefined, `liberar-${c.id}`);
            const agora = new Date().toISOString();
            if (cancel.ok) await supabase.from("caucoes").update({ status: "cancelada", liberada_em: agora, updated_at: agora }).eq("id", c.id);
            else console.error("stone_webhook_caucao_cancel_failed", cancel.status);
          }
        }
      }
      return json({ received: true, ...(data ?? {}) });
    }

    // Cobrança de caução? Só registra quando a Stone encerrar a pré-autorização por conta própria (ex.: prazo vencido).
    const { data: caucao } = await supabase.from("caucoes").select("id,status,pedido_id,provider_card_id,provider_customer_id").eq("provider", "stone").eq("provider_authorization_id", chargeId).maybeSingle();
    if (caucao) {
      if (caucao.status === "autorizada" && (charge.status === "canceled" || charge.status === "failed")) {
        const agora = new Date().toISOString();
        // Venceu antes da volta da bolsa e o cartão está salvo: agenda uma nova pré-autorização para hoje.
        const { data: pedido } = await supabase.from("aluguel_pedidos").select("status").eq("id", caucao.pedido_id).maybeSingle();
        const antesDaDevolucao = ["pagamento_aprovado", "cadastro_em_analise", "reserva_confirmada", "em_preparacao", "enviado", "em_uso", "devolucao_pendente"].includes(String(pedido?.status));
        if (antesDaDevolucao && caucao.provider_card_id && caucao.provider_customer_id) {
          await supabase.from("caucoes").update({ status: "agendada", agendada_para: new Date(Date.now() - 3 * 3600e3).toISOString().slice(0, 10), lembrete_enviado_em: agora, tentativas: 0, ultima_tentativa_em: null, ultima_falha: "Pré-autorização encerrada pela Stone; nova reserva agendada", raw_response: resumoCobranca(charge, ""), updated_at: agora }).eq("id", caucao.id).eq("status", "autorizada");
        } else {
          await supabase.from("caucoes").update({ status: "cancelada", liberada_em: agora, ultima_falha: `Encerrada pela Stone em ${new Date(Date.now() - 3 * 3600e3).toISOString().slice(0, 10).split("-").reverse().join("/")}`, raw_response: resumoCobranca(charge, ""), updated_at: agora }).eq("id", caucao.id).eq("status", "autorizada");
        }
      }
      return json({ received: true });
    }

    // Ainda não registrada: se for recente, o checkout pode não ter terminado e a Stone tenta de novo.
    // Cobranças antigas que não são do site (ex.: link de pagamento) são ignoradas.
    const criadaHa = Date.now() - new Date(charge.created_at ?? 0).getTime();
    if (criadaHa < 15 * 60 * 1000) return json({ error: "charge_not_registered_yet" }, 409);
    return json({ ignored: true });
  } catch {
    console.error("stone_webhook_unexpected_error");
    return json({ error: "processing_failed" }, 500);
  }
});
