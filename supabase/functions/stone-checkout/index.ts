// Checkout do aluguel com a Stone (API Pagar.me v5).
// Em uma única chamada: registra o aceite do contrato, cuida da caução (se houver)
// e cobra o aluguel no mesmo cartão. Se o aluguel for recusado, a caução é desfeita na hora.
//
// Caução: a pré-autorização vale cerca de CAUCAO_DIAS_VALIDADE dias. Se ela cobre o aluguel
// inteiro (até a volta da bolsa + 5 dias de conferência), é feita agora. Se a reserva for
// com antecedência, o cartão da caução fica salvo na Stone (conferido com o banco) e a
// pré-autorização é feita 3 dias antes da postagem pela função stone-caucao-agenda.
//
// Entrada (POST JSON): { pedido_id, aceite_contrato, card_token_aluguel, card_token_caucao, parcelas, valor_cobrado_esperado }
// Parcelamento: até 3x, com o acréscimo (tabela config_parcelamento) pago pela cliente.
// A caução é sempre pré-autorizada em 1x.
// Nome na fatura (máx. 13 caracteres): caução "TBAG.CAUCAO", aluguel "TBAG.ALUGUEL".
// Se a Stone recusar o ponto no nome, o pedido é refeito uma vez com espaço no lugar.
// Os tokens são gerados no navegador com a chave pública; o número do cartão
// nunca chega a esta função. São dois tokens porque cada um vale para uma única cobrança.
//
// Segredos no Supabase: STONE_SECRET_KEY, opcional CAUCAO_DIAS_VALIDADE (padrão 30), SITE_URL.
import { serve } from "https://deno.land/std@0.224.0/http/server.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { centavos, clienteStone, clienteStoneId, enderecoCobranca, hojeSP, resumoCobranca, salvarCartaoStone, somarDiasISO, stone } from "../_shared/stone.ts";

