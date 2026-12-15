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
