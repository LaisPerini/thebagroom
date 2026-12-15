// Caução agendada e renovação (Stone / API Pagar.me v5).
//
// A caução de reservas feitas com antecedência não é reservada no checkout: o cartão fica
// salvo na Stone e a pré-autorização é feita 3 dias antes da postagem (ver stone-checkout).
//
// Ações (POST JSON):
//   { acao: "rodar" }                               -> pg_cron, 1x por dia (segredo EMAIL_WORKER_SECRET):
//        1) avisa a cliente 2 dias antes da reserva da caução;
//        2) faz as pré-autorizações agendadas que chegaram no dia (e tenta de novo as recusadas);
//        3) renova cauções que vencem em até 3 dias com o aluguel ainda em andamento;
//        0) antes de tudo, confere na Stone as cauções reservadas: se a Stone encerrou alguma
//           sozinha (ex.: prazo da pré-autorização), grava a data (não depende do webhook).
//   { acao: "trocar_cartao", pedido_id, card_token } -> a cliente (logada) informa outro cartão;
//        se a data da reserva já chegou, a pré-autorização é feita na hora.
//   { acao: "autorizar_agora", caucao_id }           -> admin: faz a pré-autorização agendada agora.
//
// E-mails (Resend), no mesmo visual dos outros avisos; cada um sai uma vez (tbr_notificacoes_aluguel).
// Segredos: STONE_SECRET_KEY, EMAIL_WORKER_SECRET, RESEND_API_KEY, EMAIL_FROM, ADMIN_NOTIFICATION_EMAIL,
// opcional CAUCAO_DIAS_VALIDADE (padrão 30) e SITE_URL.
import { createClient, SupabaseClient } from "https://esm.sh/@supabase/supabase-js@2";
import { clienteStone, clienteStoneId, enderecoCobranca, hojeSP, preAutorizarCartaoSalvo, resumoCobranca, salvarCartaoStone, somarDiasISO, stone } from "../_shared/stone.ts";

const corsHeaders = { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type", "Access-Control-Allow-Methods": "POST, OPTIONS" };
const supabaseUrl = Deno.env.get("SUPABASE_URL") ?? "";
const serviceRoleKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "";
const secretKey = Deno.env.get("STONE_SECRET_KEY") ?? "";
const workerSecret = Deno.env.get("EMAIL_WORKER_SECRET") ?? "";
const diasValidade = Number(Deno.env.get("CAUCAO_DIAS_VALIDADE") ?? "30") || 30;
const resendApiKey = Deno.env.get("RESEND_API_KEY") ?? "";
const emailFrom = Deno.env.get("EMAIL_FROM") ?? "";
const adminEmail = Deno.env.get("ADMIN_NOTIFICATION_EMAIL") ?? "";
const siteUrl = (Deno.env.get("SITE_URL") ?? "https://www.thebagroom.com.br").replace(/\/$/, "");
const WHATSAPP = "https://wa.me/5513996904227";

// Pedidos pagos que ainda não terminaram: a caução precisa estar valendo.
const EM_ANDAMENTO = ["pagamento_aprovado", "cadastro_em_analise", "reserva_confirmada", "em_preparacao", "enviado", "em_uso", "devolucao_pendente", "devolvido"];
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { ...corsHeaders, "Content-Type": "application/json" } });

