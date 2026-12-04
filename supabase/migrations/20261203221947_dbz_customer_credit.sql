begin;
create table public.dbz_customer_credits (
 id uuid primary key references public.dbz_actions(id),
 order_id uuid not null references public.dbz_orders(id),
 buyer text not null,
 holder text not null references public.people(id),
 amount bigint not null check(amount>0),
 received_on date not null,
 original_receipt_id uuid not null unique references public.dbz_receipts(id),
 replacement_sale_id uuid not null references public.dbz_sales(id),
 notes text not null,
 created_at timestamptz not null default now()
);
create index dbz_credit_order_idx on public.dbz_customer_credits(order_id);
create index dbz_credit_holder_idx on public.dbz_customer_credits(holder);
create index dbz_credit_sale_idx on public.dbz_customer_credits(replacement_sale_id);
alter table public.dbz_customer_credits enable row level security;
revoke all on public.dbz_customer_credits from public,anon,authenticated;
grant select on public.dbz_customer_credits to authenticated;
create policy dbz_credit_read on public.dbz_customer_credits for select to authenticated using ((select private.is_admin()) or (select private.person_id()) in ('dread','1of1'));
alter table public.dbz_sales add column superseded_by uuid references public.dbz_sales(id);
create index dbz_sales_superseded_idx on public.dbz_sales(superseded_by);

-- Reviewed admin-only correction of a fully paid, unshipped sale with one receipt.
-- Restate the original transaction dates; preserve all original entries and
-- append reversals/replacements. Credit remains a customer liability, not revenue.
create function private.dbz_revise_credit(input jsonb) returns uuid language plpgsql security definer set search_path='' as $$
declare aid uuid:=(input->>'id')::uuid; sid uuid:=(input->>'sale_id')::uuid;
 ns uuid:=(input->>'replacement_sale_id')::uuid; nr uuid:=(input->>'replacement_receipt_id')::uuid;
 s public.dbz_sales; r public.dbz_receipts; original public.entries; postings jsonb; line jsonb; oldline public.dbz_lines;
 total bigint:=0; amount bigint; qty integer; excess bigint;
begin
 if auth.uid() is null or not private.is_admin() then raise exception 'Admin access required';end if;
 if aid is null or sid is null or ns is null or nr is null then raise exception 'Correction IDs required';end if;
 perform pg_advisory_xact_lock(90128672);
 if exists(select 1 from public.dbz_actions where id=aid) then
  if exists(select 1 from public.dbz_actions where id=aid and kind='customer_credit_revision' and request=input and created_by=auth.uid()) then return aid;end if;
  raise exception 'Request ID already used';end if;
 select * into strict s from public.dbz_sales where id=sid and not cancelled and shipped_on is null for update;
 if (input->>'expected_total')::bigint is distinct from s.total then raise exception 'Sale changed';end if;
 if (select count(*) from public.dbz_receipts where sale_id=sid)<>1 then raise exception 'Correction requires exactly one receipt';end if;
 select * into strict r from public.dbz_receipts where sale_id=sid;
 if r.amount<>s.total then raise exception 'Sale must be fully paid';end if;
 if jsonb_typeof(input->'lines') is distinct from 'array' or jsonb_array_length(input->'lines') not between 1 and 100 then raise exception 'Replacement lines required';end if;
 for line in select value from jsonb_array_elements(input->'lines') loop
  select * into strict oldline from public.dbz_lines where sale_id=sid and item_id=(line->>'item_id')::uuid;
  qty=(line->>'quantity')::integer;amount=(line->>'line_total')::bigint;
  if qty is null or qty<1 or qty>oldline.quantity or amount is null or amount<0 or amount>oldline.line_total then raise exception 'Only reductions of original lines are supported';end if;
  total=total+amount;
 end loop;
 if total<=0 or total>=s.total then raise exception 'Replacement must be positive and less than original sale';end if;
 excess=r.amount-total;
 insert into public.dbz_actions(id,order_id,kind,request,before_cost)
 values(aid,s.order_id,'customer_credit_revision',input,jsonb_build_object('sale',to_jsonb(s),'receipt',to_jsonb(r),'lines',(select jsonb_agg(to_jsonb(l)) from public.dbz_lines l where sale_id=sid)));
 for original in select * from public.entries where id in (r.entry_id,s.entry_id) order by case when id=r.entry_id then 0 else 1 end loop
  select jsonb_agg(jsonb_build_object('person',p->>'person','amount',-(p->>'amount')::bigint)) into postings from jsonb_array_elements(original.payload->'_postings') p;
  perform private.dbz_emit(s.order_id,'void',(original.payload->>'date')::date,(original.payload->>'amount')::bigint,original.payload->>'from','Restated DBZ order; original cash retained and reallocated between sale and customer credit',jsonb_build_object('target',original.id,'_postings',coalesce(postings,'[]'::jsonb)));
 end loop;
 update public.dbz_sales set cancelled=true where id=sid;
 perform private.dbz_write(jsonb_build_object('id',ns,'order_id',s.order_id,'kind','sale','date',s.sold_on,'buyer',s.buyer,'platform',s.platform,'notes','Revised order; remaining packs unshipped. Original receipt reallocated; see customer credit.','lines',input->'lines'));
 perform private.dbz_write(jsonb_build_object('id',nr,'order_id',s.order_id,'kind','receipt','date',r.received_on,'person',r.collector,'usd',total,'sale_id',ns,'notes','Allocation of original customer payment to revised sale; no new cash received.'));
 update public.dbz_sales set superseded_by=ns where id=sid;
 insert into public.dbz_customer_credits(id,order_id,buyer,holder,amount,received_on,original_receipt_id,replacement_sale_id,notes)
 values(aid,s.order_id,s.buyer,r.collector,excess,r.received_on,r.id,ns,'Unused original payment held as customer credit; not shared sale proceeds. No refund or additional receipt.');
 update public.dbz_actions set after_cost=jsonb_build_object('replacement_sale_id',ns,'replacement_receipt_id',nr,'sale_total',total,'customer_credit',excess,'holder',r.collector) where id=aid;
 return aid;
end $$;
revoke all on function private.dbz_revise_credit(jsonb) from public,anon,authenticated;
grant execute on function private.dbz_revise_credit(jsonb) to authenticated;
create function public.dbz_revise_credit(input jsonb) returns uuid language sql security invoker set search_path='' as $$select private.dbz_revise_credit(input)$$;
revoke all on function public.dbz_revise_credit(jsonb) from public,anon,authenticated;
grant execute on function public.dbz_revise_credit(jsonb) to authenticated;
commit;
