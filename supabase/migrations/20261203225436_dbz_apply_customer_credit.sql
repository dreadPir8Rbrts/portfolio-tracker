begin;
alter table public.dbz_customer_credits add column applied_receipt_id uuid unique references public.dbz_receipts(id);
create function private.dbz_apply_credit(input jsonb) returns uuid language plpgsql security definer set search_path='' as $$
declare c public.dbz_customer_credits; s public.dbz_sales; aid uuid:=(input->>'id')::uuid; dt date:=(input->>'date')::date;
begin
 if auth.uid() is null or not private.is_admin() then raise exception 'Admin access required';end if;
 if aid is null or dt is null then raise exception 'ID and date required';end if;
 perform pg_advisory_xact_lock(90128672);
 if exists(select 1 from public.dbz_actions where id=aid) then
  if exists(select 1 from public.dbz_actions where id=aid and kind='credit_application' and request=input and created_by=auth.uid()) then return aid;end if;
  raise exception 'Request ID already used';
 end if;
 select * into strict c from public.dbz_customer_credits where id=(input->>'credit_id')::uuid for update;
 select * into strict s from public.dbz_sales where id=(input->>'sale_id')::uuid and not cancelled;
 if c.applied_receipt_id is not null then raise exception 'Credit already applied';end if;
 if c.order_id<>s.order_id or lower(trim(c.buyer))<>lower(trim(s.buyer)) then raise exception 'Credit buyer/order mismatch';end if;
 if dt<c.received_on or dt<s.sold_on then raise exception 'Invalid application date';end if;
 if c.amount>s.total-coalesce((select sum(amount) from public.dbz_receipts where sale_id=s.id),0) then raise exception 'Credit exceeds outstanding sale';end if;
 perform private.dbz_write(jsonb_build_object('id',aid,'order_id',c.order_id,'kind','receipt','sale_id',s.id,'date',dt,'person',c.holder,'usd',c.amount,'notes','Existing customer credit applied to sale; no new cash received. Original credit: '||c.id::text));
 update public.dbz_customer_credits set applied_receipt_id=aid where id=c.id;
 update public.dbz_actions set kind='credit_application',request=input,before_cost=to_jsonb(c),after_cost=jsonb_build_object('credit_id',c.id,'sale_id',s.id,'amount',c.amount,'holder',c.holder) where id=aid;
 return aid;
end $$;
revoke all on function private.dbz_apply_credit(jsonb) from public,anon,authenticated;
grant execute on function private.dbz_apply_credit(jsonb) to authenticated;
create function public.dbz_apply_credit(input jsonb) returns uuid language sql security invoker set search_path='' as $$select private.dbz_apply_credit(input)$$;
revoke all on function public.dbz_apply_credit(jsonb) from public,anon,authenticated;
grant execute on function public.dbz_apply_credit(jsonb) to authenticated;
commit;
