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


-- Parcelamento do aluguel (Stone): até 3x, com o acréscimo pago pela cliente.
-- O percentual é sobre o valor do aluguel e deve cobrir a taxa da Stone para cada número de parcelas.
-- 2x e 3x só aparecem no checkout quando estiverem ativos e com o percentual preenchido.
create table if not exists public.config_parcelamento (
  parcelas integer primary key check (parcelas between 1 and 3),
  acrescimo_percentual numeric check (acrescimo_percentual is null or acrescimo_percentual between 0 and 50),
  ativo boolean not null default false,
  updated_at timestamptz not null default now()
);
insert into public.config_parcelamento(parcelas, acrescimo_percentual, ativo) values
  -- Taxas Stone e-commerce (Mastercard, sem antecipação): à vista 3,10%; 2x e 3x 3,56%.
  -- O acréscimo deixa a loja recebendo o mesmo que no à vista: 0,969 / 0,9644 = +0,48%.
  (1, 0, true), (2, 0.48, true), (3, 0.48, true)
on conflict (parcelas) do nothing;
alter table public.config_parcelamento enable row level security;
drop policy if exists "Parcelamento visivel" on public.config_parcelamento;
create policy "Parcelamento visivel" on public.config_parcelamento for select using (true);
drop policy if exists "Admins editam parcelamento" on public.config_parcelamento;
create policy "Admins editam parcelamento" on public.config_parcelamento for all using (public.is_admin()) with check (public.is_admin());

alter table public.aluguel_pedidos
  add column if not exists parcelas integer check (parcelas is null or parcelas between 1 and 3),
  add column if not exists valor_acrescimo_parcelamento numeric not null default 0 check (valor_acrescimo_parcelamento >= 0);

-- Pagamento do aluguel via Stone. Mesmas regras do tbr_processar_pagamento_mp:
-- confere valor (aluguel + acréscimo do parcelamento) e moeda, grava o pagamento e confirma a reserva quando pago.
create or replace function public.tbr_processar_pagamento_stone(p_charge jsonb)
returns jsonb language plpgsql security definer set search_path=public as $$
declare p public.aluguel_pedidos; e public.tbr_webhook_pagamentos;
 pid uuid; chid text; chave text; estado text; evento_em timestamptz; v_valor numeric; financeiro public.pagamento_status;
 resultado text:='processado'; registro uuid; count_matches integer; era_aprovado boolean:=false;
begin
 chid:=p_charge->>'id'; estado:=p_charge->>'status';
 pid:=nullif(p_charge->>'pedido_id','')::uuid;
 evento_em:=coalesce((p_charge->>'updated_at')::timestamptz,now());
 v_valor:=(p_charge->>'amount')::numeric/100;
 if chid is null or chid!~'^ch_[A-Za-z0-9]+$' or pid is null or v_valor is null then raise exception 'payment_invalid'; end if;
 chave:='stone:'||chid;
 perform pg_advisory_xact_lock(hashtextextended(chave,0));
 select * into p from public.aluguel_pedidos where id=pid for update;
 if not found then return jsonb_build_object('ignored',true,'reason','pedido_inexistente'); end if;
 select * into e from public.tbr_webhook_pagamentos where payment_id=chave;
 if e.payment_id is not null and e.pedido_id<>pid then raise exception 'payment_reference_conflict'; end if;
 if e.payment_id is not null and evento_em<e.provider_updated_at then return jsonb_build_object('duplicate',true); end if;
 if upper(coalesce(p_charge->>'currency','BRL'))<>'BRL' or v_valor<=0 or p.valor_total<=0 or v_valor<>p.valor_total+coalesce(p.valor_acrescimo_parcelamento,0) then
  resultado:='revisao_valor_moeda';
 else
  financeiro:=case estado when 'paid' then 'aprovado' when 'failed' then 'recusado' when 'canceled' then 'cancelado'
   when 'refunded' then 'estornado' when 'chargedback' then 'estornado' else 'pendente' end;
  select count(*) into count_matches from public.pagamentos_aluguel where provider='stone' and provider_payment_id=chid;
  if count_matches>1 then resultado:='revisao_registros_duplicados';
  else
   select id, (status='aprovado' or paid_at is not null) into registro, era_aprovado from public.pagamentos_aluguel where provider='stone' and provider_payment_id=chid;
   -- Cancelamento depois de pago é estorno (a Stone devolve "canceled" no estorno de cartão).
   if estado='canceled' and coalesce(era_aprovado,false) then financeiro:='estornado'; end if;
   if registro is not null and exists(select 1 from public.pagamentos_aluguel where id=registro and pedido_id<>pid) then raise exception 'payment_reference_conflict'; end if;
   if registro is null then
    insert into public.pagamentos_aluguel(pedido_id,provider,provider_payment_id,status,valor,moeda,paid_at,raw_response)
    values(pid,'stone',chid,financeiro,v_valor,'BRL',case when estado='paid' then coalesce((p_charge->>'paid_at')::timestamptz,evento_em) end,p_charge);
   else
    update public.pagamentos_aluguel set status=financeiro,valor=v_valor,raw_response=p_charge,
     paid_at=case when estado='paid' then coalesce((p_charge->>'paid_at')::timestamptz,evento_em) else paid_at end where id=registro;
   end if;
   if estado='paid' then
    if p.status='aguardando_pagamento' and exists(select 1 from public.bolsa_reservas where pedido_id=pid and status='aguardando_pagamento') then
     update public.aluguel_pedidos set status='pagamento_aprovado' where id=pid;
     update public.bolsa_reservas set status='confirmada' where pedido_id=pid and status='aguardando_pagamento';
     insert into public.aluguel_status_historico(pedido_id,status_anterior,status_novo,observacao) values(pid,p.status,'pagamento_aprovado','Pagamento aprovado pela Stone');
    elsif p.status='cancelado' or p.status='aguardando_pagamento' then resultado:='revisao_aprovacao_sem_reserva';
    else resultado:='financeiro_atualizado_sem_regredir_pedido'; end if;
   elsif estado in ('refunded','chargedback') or (estado='canceled' and coalesce(era_aprovado,false)) then resultado:='revisao_estorno'; end if;
  end if;
 end if;
 if resultado like 'revisao_%' and (e.payment_id is null or e.resultado<>resultado) then
  insert into public.aluguel_status_historico(pedido_id,status_anterior,status_novo,observacao) values(pid,p.status,p.status,'Revisão financeira necessária: '||resultado||'; cobrança Stone '||chid);
 end if;
 insert into public.tbr_webhook_pagamentos(payment_id,pedido_id,provider_updated_at,provider_status,resultado)
 values(chave,pid,evento_em,coalesce(estado,''),resultado) on conflict(payment_id) do update set provider_updated_at=excluded.provider_updated_at,provider_status=excluded.provider_status,resultado=excluded.resultado,updated_at=now();
 return jsonb_build_object('result',resultado);
end $$;
revoke all on function public.tbr_processar_pagamento_stone(jsonb) from public,anon,authenticated;
grant execute on function public.tbr_processar_pagamento_stone(jsonb) to service_role;
