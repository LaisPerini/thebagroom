// Pagamento com a Stone (API Pagar.me v5).
// TBR_STONE_ATIVO = false: o site continua no Mercado Pago para todas as clientes.
// Para testar a Stone só no seu navegador, abra qualquer página do site com ?stone=1
// (fica guardado neste navegador; ?stone=0 desliga).
// Quando o teste der certo, troque TBR_STONE_ATIVO para true.
// A chave pública (pk_) pode ficar aqui; a secreta (sk_) fica só no Supabase.
(function(){
  var ATIVO = false;
  var CHAVE_PUBLICA = "pk_Zz3NZrxsqZhJN6Gj";
  var teste = false;
  try {
    var q = location.search;
    if (/[?&]stone=1\b/.test(q)) localStorage.setItem("tbr_stone_teste", "1");
    if (/[?&]stone=0\b/.test(q)) localStorage.removeItem("tbr_stone_teste");
    teste = localStorage.getItem("tbr_stone_teste") === "1";
  } catch (e) {}
  window.TBR_STONE_PUBLIC_KEY = (ATIVO || teste) ? CHAVE_PUBLICA : "";
  window.TBR_STONE_AMBIENTE = "producao";
})();
