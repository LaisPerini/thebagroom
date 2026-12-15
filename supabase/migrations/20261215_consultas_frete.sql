-- Consultas de frete: quando alguém calcula o frete na página de uma bolsa, guarda a bolsa, o CEP e o horário.
-- Serve para a admin ver quem chegou perto de alugar e não concluiu. Consultas da admin não são registradas.
create table if not exists public.consultas_frete (
  id bigint generated always as identity primary key,
  criado_em timestamptz not null default now(),
  bolsa_slug text not null check (char_length(bolsa_slug) between 1 and 120),
  cep text not null check (cep ~ '^\d{8}$'),
  cidade text check (char_length(cidade) <= 80),
  uf text check (char_length(uf) <= 2),
  aparelho text check (char_length(aparelho) <= 20),
  cliente_auth_id uuid
);
create index if not exists consultas_frete_criado_em_idx on public.consultas_frete (criado_em desc);
alter table public.consultas_frete enable row level security;

drop policy if exists consultas_frete_admin_select on public.consultas_frete;
create policy consultas_frete_admin_select on public.consultas_frete
  for select to authenticated using (public.is_admin());
drop policy if exists consultas_frete_admin_delete on public.consultas_frete;
create policy consultas_frete_admin_delete on public.consultas_frete
  for delete to authenticated using (public.is_admin());
grant select, delete on public.consultas_frete to authenticated;

-- O site registra pela função (não grava direto na tabela)
create or replace function public.registrar_consulta_frete(
  p_slug text, p_cep text, p_cidade text default null, p_uf text default null, p_aparelho text default null
) returns void
language plpgsql security definer set search_path = public as $$
declare v_cep text := regexp_replace(coalesce(p_cep, ''), '\D', '', 'g');
begin
  if public.is_admin() then return; end if;                       -- não conta a admin
  if v_cep !~ '^\d{8}$' then return; end if;
  if not exists (select 1 from public.bolsas where slug = p_slug) then return; end if;
  -- mesma bolsa + mesmo CEP em 30 minutos conta uma vez só
  if exists (select 1 from public.consultas_frete
             where bolsa_slug = p_slug and cep = v_cep and criado_em > now() - interval '30 minutes') then return; end if;
  -- trava contra abuso: no máximo 300 registros por hora no total
  if (select count(*) from public.consultas_frete where criado_em > now() - interval '1 hour') >= 300 then return; end if;
  insert into public.consultas_frete (bolsa_slug, cep, cidade, uf, aparelho, cliente_auth_id)
  values (p_slug, v_cep, left(nullif(trim(p_cidade), ''), 80), upper(left(nullif(trim(p_uf), ''), 2)),
          left(nullif(trim(p_aparelho), ''), 20), auth.uid());
end $$;
revoke execute on function public.registrar_consulta_frete(text, text, text, text, text) from public;
grant execute on function public.registrar_consulta_frete(text, text, text, text, text) to anon, authenticated;
