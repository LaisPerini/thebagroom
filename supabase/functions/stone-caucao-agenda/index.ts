// Caução agendada e renovação (Stone / API Pagar.me v5).
//
// A caução de reservas feitas com antecedência não é reservada no checkout: o cartão fica
// salvo na Stone e a pré-autorização é feita 3 dias antes da postagem (ver stone-checkout).
//
// Ações (POST JSON):
//   { acao: "rodar" }                               -> pg_cron, 1x por dia (segredo EMAIL_WORKER_SECRET):
//        1) avisa a cliente 2 dias antes da reserva da caução;
//        2) faz as pré-autorizações agendadas que chegaram no dia (e tenta de novo as recusadas);
//        3) renova cauções que vencem em até 3 dias com o aluguel ainda em andamento.
//   { acao: "trocar_cartao", pedido_id, card_token } -> a cliente (logada) informa outro cartão;
//        se a data da reserva já chegou, a pré-autorização é feita na hora.
//   { acao: "autorizar_agora", caucao_id }           -> admin: faz a pré-autorização agendada agora.
//
// E-mails: enviados pela função notificar-novo-aluguel (mesmo visual dos outros avisos).
// Segredos: STONE_SECRET_KEY, EMAIL_WORKER_SECRET, opcional CAUCAO_DIAS_VALIDADE (padrão 30).
import { createClient, SupabaseClient } from "https://esm.sh/@supabase/supabase-js@2";
import { clienteStone, clienteStoneId, enderecoCobranca, hojeSP, preAutorizarCartaoSalvo, resumoCobranca, salvarCartaoStone, somarDiasISO, stone } from "../_shared/stone.ts";

const corsHeaders = { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type", "Access-Control-Allow-Methods": "POST, OPTIONS" };
const supabaseUrl = Deno.env.get("SUPABASE_URL") ?? "";
const serviceRoleKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "";
const secretKey = Deno.env.get("STONE_SECRET_KEY") ?? "";
const workerSecret = Deno.env.get("EMAIL_WORKER_SECRET") ?? "";
const diasValidade = Number(Deno.env.get("CAUCAO_DIAS_VALIDADE") ?? "30") || 30;

// Pedidos pagos que ainda não terminaram: a caução precisa estar valendo.
const EM_ANDAMENTO = ["pagamento_aprovado", "cadastro_em_analise", "reserva_confirmada", "em_preparacao", "enviado", "em_uso", "devolucao_pendente", "devolvido"];
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { ...corsHeaders, "Content-Type": "application/json" } });

async function avisar(acao: string, caucaoId: string) {
  try {
    const r = await fetch(`${supabaseUrl}/functions/v1/notificar-novo-aluguel`, {
      method: "POST", headers: { "Content-Type": "application/json", Authorization: `Bearer ${workerSecret}` },
      body: JSON.stringify({ acao, caucao_id: caucaoId }), signal: AbortSignal.timeout(20000),
    });
    return r.ok;
  } catch (e) { console.error("aviso_caucao_falhou", acao, e instanceof Error ? e.message : e); return false; }
}

async function pedidoDaCaucao(db: SupabaseClient, pedidoId: string) {
  const { data } = await db.from("aluguel_pedidos").select("id,numero,status,aluguel_itens(bolsas(nome))").eq("id", pedidoId).maybeSingle();
  return data as any;
}

// Faz a pré-autorização no cartão salvo e grava o resultado.
async function autorizar(db: SupabaseClient, c: any, origem: string) {
  const pedido = await pedidoDaCaucao(db, c.pedido_id);
  const item = Array.isArray(pedido?.aluguel_itens) ? pedido.aluguel_itens[0] : null;
  const agora = new Date();
  const tentativa = Number(c.tentativas || 0) + 1;
  const r = await preAutorizarCartaoSalvo(secretKey, {
    customerId: c.provider_customer_id, cardId: c.provider_card_id, valor: Number(c.valor),
    codigo: String(pedido?.numero ?? c.pedido_id), descricao: `Caução — ${item?.bolsas?.nome ?? "bolsa"}`,
    metadata: { pedido_id: c.pedido_id, tipo: "caucao", caucao_id: c.id, origem },
  }, `caucao-${c.id}-${c.provider_card_id}-${tentativa}`);
  if (r.autorizada) {
    await db.from("caucoes").update({
      status: "autorizada", provider_order_id: r.orderId, provider_authorization_id: r.chargeId,
      autorizada_em: agora.toISOString(), expira_em: new Date(agora.getTime() + diasValidade * 864e5).toISOString(),
      tentativas: tentativa, ultima_tentativa_em: agora.toISOString(), ultima_falha: null,
      raw_response: resumoCobranca(r.charge, c.pedido_id), updated_at: agora.toISOString(),
    }).eq("id", c.id).eq("status", "agendada");
    return true;
  }
  await db.from("caucoes").update({ tentativas: tentativa, ultima_tentativa_em: agora.toISOString(), ultima_falha: r.motivo, updated_at: agora.toISOString() }).eq("id", c.id);
  return false;
}