// ---------- e-mails ----------
const t = (v: unknown) => String(v ?? "").trim();
const esc = (v: unknown) => t(v).replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;");
const brl = (v: unknown) => Number(v || 0).toLocaleString("pt-BR", { style: "currency", currency: "BRL" });
const dataBR = (iso: unknown) => (t(iso) ? t(iso).slice(0, 10).split("-").reverse().join("/") : "-");
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const linha = (k: string, v: string) => `<tr><td style="padding:8px 0;color:#7a7268;font-size:12px;letter-spacing:.08em;text-transform:uppercase;width:140px;vertical-align:top">${k}</td><td style="padding:8px 0;font-size:15px;color:#1a1714">${v}</td></tr>`;
const botao = (href: string, txt: string) => `<p style="margin:28px 0 0"><a href="${href}" style="display:inline-block;background:#1a1714;color:#fff;text-decoration:none;padding:14px 24px;font-size:11px;letter-spacing:.16em;text-transform:uppercase;font-weight:bold">${txt}</a></p>`;
const paragrafo = (txt: string) => `<p style="margin:0 0 14px;font-size:15px;line-height:1.6;color:#1a1714">${txt}</p>`;
const moldura = (rotulo: string, titulo: string, corpo: string, rodape = true) => `
<div style="background:#f6f3ee;padding:32px 16px;font-family:Arial,Helvetica,sans-serif">
  <div style="max-width:560px;margin:0 auto;background:#fff;border:1px solid #e7e1d8;padding:32px">
    <p style="margin:0 0 6px;font-size:11px;letter-spacing:.24em;text-transform:uppercase;color:#7a7268">${rotulo}</p>
    <h1 style="margin:0 0 20px;font-family:'DM Serif Display',Georgia,serif;font-weight:400;font-size:28px;line-height:1.15;color:#1a1714">${titulo}</h1>
    ${corpo}
  </div>
  ${rodape ? `<p style="max-width:560px;margin:18px auto 0;text-align:center;font-size:11px;letter-spacing:.2em;text-transform:uppercase;color:#7a7268">The Bag Room · <a href="${siteUrl}" style="color:#7a7268">thebagroom.com.br</a></p>` : ""}
</div>`;

async function enviarUmaVez(db: SupabaseClient, pedidoId: string, tipo: string, para: string, assunto: string, html: string) {
  if (!resendApiKey || !emailFrom || !EMAIL.test(para)) return "sem_email";
  const { error: dup } = await db.from("tbr_notificacoes_aluguel").insert({ pedido_id: pedidoId, tipo });
  if (dup) return "ja_enviado";
  try {
    const resp = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: { Authorization: `Bearer ${resendApiKey}`, "Content-Type": "application/json", "Idempotency-Key": `aluguel-${tipo}-${pedidoId}` },
      body: JSON.stringify({ from: emailFrom, to: [para], subject: assunto, html }), signal: AbortSignal.timeout(10000),
    });
    if (!resp.ok) throw new Error("provider_" + resp.status);
    return "enviado";
  } catch (e) {
    console.error("email_caucao_falhou", tipo, pedidoId, e instanceof Error ? e.message : e);
    await db.from("tbr_notificacoes_aluguel").delete().eq("pedido_id", pedidoId).eq("tipo", tipo);
    return "falhou";
  }
}

async function dadosEmail(db: SupabaseClient, caucaoId: string) {
  const { data: c } = await db.from("caucoes").select("id,pedido_id,status,valor,agendada_para,cartao_final,cartao_bandeira,provider_card_id,ultima_falha,expira_em").eq("id", caucaoId).maybeSingle();
  if (!c) return null;
  const { data: p } = await db.from("aluguel_pedidos").select("id,numero,cliente_auth_id,aluguel_itens(data_inicio,bolsas(nome,marca,imagem_capa_url))").eq("id", c.pedido_id).maybeSingle();
  if (!p) return null;
  const { data: cad } = await db.from("validacao_clientes").select("nome_completo,email,celular").eq("usuario_auth_id", p.cliente_auth_id).order("created_date", { ascending: false }).limit(1).maybeSingle();
  let email = t(cad?.email);
  if (!EMAIL.test(email)) { const { data } = await db.auth.admin.getUserById(p.cliente_auth_id); email = t(data?.user?.email); }
  const item: any = Array.isArray(p.aluguel_itens) ? p.aluguel_itens[0] : null;
  const b = item?.bolsas, n = t(b?.nome), m = t(b?.marca);
  const titulo = !n ? (m || "bolsa") : (m && !n.toLowerCase().includes(m.toLowerCase()) ? `${m} ${n}` : n);
  const capa = t(b?.imagem_capa_url);
  const foto = /^https:\/\//.test(capa) ? `<p style="margin:6px 0 18px;text-align:center"><img src="${esc(capa)}" alt="" width="240" style="display:inline-block;width:240px;max-width:100%;height:auto;background:#f6f4f0;border:0"></p>` : "";
  return { c, p, email, nome: t(cad?.nome_completo) || "Cliente", primeiro: t(cad?.nome_completo).split(/\s+/)[0] || "", celular: t(cad?.celular), titulo, foto, numero: t(p.numero) || p.id.slice(0, 8) };
}
const cartaoTxt = (c: any) => c.cartao_final ? `no seu cartão ${[t(c.cartao_bandeira), "final " + t(c.cartao_final)].filter(Boolean).map(esc).join(" ")}` : "no cartão informado no aluguel";
const linkCartao = (pedidoId: string) => `${siteUrl}/caucao-cartao.html?pedido=${encodeURIComponent(pedidoId)}`;