const corsHeaders = { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type", "Access-Control-Allow-Methods": "POST, OPTIONS" };
const supabaseUrl = Deno.env.get("SUPABASE_URL") ?? "";
const serviceRoleKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "";
const secretKey = Deno.env.get("STONE_SECRET_KEY") ?? "";
const diasValidade = Number(Deno.env.get("CAUCAO_DIAS_VALIDADE") ?? "30") || 30;
const siteUrl = Deno.env.get("SITE_URL") ?? "https://www.thebagroom.com.br";
const contratoAluguelVersao = "2026-12-16";
// Páginas de checkout abertas antes da atualização ainda mandam a versão anterior; o aceite é
// registrado sempre com a versão atual, que é a que o link do contrato mostra.
const versoesAceitas = [contratoAluguelVersao, "2026-07-02"];
const contratoAluguelUrl = `${siteUrl}/contrato-aluguel.html`;
const termosUsoUrl = `${siteUrl}/termos-de-uso.html`;
const textoAceiteContrato = "Li e concordo com o Contrato de Locação e Termos de Uso.";

// Cria o pedido na Stone; se o nome da fatura for recusado, tenta de novo com espaço no lugar do ponto.
async function criarPedidoStone(order: any, idem: string) {
  let r = await stone(secretKey, "/orders", "POST", order, idem);
  if (!r.ok && (r.status === 400 || r.status === 422) && /statement_descriptor/i.test(JSON.stringify(r.data ?? ""))) {
    const cc = order.payments[0].credit_card;
    cc.statement_descriptor = String(cc.statement_descriptor).replace(/\./g, " ");
    console.error("Stone recusou o nome da fatura; refazendo com", cc.statement_descriptor);
    r = await stone(secretKey, "/orders", "POST", order, `${idem}-sd`);
  }
  return r;
}

function json(body: unknown, status = 200) { return new Response(JSON.stringify(body), { status, headers: { ...corsHeaders, "Content-Type": "application/json" } }); }
function getClientIp(req: Request) { return (req.headers.get("x-forwarded-for") ?? "").split(",")[0]?.trim() || req.headers.get("cf-connecting-ip") || req.headers.get("x-real-ip") || ""; }

serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  if (req.method !== "POST") return json({ error: "method_not_allowed" }, 405);
  try {
    if (!supabaseUrl || !serviceRoleKey || !secretKey) return json({ error: "missing_server_configuration" }, 500);
    const token = (req.headers.get("Authorization") ?? "").replace("Bearer ", "").trim();
    if (!token) return json({ error: "login_required" }, 401);
    const supabase = createClient(supabaseUrl, serviceRoleKey);
    const { data: authData, error: authError } = await supabase.auth.getUser(token);
    if (authError || !authData.user) return json({ error: "invalid_user" }, 401);
    const user = authData.user;

    const { pedido_id, aceite_contrato, card_token_aluguel, card_token_caucao, parcelas: parcelasPedidas, valor_cobrado_esperado } = await req.json();
    if (!pedido_id) return json({ error: "pedido_id_required" }, 400);
    if (!aceite_contrato?.aceito) return json({ error: "contract_acceptance_required" }, 400);
    if (!versoesAceitas.includes(aceite_contrato.versao)) return json({ error: "contract_version_invalid" }, 400);

    const { data: pedido } = await supabase.from("aluguel_pedidos")
      .select("id,numero,cliente_auth_id,status,valor_total,valor_caucao_total,endereco_entrega_id,aluguel_itens(bolsas(nome))")
      .eq("id", pedido_id).single();
    if (!pedido) return json({ error: "pedido_not_found" }, 404);
    if (pedido.cliente_auth_id !== user.id) return json({ error: "forbidden" }, 403);
    if (pedido.status === "cancelado") return json({ error: "pedido_cancelado" }, 409);

    const { error: aceiteError } = await supabase.from("aceites_contratos_aluguel").upsert({ pedido_id: pedido.id, cliente_auth_id: user.id, contrato_versao: contratoAluguelVersao, contrato_url: contratoAluguelUrl, termos_url: termosUsoUrl, texto_aceite: textoAceiteContrato, ip_address: getClientIp(req), user_agent: req.headers.get("user-agent") ?? "", aceito_em: new Date().toISOString() }, { onConflict: "pedido_id,contrato_versao" });
    if (aceiteError) { console.error("Contract acceptance insert error", aceiteError); return json({ error: "contract_acceptance_record_error" }, 500); }

    const confirmadoUrl = `${siteUrl}/pedido-aluguel-confirmado.html?pedido=${encodeURIComponent(pedido.id)}`;
    const valorTotal = Number(pedido.valor_total);
    const valorCaucao = Number(pedido.valor_caucao_total) || 0;
    if (!Number.isFinite(valorTotal) || valorTotal < 0) return json({ error: "valor_total_invalid" }, 400);

    // Cortesia (cupom de 100%): mesma regra do checkout anterior, sem cartão.
    if (valorTotal === 0) {
      const { error } = await supabase.rpc("confirmar_pedido_cortesia", { p_pedido_id: pedido.id, p_cliente_auth_id: user.id });
      if (error) { console.error("Courtesy confirmation error", error); return json({ error: "cortesia_invalid" }, 409); }
      return json({ checkout_url: confirmadoUrl, cortesia: true });
    }

    if (pedido.status !== "aguardando_pagamento") return json({ error: "pedido_ja_processado" }, 409);
    if (!card_token_aluguel || (valorCaucao > 0 && !card_token_caucao)) return json({ error: "cartao_obrigatorio" }, 400);

    const { data: pagamentoExistente } = await supabase.from("pagamentos_aluguel").select("id").eq("pedido_id", pedido.id).eq("provider", "stone").in("status", ["aprovado", "pendente"]).limit(1);
    if (pagamentoExistente?.length) return json({ error: "pedido_ja_processado" }, 409);

    // Parcelamento: o servidor calcula o valor; o navegador só confirma o que mostrou à cliente.
    const parcelas = Number(parcelasPedidas ?? 1);
    if (!Number.isInteger(parcelas) || parcelas < 1 || parcelas > 3) return json({ error: "parcelas_invalidas" }, 400);
    const { data: regra } = await supabase.from("config_parcelamento").select("acrescimo_percentual,ativo").eq("parcelas", parcelas).maybeSingle();
    if (!regra?.ativo || regra.acrescimo_percentual === null) return json({ error: "parcelas_invalidas" }, 400);
    // Arredonda para cima (centavo): o acréscimo nunca some em valores pequenos. Mesma conta do checkout.
    const pctAcrescimo = Number(regra.acrescimo_percentual) || 0;
    const valorCobrado = pctAcrescimo > 0 ? Math.ceil(valorTotal * (1 + pctAcrescimo / 100) * 100 - 1e-6) / 100 : Math.round(valorTotal * 100) / 100;
    const acrescimo = Math.round((valorCobrado - valorTotal) * 100) / 100;
    if (valor_cobrado_esperado !== undefined && Math.abs(Number(valor_cobrado_esperado) - valorCobrado) > 0.009) return json({ error: "valor_parcelado_mudou" }, 409);
    const { error: parcErr } = await supabase.from("aluguel_pedidos").update({ parcelas, valor_acrescimo_parcelamento: acrescimo }).eq("id", pedido.id).eq("status", "aguardando_pagamento");
    if (parcErr) { console.error("Parcelamento update error", parcErr.code); return json({ error: "unexpected_error" }, 500); }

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

    const customer = clienteStone(cliente, user.email ?? "");
    const billing = enderecoCobranca(end);
    const item: any = Array.isArray(pedido.aluguel_itens) ? pedido.aluguel_itens[0] : null;
    const bolsaNome = item?.bolsas?.nome ?? "bolsa";
    const codigo = String(pedido.numero ?? pedido.id).slice(0, 52);
    // IP da cliente: ajuda a análise antifraude da Stone a reconhecer uma compra legítima.
    const ipBruto = getClientIp(req);
    const ipCliente = /^\d{1,3}(\.\d{1,3}){3}$/.test(ipBruto) ? ipBruto : undefined;

    // Quando fazer a caução: agora, ou agendada para 3 dias antes da postagem.
    const { data: bloqueios } = await supabase.from("bolsa_reservas").select("data_inicio,data_fim").eq("pedido_id", pedido.id);
    const inicios = (bloqueios ?? []).map((b: any) => String(b.data_inicio)).sort();
    const fins = (bloqueios ?? []).map((b: any) => String(b.data_fim)).sort();
    const hoje = hojeSP();
    const cobreTudoAgora = !inicios.length || somarDiasISO(fins[fins.length - 1], 5) <= hojeSP(diasValidade - 2);
    const agendarPara = inicios.length ? somarDiasISO(inicios[0], -3) : hoje;
    const caucaoAgendada = valorCaucao > 0 && !cobreTudoAgora && agendarPara > hoje;

    // 1a) Caução agendada: só salva e confere o cartão; nada fica reservado agora.
    let caucao: { id: string; chargeId: string | null; agendada?: boolean } | null = null;
    if (caucaoAgendada) {
      const { data: linha, error: insErr } = await supabase.from("caucoes")
        .insert({ pedido_id: pedido.id, provider: "stone", status: "aguardando_autorizacao", valor: valorCaucao }).select("id").single();
      if (insErr || !linha) return json({ error: "caucao_ja_em_andamento" }, 409);
      const customerId = await clienteStoneId(secretKey, customer);
      const cartao = customerId ? await salvarCartaoStone(secretKey, customerId, card_token_caucao, billing, `cartao-${linha.id}`) : null;
      const agora = new Date().toISOString();
      if (!customerId || !cartao?.ok) {
        await supabase.from("caucoes").update({ status: "falhou", ultima_falha: "Cartão não confirmado pelo banco no checkout", updated_at: agora }).eq("id", linha.id);
        await supabase.rpc("tbr_cancelar_pedido_nao_pago", { p_pedido_id: pedido.id, p_motivo: "Cartão da caução não confirmado; pedido cancelado e data liberada para nova tentativa" });
        return json({ error: "caucao_recusada" }, 402);
      }
      await supabase.from("caucoes").update({
        status: "agendada", agendada_para: agendarPara,
        provider_customer_id: customerId, provider_card_id: cartao.id,
        cartao_final: cartao.final, cartao_bandeira: cartao.bandeira, cartao_nome: cartao.nome, updated_at: agora,
      }).eq("id", linha.id);
      caucao = { id: linha.id, chargeId: null, agendada: true };
    }

    // 1b) Caução agora: pré-autorização (só reserva o limite).
    if (valorCaucao > 0 && !caucaoAgendada) {
      const { data: linha, error: insErr } = await supabase.from("caucoes")
        .insert({ pedido_id: pedido.id, provider: "stone", status: "aguardando_autorizacao", valor: valorCaucao }).select("id").single();
      if (insErr || !linha) return json({ error: "caucao_ja_em_andamento" }, 409);

      const r = await criarPedidoStone({
        code: codigo, customer, ip: ipCliente,
        items: [{ amount: centavos(valorCaucao), description: `Caução — ${bolsaNome}`.slice(0, 256), quantity: 1, code: "caucao" }],
        payments: [{ payment_method: "credit_card", credit_card: { installments: 1, statement_descriptor: "TBAG.CAUCAO", operation_type: "auth_only", card_token: card_token_caucao, card: { billing_address: billing } } }],
        metadata: { pedido_id: pedido.id, tipo: "caucao", caucao_id: linha.id },
      }, `caucao-${linha.id}`);
      const charge = r.data?.charges?.[0];
      const tx = charge?.last_transaction;
      const autorizada = r.ok && tx?.status === "authorized_pending_capture";
      const agora = new Date();
      await supabase.from("caucoes").update({
        status: autorizada ? "autorizada" : "falhou",
        provider_order_id: r.data?.id ?? null, provider_authorization_id: charge?.id ?? null,
        cartao_final: tx?.card?.last_four_digits ?? null, cartao_bandeira: tx?.card?.brand ?? null,
        // Nome digitado pela cliente no checkout (o banco não confere); o admin compara com o cadastro.
        cartao_nome: typeof tx?.card?.holder_name === "string" ? tx.card.holder_name.trim().slice(0, 120) || null : null,
        // Cartão e cliente na Stone: permitem renovar a caução se ela vencer durante o aluguel.
        provider_customer_id: r.data?.customer?.id ?? null, provider_card_id: tx?.card?.id ?? null,
        autorizada_em: autorizada ? agora.toISOString() : null,
        expira_em: autorizada ? new Date(agora.getTime() + diasValidade * 864e5).toISOString() : null,
        raw_response: resumoCobranca(charge, pedido.id), updated_at: agora.toISOString(),
      }).eq("id", linha.id);
      if (!autorizada) {
        console.error("Stone caução recusada", r.status, tx?.status, "antifraude:", tx?.antifraud_response?.status ?? null, tx?.acquirer_message, JSON.stringify(r.data?.errors ?? r.data?.message ?? null).slice(0, 800));
        await supabase.rpc("tbr_cancelar_pedido_nao_pago", { p_pedido_id: pedido.id, p_motivo: "Caução não aprovada; pedido cancelado e data liberada para nova tentativa" });
        return json({ error: "caucao_recusada" }, 402);
      }
      caucao = { id: linha.id, chargeId: charge?.id ?? null };
    }

    // 2) Aluguel: cobrança à vista.
    const r = await criarPedidoStone({
      code: codigo, customer, ip: ipCliente,
      items: [{ amount: centavos(valorCobrado), description: (`Aluguel — ${bolsaNome}` + (acrescimo > 0 ? ` (${parcelas}x, com acréscimo do parcelamento)` : "")).slice(0, 256), quantity: 1, code: "aluguel" }],
      payments: [{ payment_method: "credit_card", credit_card: { installments: parcelas, statement_descriptor: "TBAG.ALUGUEL", operation_type: "auth_and_capture", card_token: card_token_aluguel, card: { billing_address: billing } } }],
      metadata: { pedido_id: pedido.id, tipo: "aluguel", parcelas, acrescimo },
    }, `aluguel-${pedido.id}-${crypto.randomUUID()}`);
    const charge = r.data?.charges?.[0];
    const resumo = resumoCobranca(charge, pedido.id);

    if (charge?.id) {
      const { error } = await supabase.rpc("tbr_processar_pagamento_stone", { p_charge: resumo });
      if (error) console.error("Stone payment processing error", error.code);
    }

    const status = charge?.status;
    if (status === "paid" || status === "pending" || status === "processing") {
      return json({ checkout_url: confirmadoUrl, status });
    }

    // Aluguel recusado: caução agendada deixa de valer; a reservada é liberada na hora.
    if (caucao?.agendada) {
      await supabase.from("caucoes").update({ status: "cancelada", updated_at: new Date().toISOString() }).eq("id", caucao.id);
    }
    if (caucao?.chargeId) {
      const c = await stone(secretKey, `/charges/${caucao.chargeId}`, "DELETE", undefined, `liberar-${caucao.id}`);
      const agora = new Date().toISOString();
      await supabase.from("caucoes").update(c.ok ? { status: "cancelada", liberada_em: agora, updated_at: agora } : { motivo_captura: "Falha ao cancelar após recusa do aluguel — cancelar no painel da Stone", updated_at: agora }).eq("id", caucao.id);
      if (!c.ok) console.error("Stone: falha ao cancelar caução após recusa", c.status);
    }
    console.error("Stone aluguel recusado", r.status, status, "antifraude:", charge?.last_transaction?.antifraud_response?.status ?? null, charge?.last_transaction?.acquirer_message, JSON.stringify(r.data?.errors ?? r.data?.message ?? null).slice(0, 800));
    await supabase.rpc("tbr_cancelar_pedido_nao_pago", { p_pedido_id: pedido.id, p_motivo: "Pagamento não aprovado; pedido cancelado e data liberada para nova tentativa" });
    return json({ error: "pagamento_recusado" }, 402);
  } catch (error) {
    console.error(error);
    return json({ error: "unexpected_error" }, 500);
  }
});
