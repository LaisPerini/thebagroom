// E-mails de aluguel da The Bag Room.
// 1) { pedido_id }  -> chamado pelo gatilho tbr_avisar_novo_aluguel quando o aluguel é pago/confirmado:
//    avisa a loja e manda a confirmação para a cliente.
// 2) { acao: "lembretes" } -> chamado 1x por dia (pg_cron): lembra a cliente que a devolução é amanhã
//    e pede a avaliação de quem já devolveu a bolsa.
// 3) { acao: "pagamentos_pendentes" } -> de hora em hora (pg_cron): lembra quem fez o pedido e não pagou
//    e quem deixou uma bolsa na sacola (cliente logada) sem finalizar; e avisa quem pediu "avise-me" quando a data libera.
// 4) { acao: "indicacao", cupom_id } -> a amiga indicada alugou: envia o cupom de agradecimento para quem indicou.
// 5) { acao: "rastreio", rastreio_id } -> código de envio salvo no admin: "Sua bolsa está a caminho".
// 6) { acao: "devolvido", pedido_id } -> pedido marcado como devolvido: "Recebemos sua bolsa".
// 7) { acao: "caucao_lembrete" | "caucao_recusada" | "caucao_renovacao_falhou", caucao_id } -> avisos da caução agendada (stone-caucao-agenda).
// Cada e-mail sai uma única vez por pedido (tabela tbr_notificacoes_aluguel, chave pedido_id + tipo).
// Só aceita chamadas com o segredo do disparador (EMAIL_WORKER_SECRET).
import { createClient, SupabaseClient } from "https://esm.sh/@supabase/supabase-js@2";

const resendApiKey = Deno.env.get("RESEND_API_KEY") ?? "";
const adminEmail = Deno.env.get("ADMIN_NOTIFICATION_EMAIL") ?? "";
const emailFrom = Deno.env.get("EMAIL_FROM") ?? "";
const workerSecret = Deno.env.get("EMAIL_WORKER_SECRET") ?? "";
const siteUrl = (Deno.env.get("SITE_URL") ?? "https://www.thebagroom.com.br").replace(/\/$/, "");
const WHATSAPP = "https://wa.me/5513996904227";
const PAGOS = ["pagamento_aprovado", "reserva_confirmada", "em_preparacao", "enviado", "em_uso"];
const RESERVA_ENCERRADA = ["cancelada", "devolvida", "caucao_liberada", "bloqueio_manual", "aguardando_pagamento"];

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
const t = (v: unknown) => String(v ?? "").trim();
const esc = (v: unknown) =>
  t(v).replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;");
const brl = (v: unknown) => Number(v || 0).toLocaleString("pt-BR", { style: "currency", currency: "BRL" });
const dataBR = (iso: unknown) => (t(iso) ? t(iso).slice(0, 10).split("-").reverse().join("/") : "-");
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

// ---------- visual dos e-mails ----------
const linha = (k: string, v: string) =>
  `<tr><td style="padding:8px 0;color:#7a7268;font-size:12px;letter-spacing:.08em;text-transform:uppercase;width:140px;vertical-align:top">${k}</td><td style="padding:8px 0;font-size:15px;color:#1a1714">${v}</td></tr>`;
const botao = (href: string, txt: string) =>
  `<p style="margin:28px 0 0"><a href="${href}" style="display:inline-block;background:#1a1714;color:#fff;text-decoration:none;padding:14px 24px;font-size:11px;letter-spacing:.16em;text-transform:uppercase;font-weight:bold">${txt}</a></p>`;
const moldura = (rotulo: string, titulo: string, corpo: string, rodape = true) => `
<div style="background:#f6f3ee;padding:32px 16px;font-family:Arial,Helvetica,sans-serif">
  <div style="max-width:560px;margin:0 auto;background:#fff;border:1px solid #e7e1d8;padding:32px">
    <p style="margin:0 0 6px;font-size:11px;letter-spacing:.24em;text-transform:uppercase;color:#7a7268">${rotulo}</p>
    <h1 style="margin:0 0 20px;font-family:'DM Serif Display',Georgia,serif;font-weight:400;font-size:28px;line-height:1.15;color:#1a1714">${titulo}</h1>
    ${corpo}
  </div>
  ${rodape ? `<p style="max-width:560px;margin:18px auto 0;text-align:center;font-size:11px;letter-spacing:.2em;text-transform:uppercase;color:#7a7268">The Bag Room · <a href="${siteUrl}" style="color:#7a7268">thebagroom.com.br</a></p>` : ""}
</div>`;
// Foto da bolsa igual à da vitrine (aluguel.html), em .jpg para abrir em qualquer leitor de e-mail.
let vitrineHtml: Promise<string> | null = null;
async function capaBolsa(slug: string) {
  if (!slug) return "";
  vitrineHtml ??= fetch(`${siteUrl}/aluguel.html`, { signal: AbortSignal.timeout(8000) }).then((r) => (r.ok ? r.text() : "")).catch(() => "");
  const html = await vitrineHtml;
  const i = html.indexOf(`data-bolsa-slug="${slug}"`);
  if (i < 0) return "";
  const m = html.slice(i, i + 3000).match(/<img[^>]+src="(\/img\/[^"?]+)/);
  return m ? siteUrl + m[1].replace(/\.webp$/i, ".jpg") : "";
}
const fotoBolsa = (src: string, alt = "") => src
  ? `<p style="margin:6px 0 18px;text-align:center"><img src="${esc(src)}" alt="${esc(alt)}" width="240" style="display:inline-block;width:240px;max-width:100%;height:auto;background:#f6f4f0;border:0"></p>`
  : "";
