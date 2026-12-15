# Pagamento e caução com a Stone (API Pagar.me v5)

## Como funciona
- No checkout a cliente informa o cartão de crédito uma vez. O navegador gera dois tokens na Stone com a chave pública (o número do cartão não passa pelo nosso servidor).
- `stone-checkout`: registra o aceite do contrato, faz a **pré-autorização da caução** (só reserva o limite) e **cobra o aluguel à vista**. Se o aluguel for recusado, a caução é cancelada na hora.
- `stone-caucao`: no admin, **Liberar** (cancela a pré-autorização) ou **Cobrar** (captura parte ou todo o valor, uma única vez).
- `stone-webhook`: atualiza pagamentos que mudam depois (antifraude, estorno, chargeback) e cauções que a Stone encerrar por prazo.
- `tbr_processar_pagamento_stone` (SQL): mesmas regras do Mercado Pago — confere valor, grava o pagamento e confirma a reserva.
- Cupom de 100% continua como cortesia, sem cartão.
- Enquanto `stone-config.js` estiver com a chave vazia, o site usa o Mercado Pago.

## Para ativar
1. Aplicar `supabase/migrations/20261211_caucao_stone.sql`.
2. Segredos das Edge Functions: `STONE_SECRET_KEY` (sk_…), `STONE_AMBIENTE` (`teste` ou `producao`), `STONE_WEBHOOK_TOKEN` (texto aleatório longo), opcional `CAUCAO_DIAS_VALIDADE` (padrão 30).
3. Implantar `stone-checkout`, `stone-caucao` (com JWT) e `stone-webhook` (**sem** verificação de JWT).
4. No painel da Stone/Pagar.me: cadastrar o webhook `https://zpyjnqkrsmgpwszqlcrs.supabase.co/functions/v1/stone-webhook?token=<STONE_WEBHOOK_TOKEN>` com os eventos `charge.*`, e liberar o domínio do site para gerar tokens de cartão.
5. Colocar a chave pública (pk_…) e o ambiente em `stone-config.js`.

Cartões de teste da Stone: 4000000000000010 (aprovado) e 4000000000000028 (recusado), CVV de 3 dígitos e validade futura.

Testar primeiro com as chaves de teste (sk_test_/pk_test_) e os cartões de teste da Stone.

## Parcelamento
- Aluguel em até 3x; caução sempre pré-autorizada em 1x.
- O acréscimo de 2x e 3x é pago pela cliente. Os percentuais ficam na tabela `config_parcelamento` (Supabase), usada pelo checkout e pelo servidor.
- 2x e 3x só aparecem quando `ativo = true` e `acrescimo_percentual` estiver preenchido. Preencher com a taxa que a Stone cobrar para cada faixa (parcelado + antecipação).
- O valor cobrado é calculado no servidor; o pedido guarda `parcelas` e `valor_acrescimo_parcelamento`.

## Prazo da caução
A pré-autorização vence no prazo da Stone/bandeira. Confirmar com a Stone o prazo para o MCC da loja (inclusive Visa) e ajustar `CAUCAO_DIAS_VALIDADE`. O admin mostra quantos dias faltam; libere ou cobre antes de vencer.
