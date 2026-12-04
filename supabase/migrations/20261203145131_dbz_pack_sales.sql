begin;
create table public.dbz_orders (
 id uuid primary key references public.deals(id), name text not null,
 acquired date not null, cad_total bigint not null check(cad_total between 1 and 100000000000),
 created_by uuid not null default auth.uid() references auth.users(id), created_at timestamptz not null default now()
);
create table public.dbz_items (
 id uuid primary key references public.inventory_items(id), order_id uuid not null references public.dbz_orders(id),
 name text not null check(length(trim(name)) between 1 and 300), quantity integer not null check(quantity between 1 and 100000),
 cad_unit bigint not null check(cad_unit between 1 and 100000000), suggested_usd bigint not null check(suggested_usd between 0 and 100000000),
 original_usd bigint not null check(original_usd between 0 and 100000000)
);
create table public.dbz_actions (
 id uuid primary key, order_id uuid not null references public.dbz_orders(id), kind text not null,
 request jsonb not null, recorded_by text not null default private.person_id() references public.people(id), before_cost jsonb, after_cost jsonb,
 created_by uuid not null default auth.uid() references auth.users(id), created_at timestamptz not null default now()
);
create table public.dbz_payments (
 id uuid primary key references public.dbz_actions(id), order_id uuid not null references public.dbz_orders(id),
 paid_on date not null, payer text not null references public.people(id), cad bigint not null check(cad>0), usd bigint not null check(usd>0), notes text not null,
 entry_id uuid not null unique references public.entries(id)
);
create table public.dbz_sales (
 id uuid primary key references public.dbz_actions(id), order_id uuid not null references public.dbz_orders(id),
 sold_on date not null, buyer text not null check(length(trim(buyer)) between 1 and 200), platform text not null default '',
 notes text not null default '', total bigint not null check(total between 1 and 100000000000),
 cancelled boolean not null default false, entry_id uuid not null unique references public.entries(id)
);
create table public.dbz_lines (
 id uuid primary key default gen_random_uuid(), sale_id uuid not null references public.dbz_sales(id), item_id uuid not null references public.dbz_items(id),
 quantity integer not null check(quantity>0), unit_usd bigint not null check(unit_usd between 0 and 100000000), unique(sale_id,item_id)
);
create table public.dbz_receipts (
 id uuid primary key references public.dbz_actions(id), order_id uuid not null references public.dbz_orders(id), sale_id uuid not null references public.dbz_sales(id),
 received_on date not null, collector text not null references public.people(id), amount bigint not null check(amount>0), notes text not null default '',
 entry_id uuid not null unique references public.entries(id)
);
create table public.dbz_expenses (
 id uuid primary key references public.dbz_actions(id), order_id uuid not null references public.dbz_orders(id), paid_on date not null,
 payer text not null references public.people(id), amount bigint not null check(amount>0), notes text not null check(length(trim(notes))>0),
 entry_id uuid not null unique references public.entries(id)
);
create index dbz_items_order_idx on public.dbz_items(order_id);
create index dbz_actions_order_idx on public.dbz_actions(order_id);
create index dbz_actions_recorder_idx on public.dbz_actions(recorded_by);
create index dbz_actions_creator_idx on public.dbz_actions(created_by);
create index dbz_orders_creator_idx on public.dbz_orders(created_by);
create index dbz_payments_order_idx on public.dbz_payments(order_id);
create index dbz_payments_payer_idx on public.dbz_payments(payer);
create index dbz_sales_order_idx on public.dbz_sales(order_id);
create index dbz_lines_item_idx on public.dbz_lines(item_id);
create index dbz_receipts_order_idx on public.dbz_receipts(order_id);
create index dbz_receipts_sale_idx on public.dbz_receipts(sale_id);
create index dbz_receipts_collector_idx on public.dbz_receipts(collector);
create index dbz_expenses_order_idx on public.dbz_expenses(order_id);
create index dbz_expenses_payer_idx on public.dbz_expenses(payer);
-- No client table writes. One authenticated RPC constructs all journal entries.
do $$declare t text;begin
foreach t in array array['dbz_orders','dbz_items','dbz_actions','dbz_payments','dbz_sales','dbz_lines','dbz_receipts','dbz_expenses'] loop
 execute format('alter table public.%I enable row level security',t);
 execute format('revoke all on public.%I from public,anon,authenticated',t);
 execute format('grant select on public.%I to authenticated',t);
 execute format('create policy dbz_read on public.%I for select to authenticated using ((select private.is_admin()) or (select private.person_id()) in (''dread'',''1of1''))',t);