const paragrafo = (txt: string) => `<p style="margin:0 0 14px;font-size:15px;line-height:1.6;color:#1a1714">${txt}</p>`;

// ---------- dados do pedido ----------
async function carregarPedido(db: SupabaseClient, pedidoId: string) {
  const { data: pedido } = await db.from("aluguel_pedidos").select("*").eq("id", pedidoId).maybeSingle();
  if (!pedido) return null;
  const [{ data: reservas }, { data: cadastro }, { data: endereco }] = await Promise.all([
    db.from("bolsa_reservas").select("data_inicio,data_fim,status,bolsas(nome,marca,slug)").eq("pedido_id", pedidoId).order("data_inicio"),
    pedido.cliente_auth_id
      ? db.from("validacao_clientes").select("nome_completo,email,celular,instagram")
          .eq("usuario_auth_id", pedido.cliente_auth_id).order("created_date", { ascending: false }).limit(1).maybeSingle()
      : Promise.resolve({ data: null }),
    pedido.endereco_entrega_id
      ? db.from("cliente_enderecos").select("*").eq("id", pedido.endereco_entrega_id).maybeSingle()
      : Promise.resolve({ data: null }),
  ]);
  let email = t(cadastro?.email);
  if (!EMAIL.test(email) && pedido.cliente_auth_id) {
    const { data } = await db.auth.admin.getUserById(pedido.cliente_auth_id);
    email = t(data?.user?.email);
  }
  const bolsas = (reservas ?? []).filter((r: any) => !["cancelada"].includes(r.status)).map((r: any) => {
    const b = Array.isArray(r.bolsas) ? r.bolsas[0] : r.bolsas;
    const n = t(b?.nome), m = t(b?.marca);
    const nome = !n ? (m || "Bolsa") : (m && !n.toLowerCase().includes(m.toLowerCase()) ? `${m} ${n}` : n);
    return { nome, ini: r.data_inicio, fim: r.data_fim, slug: t(b?.slug) };
  });
  const foto = bolsas[0] ? await capaBolsa(bolsas[0].slug) : "";
  const enderecoHtml = endereco
    ? `${esc(endereco.endereco)}, ${esc(endereco.numero)}${endereco.complemento ? " - " + esc(endereco.complemento) : ""}<br>${esc(endereco.bairro)} · ${esc(endereco.cidade)}/${esc(endereco.estado)} · CEP ${esc(endereco.cep)}`
    : "";
  return {
    pedido, bolsas, enderecoHtml, email, foto,
    nome: t(cadastro?.nome_completo) || "Cliente",
    primeiroNome: (t(cadastro?.nome_completo).split(/\s+/)[0]) || "",
    cadastro,
    titulo: bolsas.map((b) => b.nome).join(", ") || "Sua bolsa",
  };
}
type Dados = NonNullable<Awaited<ReturnType<typeof carregarPedido>>>;

// ---------- envio com registro (no máximo 1 por pedido e tipo) ----------
async function enviarUmaVez(db: SupabaseClient, pedidoId: string, tipo: string, para: string, assunto: string, html: string) {
  if (!EMAIL.test(para)) return "sem_email";
  const { error: dup } = await db.from("tbr_notificacoes_aluguel").insert({ pedido_id: pedidoId, tipo });
  if (dup) return "ja_enviado";
  try {
    const resp = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: { Authorization: `Bearer ${resendApiKey}`, "Content-Type": "application/json", "Idempotency-Key": `aluguel-${tipo}-${pedidoId}` },
      body: JSON.stringify({ from: emailFrom, to: [para], subject: assunto, html }),
      signal: AbortSignal.timeout(10000),
    });
    if (!resp.ok) throw new Error("provider_" + resp.status);
    return "enviado";
  } catch (e) {
    console.error("email_falhou", tipo, pedidoId, e instanceof Error ? e.message : e);
    await db.from("tbr_notificacoes_aluguel").delete().eq("pedido_id", pedidoId).eq("tipo", tipo); // permite tentar de novo
    return "falhou";
  }
}

function emailLoja(d: Dados) {
  const p = d.pedido;
  const corpo = `<table style="width:100%;border-collapse:collapse">
      ${linha("Pedido", esc(p.numero || p.id.slice(0, 8)))}
      ${d.bolsas.map((b) => linha("Período", `${esc(b.nome)}<br>${dataBR(b.ini)} a ${dataBR(b.fim)}`)).join("")}
      ${linha("Cliente", esc(d.nome))}
      ${linha("E-mail", esc(d.email || "-"))}
      ${linha("Celular", esc(d.cadastro?.celular || "-"))}
      ${d.cadastro?.instagram ? linha("Instagram", esc(d.cadastro.instagram)) : ""}
      ${linha("Entrega", d.enderecoHtml || "-")}
      ${linha("Aluguel", brl(p.subtotal_aluguel))}
      ${linha("Frete", brl(p.valor_frete))}
      ${Number(p.valor_desconto) ? linha("Desconto", "- " + brl(p.valor_desconto)) : ""}
      ${linha("Total pago", `<strong>${brl(p.valor_total)}</strong>`)}
      ${p.observacao_cliente ? linha("Observação", esc(p.observacao_cliente)) : ""}
    </table>${botao(`${siteUrl}/admin.html`, "Abrir painel admin")}`;
  return { assunto: `Novo aluguel: ${d.titulo} · ${d.nome}`, html: moldura("The Bag Room · Novo aluguel", esc(d.titulo), corpo, false) };
}

