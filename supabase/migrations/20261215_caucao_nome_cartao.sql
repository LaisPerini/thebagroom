-- Nome impresso no cartão (digitado pela cliente no checkout) para o admin comparar com o cadastro.
alter table public.caucoes add column if not exists cartao_nome text;