end loop;end $$;

-- Private helper, never callable by clients. Equal ownership is fixed for DBZ.
create function private.dbz_emit(oid uuid,kind text,dt date,amt bigint,actor text,note text,extra jsonb default '{}') returns uuid
language plpgsql security invoker set search_path='' as $$
declare eid uuid:=gen_random_uuid(); a bigint; b bigint; e jsonb;
begin
 a=case when kind='sale' then (amt+1)/2 else -(amt+1)/2 end;
 b=case when kind='sale' then amt/2 else -amt/2 end;
 if actor='dread' then a=a+case when kind='sale' then -amt else amt end;
 else b=b+case when kind='sale' then -amt else amt end;end if;
 e=jsonb_build_object('id',eid,'dealId',oid,'dbzOrderId',oid,'kind',kind,'date',dt,'amount',amt,'fees',0,'from',actor,'to',null,'notes',note,'close',false,'target',null,
 '_postings',jsonb_build_array(jsonb_build_object('person','dread','amount',a),jsonb_build_object('person','1of1','amount',b)))||extra;
 insert into public.entries(id,deal_id,payload) values(eid,oid,e);return eid;
end $$;
revoke all on function private.dbz_emit(uuid,text,date,bigint,text,text,jsonb) from public,anon,authenticated;

create function private.dbz_write(input jsonb) returns uuid language plpgsql security definer set search_path='' as $$
declare oid uuid:=(input->>'order_id')::uuid; aid uuid:=(input->>'id')::uuid; k text:=input->>'kind';
 actor text:=input->>'person'; dt date:=(input->>'date')::date; o public.dbz_orders; s public.dbz_sales;
 amt bigint; cad bigint; paidcad bigint; paidusd bigint; basis bigint; totalcad bigint; eid uuid; item jsonb; inv jsonb; d jsonb; oldd jsonb;
 total bigint:=0; qty integer; used integer; ii public.dbz_items; line jsonb; sold jsonb:='[]'; post jsonb; target public.entries;