function emailConfirmacao(d: Dados) {
  const p = d.pedido;
  const ola = d.primeiroNome ? `Olá, ${esc(d.primeiroNome)}.` : "Olá.";
  const corpo = `
    ${paragrafo(`${ola} Recebemos o seu pagamento e a sua reserva está confirmada. Agora a gente cuida de tudo: a bolsa passa pela nossa higienização e conferência e segue embalada para você.`)}
    ${fotoBolsa(d.foto, d.titulo)}
    <table style="width:100%;border-collapse:collapse;margin:8px 0 6px">
      ${linha("Pedido", esc(p.numero || p.id.slice(0, 8)))}
      ${d.bolsas.map((b) => linha("Bolsa", `${esc(b.nome)}<br><span style="color:#7a7268">${dataBR(b.ini)} a ${dataBR(b.fim)}</span>`)).join("")}
      ${d.enderecoHtml ? linha("Entrega", d.enderecoHtml) : ""}
      ${linha("Total pago", `<strong>${brl(p.valor_total)}</strong>`)}
    </table>
    ${paragrafo(`Você acompanha o pedido em <a href="${siteUrl}/minha-conta.html" style="color:#1a1714">Minha conta</a>. Se precisar de qualquer coisa, é só chamar a nossa curadoria no <a href="${WHATSAPP}" style="color:#1a1714">WhatsApp</a>.`)}
    ${botao(`${siteUrl}/minha-conta.html`, "Ver meu pedido")}`;
  return { assunto: `Sua reserva está confirmada · ${d.titulo}`, html: moldura("The Bag Room · Reserva confirmada", "Sua bolsa está reservada", corpo) };
}

function emailLembrete(d: Dados, fim: string) {
  const ola = d.primeiroNome ? `Olá, ${esc(d.primeiroNome)}.` : "Olá.";
  const corpo = `
    ${paragrafo(`${ola} Esperamos que você tenha aproveitado cada momento com a sua ${esc(d.titulo)}.`)}
    ${fotoBolsa(d.foto, d.titulo)}
    ${paragrafo(`Passando para lembrar que o período do seu aluguel termina <strong>amanhã, ${dataBR(fim)}</strong>. Deixe a bolsa pronta com a embalagem, o dust bag e os acessórios que vieram com ela.`)}
    ${paragrafo(`Qualquer dúvida sobre a devolução, fale com a gente pelo WhatsApp. Vai ser um prazer te receber de novo.`)}
    ${botao(WHATSAPP, "Falar com a curadoria")}`;
  return { assunto: `Sua devolução é amanhã · ${d.titulo}`, html: moldura("The Bag Room · Lembrete de devolução", "Sua devolução é amanhã", corpo) };
}

function emailPagamentoPendente(d: Dados) {
  const ola = d.primeiroNome ? `Olá, ${esc(d.primeiroNome)}.` : "Olá.";
  const b = d.bolsas[0];
  const corpo = `
    ${paragrafo(`${ola} Notamos que o seu pedido da <strong>${esc(d.titulo)}</strong> ainda está aguardando o pagamento.`)}
    ${fotoBolsa(d.foto, d.titulo)}
    ${b ? `<table style="width:100%;border-collapse:collapse;margin:8px 0 6px">${linha("Período", `${dataBR(b.ini)} a ${dataBR(b.fim)}`)}${linha("Total", `<strong>${brl(d.pedido.valor_total)}</strong>`)}</table>` : ""}
    ${paragrafo(`A reserva só é garantida depois do pagamento. Para concluir, é só abrir Minha conta e tocar em pagar. Se teve alguma dificuldade, a nossa curadoria te ajuda pelo <a href="${WHATSAPP}" style="color:#1a1714">WhatsApp</a>.`)}
    ${botao(`${siteUrl}/minha-conta.html`, "Concluir pagamento")}`;
  return { assunto: `Sua ${d.titulo} está esperando por você`, html: moldura("The Bag Room · Pagamento pendente", "Falta pouco para a sua reserva", corpo) };
}

function emailAvaliacao(d: Dados, pedidoId: string) {
  const ola = d.primeiroNome ? `Olá, ${esc(d.primeiroNome)}.` : "Olá.";
  const link = `${siteUrl}/avaliar.html?pedido=${pedidoId}`;
  const estrelas = [1, 2, 3, 4, 5].map((n) =>
    `<a href="${link}&nota=${n}" style="display:inline-block;margin:0 4px;font-size:30px;line-height:1;color:#1a1714;text-decoration:none">&#9734;</a>`).join("");
  const corpo = `
    ${paragrafo(`${ola} Recebemos a sua ${esc(d.titulo)} de volta. Obrigada por escolher a The Bag Room.`)}
    ${fotoBolsa(d.foto, d.titulo)}
    ${paragrafo(`Como foi a sua experiência? Leva menos de um minuto e ajuda muito a nossa curadoria.`)}
    <p style="margin:22px 0 4px;text-align:center">${estrelas}</p>
    <p style="margin:0;text-align:center;font-size:11px;letter-spacing:.14em;text-transform:uppercase;color:#7a7268">Toque para dar a sua nota</p>
    ${botao(link, "Avaliar minha experiência")}`;
  return { assunto: `Como foi a sua experiência com a ${d.titulo}?`, html: moldura("The Bag Room · Sua opinião", "Conte como foi", corpo) };
}

