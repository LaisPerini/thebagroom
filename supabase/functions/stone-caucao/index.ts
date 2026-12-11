// Caução por pré-autorização no cartão de crédito via Stone (API Pagar.me v5).
//
// Ações (POST JSON):
//   { acao: "pre_autorizar", pedido_id, card_token }   -> cliente, no checkout
//   { acao: "liberar",  caucao_id }                     -> admin, cancela a pré-autorização (libera o limite)
//   { acao: "capturar", caucao_id, valor, motivo }      -> admin, cobra parte ou todo o valor autorizado
//
// Segredos necessários no Supabase (Edge Functions > Secrets):
//   STONE_SECRET_KEY            chave secreta sk_... (sk_test_... para testes)
//   CAUCAO_DIAS_VALIDADE        opcional, padrão 30 — prazo que a Stone confirmou para a captura
//
// O número do cartão nunca passa por aqui: o navegador gera um card_token direto
// na Stone com a chave pública, e esta função só recebe o token.
import { serve } from "https://deno.land/std@0.224.0/http/server.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

const corsHeaders = { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type", "Access-Control-Allow-Methods": "POST, OPTIONS" };
const supabaseUrl = Deno.env.get("SUPABASE_URL") ?? "";
const serviceRoleKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "";
const stoneSecretKey = Deno.env.get("STONE_SECRET_KEY") ?? "";
const diasValidade = Number(Deno.env.get("CAUCAO_DIAS_VALIDADE") ?? "30") || 30;
const API = "https://api.pagar.me/core/v5";

function json(body: unknown, status = 200) { return new Response(JSON.stringify(body), { status, headers: { ...corsHeaders, "Content-Type": "application/json" } }); }
const soDigitos = (v: unknown) => String(v ?? "").replace(/\D/g, "");
const centavos = (v: number) => Math.round(v * 100);

async function stone(path: string, method: string, body?: unknown, idempotencyKey?: string) {
  const headers: Record<string, string> = { Authorization: "Basic " + btoa(stoneSecretKey + ":"), "Content-Type": "application/json" };
  if (idempotencyKey) headers["Idempotency-Key"] = idempotencyKey;
  const res = await fetch(API + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await res.text();
  let data: any = {};
  try { data = text ? JSON.parse(text) : {}; } catch { data = { raw: text }; }
  return { ok: res.ok, status: res.status, data };
}

serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  if (req.method !== "POST") return json({ error: "method_not_allowed" }, 405);
  try {
    if (!supabaseUrl || !serviceRoleKey || !stoneSecretKey) return json({ error: "missing_server_configuration" }, 500);
    const token = (req.headers.get("Authorization") ?? "").replace("Bearer ", "").trim();
    if (!token) return json({ error: "login_required" }, 401);
    const supabase = createClient(supabaseUrl, serviceRoleKey);
    const { data: authData, error: authError } = await supabase.auth.getUser(token);
    if (authError || !authData.user) return json({ error: "invalid_user" }, 401);
    const user = authData.user;
    const body = await req.json();

    // ---------- Cliente: pré-autorizar no checkout ----------
    if (body.acao === "pre_autorizar") {
      const { pedido_id, card_token } = body;
      if (!pedido_id || !card_token) return json({ error: "dados_obrigatorios" }, 400);

      const { data: pedido } = await supabase.from("aluguel_pedidos")
        .select("id,numero,cliente_auth_id,status,valor_caucao_total,endereco_entrega_id,aluguel_itens(bolsas(nome))")
        .eq("id", pedido_id).single();
      if (!pedido) return json({ error: "pedido_not_found" }, 404);
      if (pedido.cliente_auth_id !== user.id) return json({ error: "forbidden" }, 403);
      if (pedido.status !== "aguardando_pagamento") return json({ error: "pedido_ja_processado" }, 409);
      const valor = Number(pedido.valor_caucao_total);
      if (!Number.isFinite(valor) || valor <= 0) return json({ caucao: "isenta" });

      const { data: cliente } = await supabase.from("validacao_clientes")
        .select("nome_completo,email,cpf,celular,endereco,numero_endereco,bairro,cidade,estado,cep,status")
        .eq("usuario_auth_id", user.id).maybeSingle();
      if (!cliente || cliente.status !== "aprovado") return json({ error: "cadastro_nao_aprovado" }, 403);

      let end: any = null;
      if (pedido.endereco_entrega_id) {
        const { data } = await supabase.from("cliente_enderecos").select("endereco,numero,bairro,cidade,estado,cep").eq("id", pedido.endereco_entrega_id).maybeSingle();
        end = data;
      }
      end = end ?? { endereco: cliente.endereco, numero: cliente.numero_endereco, bairro: cliente.bairro, cidade: cliente.cidade, estado: cliente.estado, cep: cliente.cep };

      const celular = soDigitos(cliente.celular).replace(/^55(?=\d{10,11}$)/, "");
      const item: any = Array.isArray(pedido.aluguel_itens) ? pedido.aluguel_itens[0] : null;
      const bolsaNome = item?.bolsas?.nome ?? "bolsa";

      // Reserva a linha antes de falar com a Stone: o índice único impede duas cauções ativas.
      const { data: caucao, error: insErr } = await supabase.from("caucoes")
        .insert({ pedido_id: pedido.id, provider: "stone", status: "aguardando_autorizacao", valor })
        .select("id").single();
      if (insErr || !caucao) return json({ error: "caucao_ja_em_andamento" }, 409);

      const order = {
        code: String(pedido.numero ?? pedido.id).slice(0, 52),
        customer: {
          name: cliente.nome_completo, email: cliente.email ?? user.email, type: "individual",
          document: soDigitos(cliente.cpf), document_type: "CPF",
          phones: celular.length >= 10 ? { mobile_phone: { country_code: "55", area_code: celular.slice(0, 2), number: celular.slice(2) } } : undefined,
        },
        items: [{ amount: centavos(valor), description: `Caução — ${bolsaNome}`.slice(0, 256), quantity: 1, code: "caucao" }],
        payments: [{
          payment_method: "credit_card",
          credit_card: {
            installments: 1, statement_descriptor: "THEBAGROOM", operation_type: "auth_only", card_token,
            card: { billing_address: { line_1: [end.numero, end.endereco, end.bairro].filter(Boolean).join(", "), zip_code: soDigitos(end.cep), city: end.cidade, state: end.estado, country: "BR" } },
          },
        }],
        metadata: { pedido_id: pedido.id, tipo: "caucao" },
      };

      let r: { ok: boolean; status: number; data: any };
      try { r = await stone("/orders", "POST", order, caucao.id); }
      catch (e) { r = { ok: false, status: 0, data: { erro_rede: String(e) } }; }
      const charge = r.data?.charges?.[0];
      const tx = charge?.last_transaction;
      const autorizada = r.ok && tx?.status === "authorized_pending_capture";
      const agora = new Date();
      await supabase.from("caucoes").update({
        status: autorizada ? "autorizada" : "falhou",
        provider_order_id: r.data?.id ?? null,
        provider_authorization_id: charge?.id ?? null,
        cartao_final: tx?.card?.last_four_digits ?? null,
        cartao_bandeira: tx?.card?.brand ?? null,
        autorizada_em: autorizada ? agora.toISOString() : null,
        expira_em: autorizada ? new Date(agora.getTime() + diasValidade * 864e5).toISOString() : null,
        raw_response: r.data, updated_at: agora.toISOString(),
      }).eq("id", caucao.id);

      if (!autorizada) {
        console.error("Stone pre-auth refused", r.status, tx?.status, tx?.acquirer_message);
        return json({ error: "caucao_recusada", mensagem: tx?.acquirer_message ?? null }, 402);
      }
      return json({ caucao: "autorizada", caucao_id: caucao.id, cartao_final: tx?.card?.last_four_digits ?? null });
    }

    // ---------- Admin: liberar ou capturar ----------
    if (body.acao === "liberar" || body.acao === "capturar") {
      const { data: admin } = await supabase.from("admin_users").select("auth_user_id").eq("auth_user_id", user.id).maybeSingle();
      if (!admin) return json({ error: "admin_obrigatorio" }, 403);

      const { data: caucao } = await supabase.from("caucoes").select("id,status,valor,provider,provider_authorization_id").eq("id", body.caucao_id).single();
      if (!caucao || caucao.provider !== "stone" || !caucao.provider_authorization_id) return json({ error: "caucao_not_found" }, 404);
      if (caucao.status !== "autorizada") return json({ error: "caucao_nao_autorizada" }, 409);
      const agora = new Date().toISOString();

      if (body.acao === "liberar") {
        const r = await stone(`/charges/${caucao.provider_authorization_id}`, "DELETE", undefined, `liberar-${caucao.id}`);
        if (!r.ok) { console.error("Stone cancel error", r.status, r.data); return json({ error: "stone_error", details: r.data?.message ?? null }, 502); }
        await supabase.from("caucoes").update({ status: "liberada", liberada_em: agora, raw_response: r.data, updated_at: agora }).eq("id", caucao.id);
        return json({ caucao: "liberada" });
      }

      const valor = Number(body.valor);
      if (!Number.isFinite(valor) || valor <= 0 || valor > Number(caucao.valor)) return json({ error: "valor_invalido" }, 400);
      const r = await stone(`/charges/${caucao.provider_authorization_id}/capture`, "POST", { amount: centavos(valor), code: `caucao-${caucao.id}` }, `capturar-${caucao.id}`);
      if (!r.ok) { console.error("Stone capture error", r.status, r.data); return json({ error: "stone_error", details: r.data?.message ?? null }, 502); }
      await supabase.from("caucoes").update({ status: "capturada", valor_capturado: valor, capturada_em: agora, motivo_captura: String(body.motivo ?? "").slice(0, 500) || null, raw_response: r.data, updated_at: agora }).eq("id", caucao.id);
      return json({ caucao: "capturada", valor });
    }

    return json({ error: "acao_invalida" }, 400);
  } catch (error) {
    console.error(error);
    return json({ error: "unexpected_error" }, 500);
  }
});
