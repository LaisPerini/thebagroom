-- Caução por pré-autorização no cartão via Stone (API Pagar.me v5).
-- A tabela public.caucoes já existe; aqui só entram os campos da Stone.
alter table public.caucoes
  add column if not exists provider_order_id text,
  add column if not exists valor_capturado numeric check (valor_capturado is null or valor_capturado >= 0),
  add column if not exists cartao_final text,
  add column if not exists cartao_bandeira text;

alter table public.caucoes alter column provider set default 'stone';

-- No máximo uma caução ativa (aguardando ou autorizada) por pedido.
create unique index if not exists caucoes_uma_ativa_por_pedido
  on public.caucoes(pedido_id)
  where status in ('aguardando_autorizacao','autorizada');

create index if not exists caucoes_expira_em_idx
  on public.caucoes(expira_em) where status = 'autorizada';