async function avisar(db: SupabaseClient, acao: string, caucaoId: string) {
  try {
    const x = await dadosEmail(db, caucaoId);
    if (!x) return false;
    const { c } = x;
    const ola = x.primeiro ? `Olá, ${esc(x.primeiro)}.` : "Olá.";
    if (acao === "caucao_lembrete") {
      const corpo = `
        ${paragrafo(`${ola} O aluguel da sua <strong>${esc(x.titulo)}</strong> está chegando.`)}
        ${x.foto}
        ${paragrafo(`Em <strong>${dataBR(c.agendada_para)}</strong> vamos fazer a pré-autorização da caução de <strong>${brl(c.valor)}</strong> ${cartaoTxt(c)}. Não é uma cobrança: o valor só fica reservado no limite do cartão e é liberado depois da devolução e da conferência da bolsa, como prevê o contrato.`)}
        ${paragrafo("Para a bolsa seguir para envio, deixe esse limite disponível no cartão. Se preferir usar outro cartão de crédito, é só atualizar antes dessa data.")}
        ${botao(linkCartao(c.pedido_id), "Usar outro cartão")}`;
      const r = await enviarUmaVez(db, c.pedido_id, `caucao_lembrete_${c.agendada_para}`, x.email,
        `Caução da sua ${x.titulo}: reserva em ${dataBR(c.agendada_para)}`, moldura("The Bag Room · Caução", "Sua caução será reservada em breve", corpo));
      return r === "enviado" || r === "ja_enviado";
    }
    const tabelaLoja = (extra: string) => `<table style="width:100%;border-collapse:collapse">
      ${linha("Pedido", esc(x.numero))}${linha("Bolsa", esc(x.titulo))}
      ${linha("Cliente", `${esc(x.nome)}<br>${esc(x.email)} · ${esc(x.celular || "-")}`)}
      ${extra}${linha("Motivo", esc(c.ultima_falha || "-"))}</table>`;
    if (acao === "caucao_recusada") {
      const corpo = `
        ${paragrafo(`${ola} Tentamos fazer a pré-autorização da caução de <strong>${brl(c.valor)}</strong> ${cartaoTxt(c)}, para o aluguel da sua <strong>${esc(x.titulo)}</strong>, mas o banco não aprovou. Normalmente é falta de limite disponível.`)}
        ${paragrafo("Para a bolsa ser enviada, precisamos da caução. Você pode liberar limite nesse cartão (tentamos de novo amanhã) ou informar outro cartão de crédito agora. Pedimos que resolva em até <strong>48 horas</strong>; depois desse prazo o aluguel pode ser cancelado, com devolução integral do valor pago.")}
        ${botao(linkCartao(c.pedido_id), "Informar outro cartão")}
        ${paragrafo(`<span style="font-size:13px;color:#7a7268">Se precisar de ajuda, fale com a curadoria pelo <a href="${WHATSAPP}" style="color:#1a1714">WhatsApp</a>.</span>`)}`;
      const tipo = `caucao_recusada_${c.provider_card_id || "cartao"}`;
      await enviarUmaVez(db, c.pedido_id, tipo, x.email, `Precisamos da caução da sua ${x.titulo}`, moldura("The Bag Room · Caução", "A caução não foi aprovada", corpo));
      await enviarUmaVez(db, c.pedido_id, `${tipo}_loja`, adminEmail, `Caução recusada — pedido ${x.numero}`,
        moldura("Admin · Caução", "Caução recusada", tabelaLoja(linha("Caução", `${brl(c.valor)} · ${cartaoTxt(c)}`)) +
          paragrafo("A cliente recebeu um e-mail com o link para trocar o cartão e o sistema tenta de novo amanhã. Não envie a bolsa sem a caução aprovada."), false));
      return true;
    }
    if (acao === "caucao_renovacao_falhou") {
      await enviarUmaVez(db, c.pedido_id, `caucao_renovacao_${new Date().toISOString().slice(0, 10)}`, adminEmail, `Caução não renovada — pedido ${x.numero}`,
        moldura("Admin · Caução", "A renovação da caução falhou", tabelaLoja(linha("Caução atual", `${brl(c.valor)} · vence em ${dataBR(c.expira_em)}`)) +
          paragrafo("A caução atual continua valendo até o vencimento. O sistema tenta renovar de novo amanhã; se continuar falhando, fale com a cliente."), false));
      return true;
    }
    return false;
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

  // 0) Conferência na Stone das cauções reservadas.
  const { data: reservadas } = await db.from("caucoes").select("id,pedido_id,autorizada_em,provider_authorization_id,provider_card_id,provider_customer_id,aluguel_pedidos!inner(status)")
    .eq("status", "autorizada").eq("provider", "stone").not("provider_authorization_id", "is", null);
  resultado.encerradas_pela_stone = [];
  for (const c of reservadas ?? []) {
    const r = await stone(secretKey, `/charges/${c.provider_authorization_id}`, "GET");
    if (!r.ok || !["canceled", "failed"].includes(String(r.data?.status))) continue;
    const agora = new Date().toISOString();
    const dias = c.autorizada_em ? Math.round((Date.now() - new Date(c.autorizada_em).getTime()) / 864e5) : null;
    const nota = `Encerrada pela Stone em ${dataBR(hoje)}${dias !== null ? ` (${dias} dias depois da reserva)` : ""}`;
    const statusPedido = String((c as any).aluguel_pedidos?.status ?? "");
    const antesDaDevolucao = EM_ANDAMENTO.filter((s) => s !== "devolvido").includes(statusPedido);
    if (antesDaDevolucao && c.provider_card_id && c.provider_customer_id) {
      // Aluguel ainda em andamento e cartão salvo: nova reserva hoje mesmo (passo 2 abaixo).
      await db.from("caucoes").update({ status: "agendada", agendada_para: hoje, lembrete_enviado_em: agora, tentativas: 0, ultima_tentativa_em: null, ultima_falha: `${nota}; nova reserva agendada`, raw_response: resumoCobranca(r.data, c.pedido_id), updated_at: agora }).eq("id", c.id).eq("status", "autorizada");
    } else {
      await db.from("caucoes").update({ status: "cancelada", liberada_em: agora, ultima_falha: nota, raw_response: resumoCobranca(r.data, c.pedido_id), updated_at: agora }).eq("id", c.id).eq("status", "autorizada");
    }
    (resultado.encerradas_pela_stone as string[]).push(c.id);
  }

  // 1) Aviso 2 dias antes.
  const { data: avisos } = await db.from("caucoes").select(campos).eq("status", "agendada").is("lembrete_enviado_em", null)
    .gt("agendada_para", hoje).lte("agendada_para", somarDiasISO(hoje, 2)).in("aluguel_pedidos.status", EM_ANDAMENTO);
  for (const c of avisos ?? []) {
    if (await avisar(db, "caucao_lembrete", c.id)) {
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
      if (Number(c.tentativas || 0) === 0) await avisar(db, "caucao_recusada", c.id);
    }
  }

  // 3) Renovação das que vencem em até 3 dias com o aluguel em andamento.
  const { data: vencendo } = await db.from("caucoes").select(campos).eq("status", "autorizada").eq("provider", "stone")
    .not("provider_card_id", "is", null).lte("expira_em", new Date(Date.now() + 3 * 864e5).toISOString()).in("aluguel_pedidos.status", EM_ANDAMENTO);
  for (const c of vencendo ?? []) {
    if (c.ultima_tentativa_em && String(c.ultima_tentativa_em).slice(0, 10) === new Date().toISOString().slice(0, 10)) continue;
    if (await renovar(db, c)) (resultado.renovadas as string[]).push(c.id);
    else { (resultado.renovacao_falhou as string[]).push(c.id); await avisar(db, "caucao_renovacao_falhou", c.id); }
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