// Renova: nova pré-autorização no mesmo cartão e, só depois, cancela a antiga.
async function renovar(db: SupabaseClient, c: any) {
  const pedido = await pedidoDaCaucao(db, c.pedido_id);
  const item = Array.isArray(pedido?.aluguel_itens) ? pedido.aluguel_itens[0] : null;
  const agora = new Date();
  const r = await preAutorizarCartaoSalvo(secretKey, {
    customerId: c.provider_customer_id, cardId: c.provider_card_id, valor: Number(c.valor),
    codigo: String(pedido?.numero ?? c.pedido_id), descricao: `Caução (renovação) — ${item?.bolsas?.nome ?? "bolsa"}`,
    metadata: { pedido_id: c.pedido_id, tipo: "caucao", caucao_id: c.id, origem: "renovacao" },
  }, `renovar-${c.id}-${c.provider_authorization_id}`);
  if (!r.autorizada) {
    await db.from("caucoes").update({ ultima_tentativa_em: agora.toISOString(), ultima_falha: `Renovação recusada: ${r.motivo}`, updated_at: agora.toISOString() }).eq("id", c.id);
    return false;
  }
  const antiga = c.provider_authorization_id;
  await db.from("caucoes").update({
    provider_order_id: r.orderId, provider_authorization_id: r.chargeId,
    autorizada_em: agora.toISOString(), expira_em: new Date(agora.getTime() + diasValidade * 864e5).toISOString(),
    ultima_tentativa_em: agora.toISOString(), ultima_falha: null,
    raw_response: resumoCobranca(r.charge, c.pedido_id), updated_at: agora.toISOString(),
  }).eq("id", c.id);
  if (antiga) {
    const d = await stone(secretKey, `/charges/${antiga}`, "DELETE", undefined, `liberar-antiga-${c.id}-${antiga}`);
    if (!d.ok) console.error("Stone: renovação feita, mas a pré-autorização antiga não foi cancelada", antiga, d.status);
  }
  return true;
}