begin
 if auth.uid() is null or not coalesce(private.is_admin() or private.person_id() in ('dread','1of1'),false) then raise exception 'DBZ access required';end if;
 if aid is null or oid is null or k is null or k not in ('create','supplier','sale','receipt','expense','cancel','price') then raise exception 'Invalid DBZ request';end if;
 if not private.is_admin() and k not in ('sale','receipt') then raise exception 'Admin access required';end if;
 perform pg_advisory_xact_lock(90128672);
 if exists(select 1 from public.dbz_actions where id=aid) then
  if exists(select 1 from public.dbz_actions where id=aid and request=input and created_by=auth.uid()) then return aid;end if;
  raise exception 'Request ID already used';end if;
 if k='create' then
  if dt is null or jsonb_array_length(input->'items') not between 1 and 100 then raise exception 'Order date and items required';end if;
  select sum((x->>'quantity')::bigint*(x->>'cad_unit')::bigint) into totalcad from jsonb_array_elements(input->'items') x;
  if totalcad is null or totalcad<>(input->>'cad_total')::bigint then raise exception 'CAD lines do not match invoice';end if;
  -- Start with CAD-valued placeholder cents; first payment immediately reprices it.
  select jsonb_agg(jsonb_build_object('id',x->>'id','kind','lot','name',x->>'name','quantity',(x->>'quantity')::integer,'cost',(x->>'quantity')::bigint*(x->>'cad_unit')::bigint,'notes','DBZ pack inventory; USD cost provisional')) into inv from jsonb_array_elements(input->'items') x;
  d=jsonb_build_object('id',oid,'dbzOrderId',oid,'costProvisional',true,'name','Dragon Ball Z booster packs','source','Supplier invoice (CAD)','acquired',dt,'cost',totalcad,'notes','DBZ order; USD cost provisional until supplier paid in full','grade','','variant','','items','DBZ booster packs','fundingMode','payments','members',jsonb_build_array(jsonb_build_object('person','dread','weight',50,'funded',0),jsonb_build_object('person','1of1','weight',50,'funded',0)),'inventory',inv);
  insert into public.deals(id,payload) values(oid,d);
  insert into public.dbz_orders(id,name,acquired,cad_total) values(oid,'Dragon Ball Z booster packs',dt,totalcad);
  for item in select value from jsonb_array_elements(input->'items') loop
   insert into public.dbz_items(id,order_id,name,quantity,cad_unit,suggested_usd,original_usd) values((item->>'id')::uuid,oid,item->>'name',(item->>'quantity')::integer,(item->>'cad_unit')::bigint,(item->>'suggested_usd')::bigint,(item->>'original_usd')::bigint);
  end loop;
 end if;
 select * into strict o from public.dbz_orders where id=oid for update;
 if k not in ('price') and (dt is null or dt<o.acquired) then raise exception 'Date precedes order';end if;
 if k in ('create','supplier','receipt','expense') and (actor is null or actor not in ('dread','1of1')) then raise exception 'Choose Dread or 1of1';end if;
 insert into public.dbz_actions(id,order_id,kind,request) values(aid,oid,k,input);
 if k in ('create','supplier') then
  cad=(input->>'cad')::bigint;amt=(input->>'usd')::bigint;
  if cad is null or amt is null or cad<1 or amt<1 or amt>100000000000 then raise exception 'Positive CAD and actual USD payment required';end if;
  select coalesce(sum(p.cad),0),coalesce(sum(p.usd),0) into paidcad,paidusd from public.dbz_payments p where order_id=oid;
  paidcad=paidcad+cad;paidusd=paidusd+amt;
  if paidcad>o.cad_total then raise exception 'Payment exceeds CAD supplier balance';end if;
  basis=round(paidusd::numeric*o.cad_total/paidcad);
  if basis>100000000000 then raise exception 'Order cost limit exceeded';end if;
  select payload into oldd from public.deals where id=oid;
  -- Largest-remainder allocation preserves every USD cent across invoice lines.
  with portions as(select i.*,floor(basis::numeric*cad_unit*quantity/o.cad_total)::bigint base,mod(basis::numeric*cad_unit*quantity,o.cad_total) rem from public.dbz_items i where order_id=oid),
  ranked as(select *,row_number() over(order by rem desc,id) rn,basis-sum(base) over() leftover from portions),
  costs as(select id,base+case when rn<=leftover then 1 else 0 end val from ranked)
  update public.inventory_items i set cost_cents=c.val from costs c where i.id=c.id;
  select jsonb_agg(jsonb_build_object('id',i.id,'kind','lot','name',i.name,'quantity',i.quantity,'cost',v.cost_cents,'notes','DBZ pack inventory; cost follows actual supplier payments') order by i.id) into inv from public.dbz_items i join public.inventory_items v on v.id=i.id where i.order_id=oid;
  d=oldd||jsonb_build_object('cost',basis,'costProvisional',paidcad<o.cad_total,'inventory',inv,'notes',case when paidcad<o.cad_total then 'DBZ order; USD cost provisional at actual blended payment exchange rate' else 'DBZ order; final USD cost from actual supplier payments' end);
  update public.deals set payload=d where id=oid;
  update public.transactions set amount_cents=basis,notes=d->>'notes' where id=oid;
  update public.transaction_allocations set amount_cents=case when person_id='dread' then (basis+1)/2 else basis/2 end where transaction_id=oid and purpose='cost_share';
  update public.dbz_actions set before_cost=oldd,after_cost=d where id=aid;
  eid=private.dbz_emit(oid,'purchase_funding',dt,amt,actor,coalesce(nullif(input->>'notes',''),'DBZ supplier payment'));
  insert into public.dbz_payments values(aid,oid,dt,actor,cad,amt,coalesce(input->>'notes',''),eid);
 elsif k='sale' then
  if length(trim(coalesce(input->>'buyer','')))=0 or jsonb_array_length(input->'lines') not between 1 and 100 then raise exception 'Buyer and sale lines required';end if;
  for line in select value from jsonb_array_elements(input->'lines') loop
   select * into strict ii from public.dbz_items where id=(line->>'item_id')::uuid and order_id=oid;
   qty=(line->>'quantity')::integer;amt=(line->>'unit_usd')::bigint;
   if qty is null or qty<1 or amt is null or amt<0 or amt>100000000 then raise exception 'Invalid quantity or price';end if;
   select coalesce(sum(l.quantity),0) into used from public.dbz_lines l join public.dbz_sales x on x.id=l.sale_id where l.item_id=ii.id and not x.cancelled;
   if qty+used>ii.quantity then raise exception 'Quantity exceeds remaining stock for %',ii.name;end if;
   total=total+qty*amt;sold=sold||jsonb_build_array(jsonb_build_object('itemId',ii.id,'quantity',qty));
  end loop;
  if total<1 or total>100000000000 then raise exception 'Invalid sale total';end if;
  eid=private.dbz_emit(oid,'sale',dt,0,'dread','DBZ sale to '||(input->>'buyer'),jsonb_build_object('saleTerms',jsonb_build_object('total',total,'fees',0),'soldItems',sold));
  insert into public.dbz_sales values(aid,oid,dt,input->>'buyer',coalesce(input->>'platform',''),coalesce(input->>'notes',''),total,false,eid);
  for line in select value from jsonb_array_elements(input->'lines') loop
   insert into public.dbz_lines(sale_id,item_id,quantity,unit_usd) values(aid,(line->>'item_id')::uuid,(line->>'quantity')::integer,(line->>'unit_usd')::bigint);
  end loop;
 elsif k='receipt' then
  select * into strict s from public.dbz_sales where id=(input->>'sale_id')::uuid and order_id=oid and not cancelled;
  amt=(input->>'usd')::bigint;
  if dt<s.sold_on or amt is null or amt<1 or amt+(select coalesce(sum(amount),0) from public.dbz_receipts where sale_id=s.id)>s.total then raise exception 'Invalid receipt date or amount exceeds amount owed';end if;
  eid=private.dbz_emit(oid,'sale',dt,amt,actor,'DBZ payment from '||s.buyer,jsonb_build_object('saleId',s.entry_id));
  insert into public.dbz_receipts values(aid,oid,s.id,dt,actor,amt,coalesce(input->>'notes',''),eid);
 elsif k='expense' then
  amt=(input->>'usd')::bigint;
  if amt is null or amt<1 or amt>100000000000 or length(trim(coalesce(input->>'notes','')))=0 then raise exception 'Expense amount and purpose required';end if;
  eid=private.dbz_emit(oid,'expense',dt,amt,actor,input->>'notes');
  insert into public.dbz_expenses values(aid,oid,dt,actor,amt,input->>'notes',eid);
 elsif k='cancel' then
  select * into strict s from public.dbz_sales where id=(input->>'sale_id')::uuid and order_id=oid and not cancelled;
  if dt<s.sold_on or exists(select 1 from public.dbz_receipts where sale_id=s.id) then raise exception 'Paid sales require a reviewed refund correction';end if;
  if length(trim(coalesce(input->>'notes','')))=0 then raise exception 'Cancellation reason required';end if;
  select * into strict target from public.entries where id=s.entry_id;
  eid=private.dbz_emit(oid,'void',dt,0,'dread','Cancelled DBZ sale: '||(input->>'notes'),jsonb_build_object('target',s.entry_id,'_postings','[]'::jsonb));
  update public.dbz_sales set cancelled=true where id=s.id;
 elsif k='price' then
  amt=(input->>'usd')::bigint;
  if amt is null or amt<0 or amt>100000000 then raise exception 'Invalid price';end if;
  update public.dbz_items set suggested_usd=amt where id=(input->>'item_id')::uuid and order_id=oid;
  if not found then raise exception 'Item not found';end if;
 end if;
 return aid;
