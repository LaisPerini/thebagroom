// Pagamento com a Stone (API Pagar.me v5).
// Cole aqui a chave PÚBLICA (pk_test_... para testes, pk_... em produção).
// Enquanto estiver vazia, o site continua usando o Mercado Pago como antes.
// Nunca coloque a chave secreta (sk_...) neste arquivo: ela fica só no Supabase.
window.TBR_STONE_PUBLIC_KEY = "";
// Ambiente das chaves: "teste" ou "producao". Tem que ser o mesmo do segredo STONE_AMBIENTE no Supabase.
window.TBR_STONE_AMBIENTE = "teste";
