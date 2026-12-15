-- Caução agendada perto do envio + reservas limitadas a 90 dias.
--
-- Por quê: a pré-autorização no cartão vale cerca de 30 dias. Uma reserva feita
-- com muita antecedência ficaria sem caução na data do aluguel. Agora o cartão da
-- caução fica salvo na Stone (só um código, nunca o número) e a pré-autorização é
-- feita automaticamente 3 dias antes da postagem. Cauções que vencem durante o
-- aluguel são renovadas no mesmo cartão.
--
-- Rodar em duas partes: o novo valor do enum precisa estar confirmado antes de ser usado.

-- Parte 1
alter type public.caucao_status add value if not exists 'agendada' before 'aguardando_autorizacao';

-- Parte 2
alter table public.caucoes
  add column if not exists provider_customer_id text,
  add column if not exists provider_card_id text,
  add column if not exists agendada_para date,
  add column if not exists lembrete_enviado_em timestamptz,
  add column if not exists tentativas integer not null default 0,
  add column if not exists ultima_falha text,
  add column if not exists ultima_tentativa_em timestamptz;

create index if not exists caucoes_agendada_idx on public.caucoes(agendada_para) where status = 'agendada';

-- Pedido cancelado: a caução agendada deixa de valer (nada foi reservado no cartão).
create or replace function public.tbr_cancelar_caucao_agendada()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if new.status = 'cancelado' and old.status is distinct from 'cancelado' then
    update public.caucoes set status = 'cancelada', updated_at = now()
     where pedido_id = new.id and status = 'agendada';
  end if;
  return new;
end $$;
drop trigger if exists tbr_cancelar_caucao_agendada on public.aluguel_pedidos;
create trigger tbr_cancelar_caucao_agendada after update of status on public.aluguel_pedidos
  for each row execute function public.tbr_cancelar_caucao_agendada();

-- Disparo diário (07:23 em Brasília): lembretes, cauções agendadas e renovações.
create or replace function public.tbr_disparar_caucoes_agendadas()
returns bigint language plpgsql security definer set search_path = public as $$
declare segredo text;
begin
  select decrypted_secret into segredo from vault.decrypted_secrets where name = 'email_worker_secret';
  if segredo is null then raise exception 'Email worker secret is not configured'; end if;
  return net.http_post(
    url := 'https://zpyjnqkrsmgpwszqlcrs.supabase.co/functions/v1/stone-caucao-agenda',
    headers := jsonb_build_object('Content-Type', 'application/json', 'Authorization', 'Bearer ' || segredo),
    body := '{"acao":"rodar"}'::jsonb,
    timeout_milliseconds := 120000
  );
end $$;
revoke all on function public.tbr_disparar_caucoes_agendadas() from public, anon, authenticated;
select cron.unschedule('tbr-caucao-agenda') where exists (select 1 from cron.job where jobname = 'tbr-caucao-agenda');
select cron.schedule('tbr-caucao-agenda', '23 10 * * *', 'select public.tbr_disparar_caucoes_agendadas();');

-- Reservas abertas só para os próximos 90 dias (prazo de estorno do cartão).
do $$
declare def text;
begin
  select pg_get_functiondef('public.criar_pedido_aluguel'::regproc) into def;
  if position('data_inicio_maxima' in def) = 0 then
    def := replace(def,
      E'raise exception ''data_inicio_minima'';\r\n  end if;',
      E'raise exception ''data_inicio_minima'';\r\n  end if;\r\n\r\n  if p_data_inicio > current_date + 90 then\r\n    raise exception ''data_inicio_maxima'';\r\n  end if;');
    if position('data_inicio_maxima' in def) = 0 then raise exception 'trecho de data_inicio_minima não encontrado'; end if;
    execute def;
  end if;
end $$;