end $$;
revoke all on function private.dbz_write(jsonb) from public,anon,authenticated;
grant execute on function private.dbz_write(jsonb) to authenticated;
create function public.dbz_write(input jsonb) returns uuid language sql security invoker set search_path='' as $$select private.dbz_write(input)$$;
revoke all on function public.dbz_write(jsonb) from public,anon,authenticated;
grant execute on function public.dbz_write(jsonb) to authenticated;

-- Existing materializer still validates every derived journal. Permit only the
-- function owner's execution context to write DBZ entries for a non-admin.
do $$declare def text;begin
 def=pg_get_functiondef('private.materialize_entry()'::regprocedure);
 def=replace(def,'if not private.is_admin() then raise exception ''Admin access required''; end if;',
 'if not private.is_admin() and not (current_user=pg_get_userbyid((select proowner from pg_proc where oid=''private.dbz_write(jsonb)''::regprocedure)) and e ? ''dbzOrderId'') then raise exception ''Admin access required''; end if;');
 execute def;
end $$;
create function private.dbz_entry_guard() returns trigger language plpgsql security invoker set search_path='' as $$
begin
 if exists(select 1 from public.dbz_orders where id=new.deal_id) or new.payload ? 'dbzOrderId' then
  if current_user<>pg_catalog.pg_get_userbyid((select proowner from pg_catalog.pg_proc where oid='private.dbz_write(jsonb)'::regprocedure)) then raise exception 'Use DBZ page for DBZ transactions';end if;
 end if;
 return new;
end $$;
revoke all on function private.dbz_entry_guard() from public,anon,authenticated;
create trigger dbz_entry_guard before insert on public.entries for each row execute function private.dbz_entry_guard();
commit;