function emailSacola(primeiroNome: string, item: any, slug: string) {
  const ola = primeiroNome ? `Olá, ${esc(primeiroNome)}.` : "Olá.";
  const nome = esc(item?.bolsaNome || "sua bolsa");
  const img = t(item?.imagem);
  const foto = /^\/img\//.test(img) || /^https:\/\//.test(img)
    ? `<p style="margin:6px 0 18px;text-align:center"><img src="${esc(img.startsWith("/") ? siteUrl + img : img)}" alt="" width="220" style="max-width:220px;height:auto;background:#f6f4f0"></p>` : "";
  const corpo = `
    ${paragrafo(`${ola} A <strong>${nome}</strong> continua na sua sacola, esperando por você.`)}
    ${foto}
    <table style="width:100%;border-collapse:collapse;margin:8px 0 6px">
      ${item?.dataInicio ? linha("Período", `${esc(item.dataInicio)} a ${esc(item.dataFim)}`) : ""}
      ${item?.valorTotal ? linha("Total", `<strong>${brl(item.valorTotal)}</strong>`) : ""}
    </table>
    ${paragrafo(`As datas só ficam reservadas quando o aluguel é finalizado. Se tiver qualquer dúvida, a nossa curadoria te ajuda pelo <a href="${WHATSAPP}" style="color:#1a1714">WhatsApp</a>.`)}
    ${botao(`${siteUrl}/aluguel/${encodeURIComponent(slug)}.html?sacola=1`, "Voltar para a sacola")}`;
  return { assunto: `A ${t(item?.bolsaNome) || "sua bolsa"} ainda está na sua sacola`, html: moldura("The Bag Room · Sua sacola", "Ela continua esperando por você", corpo) };
}

// Sacolas paradas há 3h a 48h, sem lembrete, com a data de retirada ainda possível
async function sacolasParadas(db: SupabaseClient) {
  const agora = Date.now();
  const limite = new Date(agora - 3 * 3600e3 + 3 * 24 * 3600e3).toISOString().slice(0, 10); // retirada ≥ hoje + 3 dias
  const { data, error } = await db.from("sacolas").select("cliente_auth_id,bolsa_slug,data_inicio,dados")
    .is("lembrete_enviado_em", null)
    .lte("atualizado_em", new Date(agora - 3 * 3600e3).toISOString())
    .gte("atualizado_em", new Date(agora - 48 * 3600e3).toISOString());
  if (error) throw error;
  const resultado: Record<string, string> = {};
  for (const sac of data ?? []) {
    if (!sac.data_inicio || t(sac.data_inicio) < limite) continue;
    const [{ data: cad }, { data: u }] = await Promise.all([
      db.from("validacao_clientes").select("nome_completo,email").eq("usuario_auth_id", sac.cliente_auth_id)
        .order("created_date", { ascending: false }).limit(1).maybeSingle(),
      db.auth.admin.getUserById(sac.cliente_auth_id),
    ]);
    const para = EMAIL.test(t(cad?.email)) ? t(cad?.email) : t(u?.user?.email);
    if (!EMAIL.test(para)) continue;
    // marca antes de enviar: no máximo um lembrete por sacola
    const { data: marcada } = await db.from("sacolas").update({ lembrete_enviado_em: new Date().toISOString() })
      .eq("cliente_auth_id", sac.cliente_auth_id).is("lembrete_enviado_em", null).select("cliente_auth_id");
    if (!marcada?.length) continue;
    const e = emailSacola(t(cad?.nome_completo).split(/\s+/)[0] || "", sac.dados, sac.bolsa_slug);
    try {
      const resp = await fetch("https://api.resend.com/emails", {
        method: "POST",
        headers: { Authorization: `Bearer ${resendApiKey}`, "Content-Type": "application/json", "Idempotency-Key": `sacola-${sac.cliente_auth_id}-${sac.bolsa_slug}-${sac.data_inicio}` },
        body: JSON.stringify({ from: emailFrom, to: [para], subject: e.assunto, html: e.html }),
        signal: AbortSignal.timeout(10000),
      });
      if (!resp.ok) throw new Error("provider_" + resp.status);
      resultado[sac.cliente_auth_id] = "enviado";
    } catch (err) {
      console.error("email_sacola_falhou", sac.cliente_auth_id, err instanceof Error ? err.message : err);
      await db.from("sacolas").update({ lembrete_enviado_em: null }).eq("cliente_auth_id", sac.cliente_auth_id);
      resultado[sac.cliente_auth_id] = "falhou";
    }
  }
  return resultado;
}

// Envio simples (sem o registro por pedido)
async function enviar(para: string, assunto: string, html: string, chave: string) {
  if (!EMAIL.test(para)) return "sem_email";
  try {
    const resp = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: { Authorization: `Bearer ${resendApiKey}`, "Content-Type": "application/json", "Idempotency-Key": chave },
      body: JSON.stringify({ from: emailFrom, to: [para], subject: assunto, html }),
      signal: AbortSignal.timeout(10000),
    });
    if (!resp.ok) throw new Error("provider_" + resp.status);
    return "enviado";
  } catch (e) {
    console.error("email_falhou", chave, e instanceof Error ? e.message : e);
    return "falhou";
  }
}
const caixaCodigo = (codigo: string) =>
  `<p style="margin:22px 0;padding:18px;text-align:center;border:1px solid #e7e1d8;background:#f6f3ee;font-size:22px;letter-spacing:.16em;color:#1a1714;font-weight:bold">${esc(codigo)}</p>`;