async function rodar(db: SupabaseClient) {
  const hoje = hojeSP();
  const resultado: Record<string, unknown> = { lembretes: [], autorizadas: [], recusadas: [], renovadas: [], renovacao_falhou: [] };
  const campos = "id,pedido_id,status,valor,agendada_para,lembrete_enviado_em,tentativas,ultima_tentativa_em,provider_customer_id,provider_card_id,provider_authorization_id,expira_em,aluguel_pedidos!inner(status)";

  // 1) Aviso 2 dias antes.
  const { data: avisos } = await db.from("caucoes").select(campos).eq("status", "agendada").is("lembrete_enviado_em", null)
    .gt("agendada_para", hoje).lte("agendada_para", somarDiasISO(hoje, 2)).in("aluguel_pedidos.status", EM_ANDAMENTO);
  for (const c of avisos ?? []) {
    if (await avisar("caucao_lembrete", c.id)) {
      await db.from("caucoes").update({ lembrete_enviado_em: new Date().toISOString() }).eq("id", c.id);
      (resultado.lembretes as string[]).push(c.id);
    }
  }

  // 2) Pré-autorizações do dia (e novas tentativas das recusadas, 1x por dia).
  const { data: doDia } = await db.from("caucoes").select(campos).eq("status", "agendada").lte("agendada_para", hoje).in("aluguel_pedidos.status", EM_ANDAMENTO);
  for (const c of doDia ?? []) {
    if (!c.provider_customer_id || !c.provider_card_id) continue;
    if (c.ultima_tentativa_em && String(c.ultima_tentativa_em).slice(0, 10) === new Date().toISOString().slice(0, 10)) continue;
    if (await autorizar(db, c, "agendada")) (resultado.autorizadas as string[]).push(c.id);
    else {
      (resultado.recusadas as string[]).push(c.id);
      if (Number(c.tentativas || 0) === 0) await avisar("caucao_recusada", c.id);
    }
  }

  // 3) Renovação das que vencem em até 3 dias com o aluguel em andamento.
  const { data: vencendo } = await db.from("caucoes").select(campos).eq("status", "autorizada").eq("provider", "stone")
    .not("provider_card_id", "is", null).lte("expira_em", new Date(Date.now() + 3 * 864e5).toISOString()).in("aluguel_pedidos.status", EM_ANDAMENTO);
  for (const c of vencendo ?? []) {
    if (c.ultima_tentativa_em && String(c.ultima_tentativa_em).slice(0, 10) === new Date().toISOString().slice(0, 10)) continue;
    if (await renovar(db, c)) (resultado.renovadas as string[]).push(c.id);
    else { (resultado.renovacao_falhou as string[]).push(c.id); await avisar("caucao_renovacao_falhou", c.id); }
  }
  return resultado;
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  if (req.method !== "POST") return json({ error: "method_not_allowed" }, 405);
  if (!supabaseUrl || !serviceRoleKey || !secretKey) return json({ error: "missing_server_configuration" }, 500);
  const db = createClient(supabaseUrl, serviceRoleKey);
  let body: any = {};
  try { body = await req.json(); } catch { return json({ error: "invalid_json" }, 400); }
  const bearer = (req.headers.get("Authorization") ?? "").replace("Bearer ", "").trim();

  try {
    if (body?.acao === "rodar") {
      if (!workerSecret || bearer !== workerSecret) return json({ error: "unauthorized" }, 401);
      return json(await rodar(db));
    }

    // As outras ações exigem login.
    if (!bearer) return json({ error: "login_required" }, 401);
    const { data: authData, error: authError } = await db.auth.getUser(bearer);
    if (authError || !authData.user) return json({ error: "invalid_user" }, 401);
    const user = authData.user;

    if (body?.acao === "autorizar_agora") {
      const { data: admin } = await db.from("admin_users").select("auth_user_id").eq("auth_user_id", user.id).maybeSingle();
      if (!admin) return json({ error: "admin_obrigatorio" }, 403);
      const { data: c } = await db.from("caucoes").select("*").eq("id", String(body.caucao_id ?? "")).maybeSingle();
      if (!c || c.status !== "agendada") return json({ error: "caucao_nao_agendada" }, 409);
      if (!c.provider_customer_id || !c.provider_card_id) return json({ error: "sem_cartao_salvo" }, 409);
      const ok = await autorizar(db, c, "admin");
      return ok ? json({ caucao: "autorizada" }) : json({ error: "caucao_recusada" }, 402);
    }

    if (body?.acao === "trocar_cartao") {
      const pedidoId = String(body.pedido_id ?? "");
      if (!UUID.test(pedidoId) || !body.card_token) return json({ error: "dados_invalidos" }, 400);
      const { data: pedido } = await db.from("aluguel_pedidos").select("id,cliente_auth_id,status,endereco_entrega_id").eq("id", pedidoId).maybeSingle();
      if (!pedido || pedido.cliente_auth_id !== user.id) return json({ error: "forbidden" }, 403);
      if (!EM_ANDAMENTO.includes(pedido.status)) return json({ error: "pedido_encerrado" }, 409);
      const { data: c } = await db.from("caucoes").select("*").eq("pedido_id", pedidoId).eq("provider", "stone").eq("status", "agendada").order("created_at", { ascending: false }).limit(1).maybeSingle();
      if (!c) return json({ error: "caucao_nao_pendente" }, 409);

      const { data: cliente } = await db.from("validacao_clientes").select("nome_completo,email,cpf,celular,endereco,numero_endereco,bairro,cidade,estado,cep")
        .eq("usuario_auth_id", user.id).order("created_date", { ascending: false }).limit(1).maybeSingle();
      if (!cliente) return json({ error: "cadastro_nao_encontrado" }, 403);
      let end: any = null;
      if (pedido.endereco_entrega_id) ({ data: end } = await db.from("cliente_enderecos").select("endereco,numero,bairro,cidade,estado,cep").eq("id", pedido.endereco_entrega_id).maybeSingle());
      end = end ?? { endereco: cliente.endereco, numero: cliente.numero_endereco, bairro: cliente.bairro, cidade: cliente.cidade, estado: cliente.estado, cep: cliente.cep };

      const customerId = c.provider_customer_id || await clienteStoneId(secretKey, clienteStone(cliente, user.email ?? ""));
      if (!customerId) return json({ error: "stone_error" }, 502);
      const cartao = await salvarCartaoStone(secretKey, customerId, String(body.card_token), enderecoCobranca(end), `troca-${c.id}-${crypto.randomUUID()}`);
      if (!cartao.ok) return json({ error: "cartao_recusado" }, 402);
      const atualizado = { ...c, provider_customer_id: customerId, provider_card_id: cartao.id, tentativas: 0, ultima_tentativa_em: null };
      await db.from("caucoes").update({
        provider_customer_id: customerId, provider_card_id: cartao.id, cartao_final: cartao.final, cartao_bandeira: cartao.bandeira, cartao_nome: cartao.nome,
        ultima_falha: null, updated_at: new Date().toISOString(),
      }).eq("id", c.id);
      if (c.agendada_para && String(c.agendada_para) > hojeSP()) return json({ caucao: "agendada", agendada_para: c.agendada_para, cartao_final: cartao.final });
      const ok = await autorizar(db, atualizado, "troca_cartao");
      return ok ? json({ caucao: "autorizada", cartao_final: cartao.final }) : json({ error: "caucao_recusada" }, 402);
    }

    return json({ error: "acao_invalida" }, 400);
  } catch (e) {
    console.error("stone_caucao_agenda_erro", e instanceof Error ? e.message : e);
    return json({ error: "unexpected_error" }, 500);
  }
});
