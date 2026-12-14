-- Pedido não pago não pode segurar a data da bolsa para sempre.
-- Cancela o pedido e libera a reserva:
--   * 30 minutos após a criação, se o pagamento não foi concluído;
--   * 24 horas, se o pagamento está em análise na Stone (pendente);
--   * nunca automaticamente se houver caução autorizada (o webhook da Stone resolve esses casos).
create or replace function public.tbr_cancelar_pedido_nao_pago(p_pedido_id uuid, p_motivo text)
returns boolean language plpgsql security definer set search_path=public as $$
declare v_status text;
begin
  select status::text into v_status from public.aluguel_pedidos where id=p_pedido_id for update;
  if v_status is distinct from 'aguardando_pagamento' then return false; end if;
  if exists(select 1 from public.pagamentos_aluguel where pedido_id=p_pedido_id and status='aprovado') then return false; end if;
  if exists(select 1 from public.caucoes where pedido_id=p_pedido_id and status in ('autorizada','aguardando_autorizacao')) then return false; end if;
  update public.aluguel_pedidos set status='cancelado' where id=p_pedido_id;
  update public.bolsa_reservas set status='cancelada' where pedido_id=p_pedido_id and status='aguardando_pagamento';
  insert into public.aluguel_status_historico(pedido_id,status_anterior,status_novo,observacao)
    values(p_pedido_id,'aguardando_pagamento','cancelado',p_motivo);
  return true;
end $$;
revoke all on function public.tbr_cancelar_pedido_nao_pago(uuid,text) from public,anon,authenticated;
grant execute on function public.tbr_cancelar_pedido_nao_pago(uuid,text) to service_role;

create or replace function public.tbr_expirar_pedidos_nao_pagos()
returns integer language plpgsql security definer set search_path=public as $$
declare r record; n integer:=0;
begin
  for r in
    select p.id,
      exists(select 1 from public.pagamentos_aluguel pa where pa.pedido_id=p.id and pa.provider='stone' and pa.status='pendente') as em_analise
    from public.aluguel_pedidos p
    where p.status='aguardando_pagamento' and p.created_at < now() - interval '30 minutes'
  loop
    if r.em_analise and exists(select 1 from public.aluguel_pedidos where id=r.id and created_at > now() - interval '24 hours') then
      continue;
    end if;
    if public.tbr_cancelar_pedido_nao_pago(r.id, case when r.em_analise
         then 'Cancelado automaticamente: pagamento ficou em análise por mais de 24 horas'
         else 'Cancelado automaticamente: pagamento não concluído em 30 minutos; data liberada' end) then
      n:=n+1;
    end if;
  end loop;
  return n;
end $$;
revoke all on function public.tbr_expirar_pedidos_nao_pagos() from public,anon,authenticated;

select cron.schedule('tbr-expirar-pedidos-nao-pagos', '*/5 * * * *', 'select public.tbr_expirar_pedidos_nao_pagos();');