// ---------- indicação ----------
async function creditoIndicacao(db: SupabaseClient, cupomId: string) {
  const { data: c } = await db.from("cupons").select("id,codigo,percentual,fim,cliente_auth_id,tipo").eq("id", cupomId).maybeSingle();
  if (!c || c.tipo !== "credito_indicacao" || !c.cliente_auth_id) return { ignored: true };
  const [{ data: cad }, { data: u }] = await Promise.all([
    db.from("validacao_clientes").select("nome_completo,email").eq("usuario_auth_id", c.cliente_auth_id)
      .order("created_date", { ascending: false }).limit(1).maybeSingle(),
    db.auth.admin.getUserById(c.cliente_auth_id),
  ]);
  const para = EMAIL.test(t(cad?.email)) ? t(cad?.email) : t(u?.user?.email);
  const nome = t(cad?.nome_completo).split(/\s+/)[0];
  const corpo = `
    ${paragrafo(`${nome ? `Olá, ${esc(nome)}.` : "Olá."} Uma amiga que você indicou acabou de alugar a primeira bolsa dela na The Bag Room. Obrigada pela confiança!`)}
    ${paragrafo(`Como agradecimento, você ganhou <strong>${Number(c.percentual)}% de desconto</strong> no seu próximo aluguel. Use o código:`)}
    ${caixaCodigo(c.codigo)}
    ${paragrafo(`Válido até ${dataBR(c.fim)}. Continue indicando: a cada amiga que alugar, você ganha um novo cupom.`)}
    ${botao(`${siteUrl}/aluguel.html`, "Escolher minha próxima bolsa")}`;
  return { enviado: await enviar(para, "Sua amiga alugou: você ganhou um presente", moldura("The Bag Room · Indique uma amiga", "Obrigada por indicar", corpo), `indicacao-${c.id}`) };
}

// ---------- avise-me ----------
const RESERVAS_ATIVAS = ["aguardando_pagamento", "confirmada", "em_preparacao", "enviada", "em_uso", "devolucao_pendente", "bloqueio_manual"];
async function avisosLivres(db: SupabaseClient) {
  const agora = Date.now();
  const minimo = new Date(agora - 3 * 3600e3 + 3 * 24 * 3600e3).toISOString().slice(0, 10);
  const { data, error } = await db.from("avisos_disponibilidade").select("id,bolsa_slug,email,data_desejada,dias")
    .is("avisado_em", null).gte("data_desejada", minimo).limit(200);
  if (error) throw error;
  const resultado: Record<string, string> = {};
  const bolsas: Record<string, any> = {};
  for (const a of data ?? []) {
    if (!(a.bolsa_slug in bolsas)) {
      const { data: b } = await db.from("bolsas").select("id,nome,marca,ativa").eq("slug", a.bolsa_slug).maybeSingle();
      bolsas[a.bolsa_slug] = b;
    }
    const b = bolsas[a.bolsa_slug];
    if (!b || b.ativa === false) continue;
    const fim = new Date(Date.parse(a.data_desejada + "T12:00:00Z") + Number(a.dias || 4) * 864e5).toISOString().slice(0, 10);
    const { data: conflito } = await db.from("bolsa_reservas").select("id").eq("bolsa_id", b.id)
      .in("status", RESERVAS_ATIVAS).lte("data_inicio", fim).gte("data_fim", a.data_desejada).limit(1);
    if (conflito?.length) continue;
    const { data: marcado } = await db.from("avisos_disponibilidade").update({ avisado_em: new Date().toISOString() })
      .eq("id", a.id).is("avisado_em", null).select("id");
    if (!marcado?.length) continue;
    const nome = t(b.marca) && !t(b.nome).toLowerCase().includes(t(b.marca).toLowerCase()) ? `${t(b.marca)} ${t(b.nome)}` : t(b.nome);
    const corpo = `
      ${paragrafo(`Boa notícia: a <strong>${esc(nome)}</strong> ficou disponível para a data que você queria, <strong>${dataBR(a.data_desejada)}</strong>.`)}
      ${paragrafo("A data só fica garantida quando o aluguel é finalizado, então vale reservar logo.")}
      ${botao(`${siteUrl}/aluguel/${encodeURIComponent(a.bolsa_slug)}.html`, "Reservar agora")}`;
    const r = await enviar(a.email, `A ${nome} está disponível para ${dataBR(a.data_desejada)}`,
      moldura("The Bag Room · Avise-me", "Ela está livre", corpo), `aviso-${a.id}`);
    if (r === "falhou") await db.from("avisos_disponibilidade").update({ avisado_em: null }).eq("id", a.id);
    resultado[a.id] = r;
  }
  return resultado;
}

