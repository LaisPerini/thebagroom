// Funções comuns da integração Stone (API Pagar.me v5), usadas por
// stone-checkout, stone-caucao e stone-webhook.
// Ambiente: segredo STONE_AMBIENTE = "teste" ou "producao". Sem ele, chaves sk_test_ usam o de testes.
// (Nem toda chave de teste traz "test" no nome, então prefira definir STONE_AMBIENTE.)
export const stoneApi = (secretKey: string) => {
  const amb = (Deno.env.get("STONE_AMBIENTE") ?? "").toLowerCase();
  const teste = amb ? amb === "teste" : secretKey.startsWith("sk_test_");
  return teste ? "https://sdx-api.pagar.me/core/v5" : "https://api.pagar.me/core/v5";
};
export const soDigitos = (v: unknown) => String(v ?? "").replace(/\D/g, "");
export const centavos = (v: number) => Math.round(v * 100);

export type StoneResposta = { ok: boolean; status: number; data: any };

export async function stone(secretKey: string, path: string, method: string, body?: unknown, idempotencyKey?: string): Promise<StoneResposta> {
  const headers: Record<string, string> = { Authorization: "Basic " + btoa(secretKey + ":"), "Content-Type": "application/json" };
  if (idempotencyKey) headers["Idempotency-Key"] = idempotencyKey;
  try {
    const res = await fetch(stoneApi(secretKey) + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body), signal: AbortSignal.timeout(30000) });
    const text = await res.text();
    let data: any = {};
    try { data = text ? JSON.parse(text) : {}; } catch { data = { raw: text }; }
    return { ok: res.ok, status: res.status, data };
  } catch (e) {
    return { ok: false, status: 0, data: { erro_rede: String(e) } };
  }
}

// Dados da cliente e endereço de cobrança no formato da Stone.
export function clienteStone(cliente: any, email: string) {
  const celular = soDigitos(cliente.celular).replace(/^55(?=\d{10,11}$)/, "");
  return {
    name: cliente.nome_completo, email: cliente.email ?? email, type: "individual",
    document: soDigitos(cliente.cpf), document_type: "CPF",
    phones: celular.length >= 10 ? { mobile_phone: { country_code: "55", area_code: celular.slice(0, 2), number: celular.slice(2) } } : undefined,
  };
}

export function enderecoCobranca(end: any) {
  return { line_1: [end?.numero, end?.endereco, end?.bairro].filter(Boolean).join(", "), zip_code: soDigitos(end?.cep), city: end?.cidade, state: end?.estado, country: "BR" };
}

// Resumo sem dados pessoais da cobrança, para gravar e para o processamento financeiro.
export function resumoCobranca(charge: any, pedidoId: string) {
  return {
    id: String(charge?.id ?? ""), pedido_id: pedidoId, status: charge?.status ?? null,
    amount: charge?.amount ?? null, currency: charge?.currency ?? "BRL",
    updated_at: charge?.updated_at ?? new Date().toISOString(), paid_at: charge?.paid_at ?? null,
    transaction_status: charge?.last_transaction?.status ?? null,
    acquirer_message: charge?.last_transaction?.acquirer_message ?? null,
    card_last4: charge?.last_transaction?.card?.last_four_digits ?? null,
    card_brand: charge?.last_transaction?.card?.brand ?? null,
    antifraude: charge?.last_transaction?.antifraud_response?.status ?? null,
  };
}

// ---------- Caução com cartão salvo (agendada perto do envio) ----------
// O cartão fica guardado na carteira do cliente na Stone; aqui só circulam os códigos
// (cus_... e card_...). Nunca o número do cartão.

// Cria o pedido na Stone; se o nome da fatura for recusado, tenta de novo com espaço no lugar do ponto.
export async function criarPedidoStone(secretKey: string, order: any, idem: string) {
  let r = await stone(secretKey, "/orders", "POST", order, idem);
  if (!r.ok && (r.status === 400 || r.status === 422) && /statement_descriptor/i.test(JSON.stringify(r.data ?? ""))) {
    const cc = order.payments[0].credit_card;
    cc.statement_descriptor = String(cc.statement_descriptor).replace(/\./g, " ");
    console.error("Stone recusou o nome da fatura; refazendo com", cc.statement_descriptor);
    r = await stone(secretKey, "/orders", "POST", order, `${idem}-sd`);
  }
  return r;
}

// Cliente na Stone (a Stone reaproveita o cadastro quando o documento já existe).
export async function clienteStoneId(secretKey: string, customer: any): Promise<string | null> {
  const r = await stone(secretKey, "/customers", "POST", customer);
  if (!r.ok || !r.data?.id) { console.error("Stone: falha ao criar cliente", r.status, JSON.stringify(r.data?.errors ?? r.data?.message ?? null).slice(0, 400)); return null; }
  return String(r.data.id);
}

// Salva o cartão (a partir do token gerado no navegador) e confere com o banco (verify_card).
export async function salvarCartaoStone(secretKey: string, customerId: string, cardToken: string, billing: any, idem: string) {
  const r = await stone(secretKey, `/customers/${customerId}/cards`, "POST", { token: cardToken, billing_address: billing, options: { verify_card: true } }, idem);
  const ok = r.ok && !!r.data?.id && (r.data?.status ?? "active") === "active";
  if (!ok) console.error("Stone: cartão não salvo", r.status, r.data?.status, JSON.stringify(r.data?.errors ?? r.data?.message ?? null).slice(0, 400));
  return {
    ok, id: ok ? String(r.data.id) : null,
    final: r.data?.last_four_digits ?? null, bandeira: r.data?.brand ?? null,
    nome: typeof r.data?.holder_name === "string" ? r.data.holder_name.trim().slice(0, 120) || null : null,
  };
}

// Pré-autorização da caução no cartão salvo (não cobra; só reserva o limite).
export async function preAutorizarCartaoSalvo(secretKey: string, p: { customerId: string; cardId: string; valor: number; codigo: string; descricao: string; metadata: Record<string, unknown> }, idem: string) {
  const r = await criarPedidoStone(secretKey, {
    code: p.codigo.slice(0, 52), customer_id: p.customerId,
    items: [{ amount: centavos(p.valor), description: p.descricao.slice(0, 256), quantity: 1, code: "caucao" }],
    payments: [{ payment_method: "credit_card", credit_card: { installments: 1, statement_descriptor: "TBAG.CAUCAO", operation_type: "auth_only", card_id: p.cardId } }],
    metadata: p.metadata,
  }, idem);
  const charge = r.data?.charges?.[0];
  const tx = charge?.last_transaction;
  const autorizada = r.ok && tx?.status === "authorized_pending_capture";
  if (!autorizada) console.error("Stone: caução no cartão salvo recusada", r.status, tx?.status, tx?.acquirer_message, JSON.stringify(r.data?.errors ?? r.data?.message ?? null).slice(0, 400));
  return { autorizada, orderId: r.data?.id ?? null, chargeId: charge?.id ?? null, charge, motivo: String(tx?.acquirer_message ?? r.data?.message ?? "recusada").slice(0, 300) };
}

// Datas: "hoje" no horário de Brasília (AAAA-MM-DD).
export function hojeSP(deslocDias = 0) {
  const d = new Date(Date.now() - 3 * 3600e3 + deslocDias * 864e5);
  return d.toISOString().slice(0, 10);
}
export function somarDiasISO(iso: string, dias: number) {
  const d = new Date(iso + "T12:00:00Z"); d.setUTCDate(d.getUTCDate() + dias); return d.toISOString().slice(0, 10);
}
