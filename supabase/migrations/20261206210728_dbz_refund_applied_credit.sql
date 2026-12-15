begin;
alter table public.dbz_receipts add column reversed_on date;
alter table public.dbz_customer_credits add column refunded_on date;
alter table public.dbz_customer_credits add column refund_action_id uuid unique references public.dbz_actions(id);
alter table public.dbz_customer_credits add constraint dbz_credit_refund_complete check ((refunded_on is null)=(refund_action_id is null));
do $$declare def text;begin
 def=pg_get_functiondef('private.dbz_write(jsonb)'::regprocedure);
 def=replace(def,'insert into public.dbz_receipts values(', 'insert into public.dbz_receipts(id,order_id,sale_id,received_on,collector,amount,notes,entry_id) values(');
 def=replace(def,'from public.dbz_receipts where sale_id=s.id)', 'from public.dbz_receipts where sale_id=s.id and reversed_on is null)');
 execute def;
 def=pg_get_functiondef('private.dbz_apply_credit(jsonb)'::regprocedure);
 def=replace(def,'if c.applied_receipt_id is not null then', 'if c.refunded_on is not null then raise exception ''Credit already refunded'';end if; if c.applied_receipt_id is not null then');
 def=replace(def,'from public.dbz_receipts where sale_id=s.id)', 'from public.dbz_receipts where sale_id=s.id and reversed_on is null)');
 execute def;
end $$;
create function private.dbz_refund_applied_credit(input jsonb) returns uuid language plpgsql security definer set search_path='' as $$
declare c public.dbz_customer_credits; r public.dbz_receipts; original public.entries; postings jsonb; eid uuid;
 aid uuid:=(input->>'id')::uuid; dt date:=(input->>'date')::date;
begin
 if auth.uid() is null or not private.is_admin() then raise exception 'Admin access required';end if;
 if aid is null or dt is null then raise exception 'ID and date required';end if;
 perform pg_advisory_xact_lock(90128672);
 if exists(select 1 from public.dbz_actions where id=aid) then
  if exists(select 1 from public.dbz_actions where id=aid and kind='credit_refund' and request=input and created_by=auth.uid()) then return aid;end if;
  raise exception 'Request ID already used';
 end if;
 select * into strict c from public.dbz_customer_credits where id=(input->>'credit_id')::uuid for update;
 if c.refunded_on is not null then raise exception 'Credit already refunded';end if;
 if c.applied_receipt_id is null then raise exception 'Applied credit required';end if;
 select * into strict r from public.dbz_receipts where id=c.applied_receipt_id;
 if r.reversed_on is not null or r.amount<>c.amount or r.collector<>c.holder or dt<r.received_on or dt<c.received_on or (input->>'person') is distinct from c.holder then raise exception 'Refund does not match original credit';end if;
 select * into strict original from public.entries where id=r.entry_id;
 if exists(select 1 from public.entries where payload->>'target'=original.id::text) then raise exception 'Receipt already reversed';end if;
 insert into public.dbz_actions(id,order_id,kind,request,before_cost) values(aid,c.order_id,'credit_refund',input,jsonb_build_object('credit',to_jsonb(c),'receipt',to_jsonb(r)));
 select jsonb_agg(jsonb_build_object('person',p->>'person','amount',-(p->>'amount')::bigint)) into postings from jsonb_array_elements(original.payload->'_postings') p;
 -- Correct the mistaken application on its effective date; refund cash date is separate.
 eid=private.dbz_emit(c.order_id,'void',r.received_on,r.amount,r.collector,'Reverse mistaken credit application; Dread refunded customer on '||dt::text,jsonb_build_object('target',original.id,'_postings',postings));
 update public.dbz_receipts set reversed_on=dt where id=r.id;
 update public.dbz_customer_credits set refunded_on=dt,refund_action_id=aid where id=c.id;
 update public.dbz_actions set after_cost=jsonb_build_object('credit_id',c.id,'reversed_receipt_id',r.id,'reversal_entry_id',eid,'refund_date',dt,'refund_payer',c.holder,'refund_amount',c.amount,'new_cash_received',0) where id=aid;
 return aid;
end $$;
revoke all on function private.dbz_refund_applied_credit(jsonb) from public,anon,authenticated;
grant execute on function private.dbz_refund_applied_credit(jsonb) to authenticated;
create function public.dbz_refund_applied_credit(input jsonb) returns uuid language sql security invoker set search_path='' as $$ select private.dbz_refund_applied_credit(input) $$;
revoke all on function public.dbz_refund_applied_credit(jsonb) from public,anon,authenticated;
grant execute on function public.dbz_refund_applied_credit(jsonb) to authenticated;
commit;