// ---------- envio e devolução ----------
function linkRastreio(codigo: string, url?: string) {
  try { const u = new URL(t(url)); if (/^https?:$/.test(u.protocol)) return u.href; } catch { /* sem link próprio */ }
  return `https://www.melhorrastreio.com.br/rastreio/${encodeURIComponent(codigo)}`;
}
async function bolsaACaminho(db: SupabaseClient, rastreioId: string) {
  const { data: r } = await db.from("rastreamentos_aluguel").select("id,pedido_id,tipo,transportadora,codigo_rastreio,url_rastreio").eq("id", rastreioId).maybeSingle();
  if (!r || r.tipo !== "envio" || !t(r.codigo_rastreio)) return { ignored: true };
  const d = await carregarPedido(db, r.pedido_id);
  if (!d || d.pedido.status === "cancelado") return { ignored: true };
  const codigo = t(r.codigo_rastreio);
  const ola = d.primeiroNome ? `Olá, ${esc(d.primeiroNome)}.` : "Olá.";
  const b = d.bolsas[0];
  const corpo = `
    ${paragrafo(`${ola} A sua <strong>${esc(d.titulo)}</strong> já está a caminho, higienizada, conferida e embalada com todo o cuidado.`)}
    ${fotoBolsa(d.foto, d.titulo)}
    <table style="width:100%;border-collapse:collapse;margin:8px 0 6px">
      ${linha("Rastreio", `<strong>${esc(codigo)}</strong>${t(r.transportadora) ? `<br><span style="color:#7a7268">${esc(r.transportadora)}</span>` : ""}`)}
      ${b ? linha("Período", `${dataBR(b.ini)} a ${dataBR(b.fim)}`) : ""}
    </table>
    ${paragrafo(`Ao receber, confira a bolsa e os acessórios. Guarde a embalagem e o dust bag: eles são usados na devolução. Qualquer dúvida, fale com a curadoria pelo <a href="${WHATSAPP}" style="color:#1a1714">WhatsApp</a>.`)}
    ${botao(linkRastreio(codigo, r.url_rastreio), "Acompanhar entrega")}`;
  return { enviado: await enviarUmaVez(db, r.pedido_id, `envio_${codigo}`.slice(0, 60), d.email,
    `Sua ${d.titulo} está a caminho`, moldura("The Bag Room · Envio", "Sua bolsa está a caminho", corpo)) };
}
async function bolsaRecebida(db: SupabaseClient, pedidoId: string) {
  const d = await carregarPedido(db, pedidoId);
  if (!d || d.pedido.status !== "devolvido") return { ignored: true };
  const ola = d.primeiroNome ? `Olá, ${esc(d.primeiroNome)}.` : "Olá.";
  const caucao = Number(d.pedido.valor_caucao_total) > 0;
  const corpo = `
    ${paragrafo(`${ola} A sua <strong>${esc(d.titulo)}</strong> chegou de volta à The Bag Room. Obrigada pelo cuidado com ela!`)}
    ${fotoBolsa(d.foto, d.titulo)}
    ${paragrafo(caucao ? "Agora a nossa curadoria faz a conferência da peça e, estando tudo certo, a caução é liberada conforme o contrato. Você acompanha tudo em Minha conta." : "Agora a nossa curadoria faz a conferência da peça. Você acompanha tudo em Minha conta.")}
    ${paragrafo("Foi um prazer fazer parte desse momento. Quando quiser a próxima, é só escolher.")}
    ${botao(`${siteUrl}/aluguel.html`, "Ver bolsas")}`;
  return { enviado: await enviarUmaVez(db, pedidoId, "devolucao_recebida", d.email,
    `Recebemos a sua ${d.titulo}`, moldura("The Bag Room · Devolução", "Recebemos sua bolsa", corpo)) };
}

// ---------- caução agendada (stone-caucao-agenda) ----------
async function dadosCaucao(db: SupabaseClient, caucaoId: string) {
  const { data: c } = await db.from("caucoes").select("id,pedido_id,status,valor,agendada_para,cartao_final,cartao_bandeira,provider_card_id,ultima_falha,expira_em").eq("id", caucaoId).maybeSingle();
  if (!c) return null;
  const d = await carregarPedido(db, c.pedido_id);
  return d ? { c, d } : null;
}
const cartaoTxt = (c: any) => c.cartao_final ? `no seu cartão ${esc(c.cartao_bandeira || "")} final ${esc(c.cartao_final)}`.replace("  ", " ") : "no cartão informado no aluguel";
const linkCartao = (pedidoId: string) => `${siteUrl}/caucao-cartao.html?pedido=${encodeURIComponent(pedidoId)}`;

async function caucaoLembrete(db: SupabaseClient, caucaoId: string) {
  const x = await dadosCaucao(db, caucaoId);
  if (!x || x.c.status !== "agendada") return { ignored: true };
  const { c, d } = x;
  const ola = d.primeiroNome ? `Olá, ${esc(d.primeiroNome)}.` : "Olá.";
  const corpo = `
    ${paragrafo(`${ola} O aluguel da sua <strong>${esc(d.titulo)}</strong> está chegando.`)}
    ${fotoBolsa(d.foto, d.titulo)}
    ${paragrafo(`Em <strong>${dataBR(c.agendada_para)}</strong> vamos fazer a pré-autorização da caução de <strong>${brl(c.valor)}</strong> ${cartaoTxt(c)}. Não é uma cobrança: o valor só fica reservado no limite do cartão e é liberado depois da devolução e da conferência da bolsa, como prevê o contrato.`)}
    ${paragrafo("Para a bolsa seguir para envio, deixe esse limite disponível no cartão. Se preferir usar outro cartão de crédito, é só atualizar antes dessa data.")}
    ${botao(linkCartao(c.pedido_id), "Usar outro cartão")}`;
  return { enviado: await enviarUmaVez(db, c.pedido_id, `caucao_lembrete_${c.agendada_para}`, d.email,
    `Caução da sua ${d.titulo}: reserva em ${dataBR(c.agendada_para)}`, moldura("The Bag Room · Caução", "Sua caução será reservada em breve", corpo)) };
}

async function caucaoRecusada(db: SupabaseClient, caucaoId: string) {
  const x = await dadosCaucao(db, caucaoId);
  if (!x || x.c.status !== "agendada") return { ignored: true };
  const { c, d } = x;
  const ola = d.primeiroNome ? `Olá, ${esc(d.primeiroNome)}.` : "Olá.";
  const corpo = `
    ${paragrafo(`${ola} Tentamos fazer a pré-autorização da caução de <strong>${brl(c.valor)}</strong> ${cartaoTxt(c)}, para o aluguel da sua <strong>${esc(d.titulo)}</strong>, mas o banco não aprovou. Normalmente é falta de limite disponível.`)}
    ${paragrafo("Para a bolsa ser enviada, precisamos da caução. Você pode liberar limite nesse cartão (tentamos de novo amanhã) ou informar outro cartão de crédito agora. Pedimos que resolva em até <strong>48 horas</strong>; depois desse prazo o aluguel pode ser cancelado, com devolução integral do valor pago.")}
    ${botao(linkCartao(c.pedido_id), "Informar outro cartão")}
    ${paragrafo(`<span style="font-size:13px;color:#7a7268">Se precisar de ajuda, fale com a curadoria pelo <a href="${WHATSAPP}" style="color:#1a1714">WhatsApp</a>.</span>`)}`;
  const tipo = `caucao_recusada_${c.provider_card_id || "cartao"}`;
  const cliente = await enviarUmaVez(db, c.pedido_id, tipo, d.email,
    `Precisamos da caução da sua ${d.titulo}`, moldura("The Bag Room · Caução", "A caução não foi aprovada", corpo));
  const loja = await enviarUmaVez(db, c.pedido_id, `${tipo}_loja`, adminEmail,
    `Caução recusada — pedido ${d.pedido.numero || d.pedido.id.slice(0, 8)}`,
    moldura("Admin · Caução", "Caução recusada", `<table style="width:100%;border-collapse:collapse">
      ${linha("Pedido", esc(d.pedido.numero || d.pedido.id.slice(0, 8)))}
      ${linha("Bolsa", esc(d.titulo))}
      ${linha("Cliente", `${esc(d.nome)}<br>${esc(d.email)} · ${esc(d.cadastro?.celular || "-")}`)}
      ${linha("Caução", `${brl(c.valor)} · ${cartaoTxt(c)}`)}
      ${linha("Motivo", esc(c.ultima_falha || "-"))}
    </table>${paragrafo("A cliente recebeu um e-mail com o link para trocar o cartão e o sistema tenta de novo amanhã. Não envie a bolsa sem a caução aprovada.")}`, false));
  return { cliente, loja };
}

async function caucaoRenovacaoFalhou(db: SupabaseClient, caucaoId: string) {
  const x = await dadosCaucao(db, caucaoId);
  if (!x) return { ignored: true };
  const { c, d } = x;
  return { loja: await enviarUmaVez(db, c.pedido_id, `caucao_renovacao_${new Date().toISOString().slice(0, 10)}`, adminEmail,
    `Caução não renovada — pedido ${d.pedido.numero || d.pedido.id.slice(0, 8)}`,
    moldura("Admin · Caução", "A renovação da caução falhou", `<table style="width:100%;border-collapse:collapse">
      ${linha("Pedido", esc(d.pedido.numero || d.pedido.id.slice(0, 8)))}
      ${linha("Bolsa", esc(d.titulo))}
      ${linha("Cliente", `${esc(d.nome)}<br>${esc(d.email)} · ${esc(d.cadastro?.celular || "-")}`)}
      ${linha("Caução atual", `${brl(c.valor)} · vence em ${dataBR(c.expira_em)}`)}
      ${linha("Motivo", esc(c.ultima_falha || "-"))}
    </table>${paragrafo("A caução atual continua valendo até o vencimento. O sistema tenta renovar de novo amanhã; se continuar falhando, fale com a cliente.")}`, false)) };
}

// ---------- rotas ----------
async function novoAluguel(db: SupabaseClient, pedidoId: string) {
  const d = await carregarPedido(db, pedidoId);
  if (!d || !PAGOS.includes(d.pedido.status)) return { ignored: true };
  const loja = emailLoja(d), cliente = emailConfirmacao(d);
  const [rLoja, rCliente] = await Promise.all([
    enviarUmaVez(db, pedidoId, "admin", adminEmail, loja.assunto, loja.html),
    enviarUmaVez(db, pedidoId, "confirmacao_cliente", d.email, cliente.assunto, cliente.html),
  ]);
  return { loja: rLoja, cliente: rCliente };
}

async function lembretes(db: SupabaseClient) {
  // "amanhã" no horário de Brasília
  const agora = new Date(Date.now() - 3 * 3600 * 1000);
  agora.setUTCDate(agora.getUTCDate() + 1);
  const amanha = agora.toISOString().slice(0, 10);
  const { data: reservas, error } = await db.from("bolsa_reservas").select("pedido_id,status,data_fim")
    .eq("data_fim", amanha).not("pedido_id", "is", null);
  if (error) throw error;
  const pedidos = [...new Set((reservas ?? []).filter((r: any) => !RESERVA_ENCERRADA.includes(r.status)).map((r: any) => r.pedido_id))];
  const resultado: Record<string, string> = {};
  for (const id of pedidos) {
    const d = await carregarPedido(db, id);
    if (!d || !PAGOS.includes(d.pedido.status)) continue;
    const e = emailLembrete(d, amanha);
    resultado[id] = await enviarUmaVez(db, id, "lembrete_devolucao", d.email, e.assunto, e.html);
  }
  return { data: amanha, pedidos: pedidos.length, resultado, avaliacoes: await pedirAvaliacoes(db) };
}

// Pede a avaliação de quem devolveu a bolsa (status devolvido/caução liberada) há pelo menos 20h e no máximo 14 dias
async function pedirAvaliacoes(db: SupabaseClient) {
  const agora = Date.now();
  const { data, error } = await db.from("aluguel_pedidos").select("id,updated_at")
    .in("status", ["devolvido", "caucao_liberada"])
    .lte("updated_at", new Date(agora - 20 * 3600e3).toISOString())
    .gte("updated_at", new Date(agora - 14 * 24 * 3600e3).toISOString());
  if (error) throw error;
  const resultado: Record<string, string> = {};
  for (const { id } of data ?? []) {
    const { data: ja } = await db.from("avaliacoes").select("id").eq("pedido_id", id).maybeSingle();
    if (ja) continue;
    const d = await carregarPedido(db, id);
    if (!d) continue;
    const e = emailAvaliacao(d, id);
    resultado[id] = await enviarUmaVez(db, id, "pedido_avaliacao", d.email, e.assunto, e.html);
  }
  return resultado;
}

// Lembra quem fez o pedido entre 2h e 72h atrás e ainda não pagou (só se a data de retirada não passou)
async function pagamentosPendentes(db: SupabaseClient) {
  const agora = Date.now();
  const hoje = new Date(agora - 3 * 3600e3).toISOString().slice(0, 10);
  const { data, error } = await db.from("aluguel_pedidos").select("id")
    .eq("status", "aguardando_pagamento")
    .lte("created_at", new Date(agora - 2 * 3600e3).toISOString())
    .gte("created_at", new Date(agora - 72 * 3600e3).toISOString());
  if (error) throw error;
  const resultado: Record<string, string> = {};
  for (const { id } of data ?? []) {
    const d = await carregarPedido(db, id);
    if (!d || d.pedido.status !== "aguardando_pagamento") continue;
    if (!d.bolsas.length || d.bolsas.some((b) => t(b.ini) < hoje)) continue;
    const e = emailPagamentoPendente(d);
    resultado[id] = await enviarUmaVez(db, id, "pagamento_pendente", d.email, e.assunto, e.html);
  }
  return resultado;
}

Deno.serve(async (req) => {
  if (req.method !== "POST") return json({ error: "method_not_allowed" }, 405);
  if (!workerSecret || req.headers.get("Authorization") !== `Bearer ${workerSecret}`) return json({ error: "unauthorized" }, 401);
  const url = Deno.env.get("SUPABASE_URL"), key = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  if (!resendApiKey || !adminEmail || !emailFrom || !url || !key) return json({ error: "missing_configuration" }, 500);
  let body: any = {};
  try { body = await req.json(); } catch { return json({ error: "invalid_json" }, 400); }
  const db = createClient(url, key);
  try {
    if (body?.acao === "lembretes") return json(await lembretes(db));
    if (body?.acao === "pagamentos_pendentes") return json({ pedidos: await pagamentosPendentes(db), sacolas: await sacolasParadas(db), avisos: await avisosLivres(db) });
    if (body?.acao === "rastreio") { const id = t(body?.rastreio_id); if (!UUID.test(id)) return json({ error: "invalid_rastreio" }, 400); return json(await bolsaACaminho(db, id)); }
    if (body?.acao === "devolvido") { const id = t(body?.pedido_id); if (!UUID.test(id)) return json({ error: "invalid_pedido" }, 400); return json(await bolsaRecebida(db, id)); }
    if (["caucao_lembrete", "caucao_recusada", "caucao_renovacao_falhou"].includes(body?.acao)) {
      const id = t(body?.caucao_id); if (!UUID.test(id)) return json({ error: "invalid_caucao" }, 400);
      if (body.acao === "caucao_lembrete") return json(await caucaoLembrete(db, id));
      if (body.acao === "caucao_recusada") return json(await caucaoRecusada(db, id));
      return json(await caucaoRenovacaoFalhou(db, id));
    }
    if (body?.acao === "indicacao") { const id = t(body?.cupom_id); if (!UUID.test(id)) return json({ error: "invalid_cupom" }, 400); return json(await creditoIndicacao(db, id)); }
    const pedidoId = t(body?.pedido_id);
    if (!UUID.test(pedidoId)) return json({ error: "invalid_pedido" }, 400);
    return json(await novoAluguel(db, pedidoId));
  } catch (e) {
    console.error("emails_aluguel_erro", e);
    return json({ error: "unexpected_error" }, 500);
  }
});
