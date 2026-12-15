begin;
-- Keep the original DBZ IDs, RPC, permissions and CAD invoice data intact.
-- USD invoices have a fixed cost even if the supplier is still owed money.
alter table public.dbz_orders
  add column supplier_currency text not null default 'CAD',
  add column usd_total bigint check (usd_total between 1 and 100000000000),
  add column rounding_usd bigint not null default 0,
  alter column cad_total drop not null,
  add constraint pack_invoice_currency check (
    (supplier_currency='CAD' and cad_total is not null and usd_total is null and rounding_usd=0)
    or (supplier_currency='USD' and usd_total is not null and cad_total is null)
  );
alter table public.dbz_items
  alter column suggested_usd drop not null,
  alter column cad_unit drop not null,
  add constraint pack_unit_price check (cad_unit is not null or original_usd>0);
alter table public.dbz_payments alter column cad drop not null;

CREATE OR REPLACE FUNCTION private.dbz_write(input jsonb)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
 currency_code text;
 order_name text;
 supplier text;
 received date;
 invoice bigint;
 adjustment bigint;
 oid uuid:=(input->>'order_id')::uuid; aid uuid:=(input->>'id')::uuid; k text:=input->>'kind';
 actor text:=input->>'person'; dt date:=(input->>'date')::date; o public.dbz_orders; s public.dbz_sales;
 original_cad_total bigint; amt bigint; cad bigint; paidcad bigint; paidusd bigint; basis bigint; quoted_total bigint; eid uuid; item jsonb; inv jsonb; d jsonb; oldd jsonb;
 total bigint:=0; qty integer; used integer; ii public.dbz_items; line jsonb; sold jsonb:='[]'; post jsonb; target public.entries;
begin
 if auth.uid() is null or not coalesce(private.is_admin() or private.person_id() in ('dread','1of1'),false) then raise exception 'Pack order access required';end if;
 if aid is null or oid is null or k is null or k not in ('create','supplier','sale','receipt','expense','cancel','price','disposition','ship') then raise exception 'Invalid pack order request';end if;
 if not private.is_admin() and k not in ('sale','receipt') then raise exception 'Admin access required';end if;
 perform pg_advisory_xact_lock(90128672);
 if exists(select 1 from public.dbz_actions where id=aid) then
  if exists(select 1 from public.dbz_actions where id=aid and request=input and created_by=auth.uid()) then return aid;end if;
  raise exception 'Request ID already used';end if;
 if k='create' then
  currency_code := coalesce(input->>'supplier_currency','CAD');
  order_name := trim(coalesce(input->>'name',case when currency_code='CAD' then 'Dragon Ball Z booster packs' end));
  supplier := trim(coalesce(input->>'source','Supplier invoice ('||currency_code||')'));
  received := coalesce((input->>'received_on')::date,dt);
  if currency_code not in ('USD','CAD') or coalesce(length(order_name),0) not between 1 and 200
     or length(supplier) not between 1 and 200 then raise exception 'Invalid currency, order name or supplier'; end if;
  if dt is null or coalesce(jsonb_array_length(input->'items'),0) not between 1 and 100 then
    raise exception 'Order date and items required';
  end if;
  if currency_code='USD' then
    invoice := (input->>'usd_total')::bigint;
    adjustment := coalesce((input->>'rounding_usd')::bigint,0);
    if input ? 'cad_total' or invoice is null or invoice not between 1 and 100000000000
       or exists(select from jsonb_array_elements(input->'items') x
          where x->>'cad_unit' is not null or coalesce((x->>'original_usd')::bigint,0)<1) then
      raise exception 'USD invoice and positive USD unit costs required';
    end if;
    -- Allocate the explicitly supplied rounding difference by quoted line value.
    -- Largest remainders get any leftover cents, with stable ID tie breaking.
    with amounts as (
      select x, (x->>'quantity')::bigint*(x->>'original_usd')::bigint weight
      from jsonb_array_elements(input->'items') x
    ), portions as (
      select x, sum(weight) over() quoted,
        floor(invoice::numeric*weight/nullif(sum(weight) over(),0))::bigint base,
        mod(invoice::numeric*weight,nullif(sum(weight) over(),0)) remainder
      from amounts
    )
    select max(quoted),jsonb_agg(jsonb_build_object(
        'id',x->>'id','kind','lot','name',x->>'name','quantity',(x->>'quantity')::integer,
        'cost',base+case when rank_no<=extra then 1 else 0 end,
        'notes','Fixed USD invoice including allocated rounding') order by x->>'id')
      into quoted_total,inv
      from (select *,row_number() over(order by remainder desc,x->>'id') rank_no,
                   invoice-sum(base) over() extra from portions) ranked;
    if quoted_total+adjustment is distinct from invoice then
      raise exception 'USD lines plus rounding must match the invoice';
    end if;
  else
    if input ? 'usd_total' or input ? 'rounding_usd' then raise exception 'CAD invoice required'; end if;
    adjustment := 0;
    select sum((x->>'quantity')::bigint*(x->>'cad_unit')::bigint) into invoice from jsonb_array_elements(input->'items') x;
    if invoice is null or invoice is distinct from (input->>'cad_total')::bigint then raise exception 'CAD lines do not match invoice';end if;
    -- The first payment reprices the CAD placeholders within this transaction.
    select jsonb_agg(jsonb_build_object('id',x->>'id','kind','lot','name',x->>'name','quantity',(x->>'quantity')::integer,'cost',(x->>'quantity')::bigint*(x->>'cad_unit')::bigint,'notes','Provisional pack cost')) into inv from jsonb_array_elements(input->'items') x;
  end if;
  d:=jsonb_build_object('id',oid,'dbzOrderId',oid,'costProvisional',currency_code='CAD',
    'name',order_name,'source',supplier,'acquired',received,'cost',invoice,
    'notes',coalesce(input->>'order_notes','Booster pack order'),'grade','','variant','',
    'items',order_name,'fundingMode','payments','members',jsonb_build_array(
      jsonb_build_object('person','dread','weight',50,'funded',0),
      jsonb_build_object('person','1of1','weight',50,'funded',0)),'inventory',inv);
  insert into public.deals(id,payload) values(oid,d);
  insert into public.dbz_orders(id,name,acquired,cad_total,received_on,supplier_currency,usd_total,rounding_usd)
    values(oid,order_name,received,case when currency_code='CAD' then invoice end,received,
           currency_code,case when currency_code='USD' then invoice end,adjustment);
  for item in select value from jsonb_array_elements(input->'items') loop
   insert into public.dbz_items(id,order_id,name,quantity,cad_unit,suggested_usd,original_usd)
     values((item->>'id')::uuid,oid,item->>'name',(item->>'quantity')::integer,
       (item->>'cad_unit')::bigint,(item->>'suggested_usd')::bigint,(item->>'original_usd')::bigint);
  end loop;
 end if;
 select * into strict o from public.dbz_orders where id=oid for update;
 if k not in ('price') and (dt is null or (k not in ('sale','receipt','create','supplier') and dt<o.acquired)) then raise exception 'Date precedes order';end if;
 if k in ('create','supplier','receipt','expense') and (actor is null or actor not in ('dread','1of1')) then raise exception 'Choose Dread or 1of1';end if;
 insert into public.dbz_actions(id,order_id,kind,request) values(aid,oid,k,input);
 if k in ('create','supplier') then
  if o.supplier_currency='USD' then
    if input ?| array['cad','corrected_cad_total','expected_cad_total'] then
      raise exception 'USD orders accept USD payments only';
    end if;
    amt := (input->>'usd')::bigint;
    select coalesce(sum(p.usd),0) into paidusd from public.dbz_payments p where order_id=oid;
    if amt is null or amt<1 or amt>o.usd_total-paidusd then
      raise exception 'Invalid payment or amount exceeds USD supplier balance';
    end if;
    -- Payment changes partner funding only. It never reprices USD inventory.
  else
  cad=(input->>'cad')::bigint;amt=(input->>'usd')::bigint;
  if cad is null or amt is null or cad<1 or amt<1 or amt>100000000000 then raise exception 'Positive CAD and actual USD payment required';end if;
  select coalesce(sum(p.cad),0),coalesce(sum(p.usd),0) into paidcad,paidusd from public.dbz_payments p where order_id=oid;
  paidcad=paidcad+cad;paidusd=paidusd+amt;
  
 original_cad_total=o.cad_total;
 if input ? 'corrected_cad_total' then
  if k<>'supplier' or (input->>'expected_cad_total')::bigint is distinct from o.cad_total then raise exception 'Supplier total changed';end if;
  if (input->>'corrected_cad_total')::bigint is distinct from paidcad or paidcad>o.cad_total or length(trim(coalesce(input->>'correction_note','')))=0 then raise exception 'Correction must settle supplier balance and include a note';end if;
  update public.dbz_orders set cad_total=paidcad where id=oid;
  o.cad_total=paidcad;
 end if;
 if paidcad>o.cad_total then raise exception 'Payment exceeds CAD supplier balance';end if;
  basis=round(paidusd::numeric*o.cad_total/paidcad);
  if basis>100000000000 then raise exception 'Order cost limit exceeded';end if;
  select payload into oldd from public.deals where id=oid;
  -- Largest-remainder allocation preserves every USD cent across invoice lines.
  select sum(cad_unit*quantity) into quoted_total from public.dbz_items where order_id=oid; with portions as(select i.*,floor(basis::numeric*cad_unit*quantity/quoted_total)::bigint base,mod(basis::numeric*cad_unit*quantity,quoted_total) rem from public.dbz_items i where order_id=oid),
  ranked as(select *,row_number() over(order by rem desc,id) rn,basis-sum(base) over() leftover from portions),
  costs as(select id,base+case when rn<=leftover then 1 else 0 end val from ranked)
  update public.inventory_items i set cost_cents=c.val from costs c where i.id=c.id;
  select jsonb_agg(jsonb_build_object('id',i.id,'kind','lot','name',i.name,'quantity',i.quantity,'cost',v.cost_cents,'notes','Pack inventory; cost follows actual supplier payments') order by i.id) into inv from public.dbz_items i join public.inventory_items v on v.id=i.id where i.order_id=oid;
  d=oldd||jsonb_build_object('cost',basis,'costProvisional',paidcad<o.cad_total,'inventory',inv,'notes',case when paidcad<o.cad_total then 'Pack order; USD cost provisional at actual blended payment exchange rate' else 'Pack order; final USD cost from actual supplier payments' end);
  update public.deals set payload=d where id=oid;
  update public.transactions set amount_cents=basis,notes=d->>'notes' where id=oid;
  update public.transaction_allocations set amount_cents=case when person_id='dread' then (basis+1)/2 else basis/2 end where transaction_id=oid and purpose='cost_share';
  update public.dbz_actions set before_cost=oldd||jsonb_build_object('supplier_cad_total',original_cad_total),after_cost=d||jsonb_build_object('supplier_cad_total',o.cad_total,'invoice_cad_total',quoted_total,'correction_note',input->>'correction_note') where id=aid;
  end if;
  eid=private.dbz_emit(oid,'purchase_funding',dt,amt,actor,coalesce(nullif(input->>'notes',''),o.name||' supplier payment'));
  insert into public.dbz_payments values(aid,oid,dt,actor,cad,amt,coalesce(input->>'notes',''),eid);
 elsif k='sale' then
  if length(trim(coalesce(input->>'buyer','')))=0 or jsonb_array_length(input->'lines') not between 1 and 100 then raise exception 'Buyer and sale lines required';end if;
  for line in select value from jsonb_array_elements(input->'lines') loop
   select * into strict ii from public.dbz_items where id=(line->>'item_id')::uuid and order_id=oid;
   if ii.disposition<>'resale' then raise exception 'Set is kept for personal use and unavailable for sale: %',ii.name;end if; qty=(line->>'quantity')::integer;amt=case when line ? 'line_total' then (line->>'line_total')::bigint else qty::bigint*(line->>'unit_usd')::bigint end;
   if qty is null or qty<1 or amt is null or amt<0 or amt>100000000000 then raise exception 'Invalid quantity or price';end if;
   select coalesce(sum(l.quantity),0) into used from public.dbz_lines l join public.dbz_sales x on x.id=l.sale_id where l.item_id=ii.id and not x.cancelled;
   if qty+used>ii.quantity then raise exception 'Quantity exceeds remaining stock for %',ii.name;end if;
   total=total+amt;sold=sold||jsonb_build_array(jsonb_build_object('itemId',ii.id,'quantity',qty));
  end loop;
  if total<1 or total>100000000000 then raise exception 'Invalid sale total';end if;
  eid=private.dbz_emit(oid,'sale',dt,0,'dread',o.name||' sale to '||(input->>'buyer'),jsonb_build_object('saleTerms',jsonb_build_object('total',total,'fees',0),'soldItems',sold));
  insert into public.dbz_sales(id,order_id,sold_on,buyer,platform,notes,total,cancelled,entry_id) values(aid,oid,dt,input->>'buyer',coalesce(input->>'platform',''),coalesce(input->>'notes',''),total,false,eid);
  for line in select value from jsonb_array_elements(input->'lines') loop
   insert into public.dbz_lines(sale_id,item_id,quantity,unit_usd,line_total) values(aid,(line->>'item_id')::uuid,(line->>'quantity')::integer,(line->>'unit_usd')::bigint,coalesce((line->>'line_total')::bigint,(line->>'quantity')::bigint*(line->>'unit_usd')::bigint));
  end loop;
 elsif k='ship' then
  select * into strict s from public.dbz_sales where id=(input->>'sale_id')::uuid and order_id=oid and not cancelled;
  if s.shipped_on is not null or o.received_on is null or dt<o.received_on or dt<s.sold_on then raise exception 'Shipment must follow stock receipt and sale; shipment already recorded or stock not received';end if;
  update public.dbz_sales set shipped_on=dt where id=s.id;
 elsif k='receipt' then
  select * into strict s from public.dbz_sales where id=(input->>'sale_id')::uuid and order_id=oid and not cancelled;
  amt=(input->>'usd')::bigint;
  if dt<s.sold_on or amt is null or amt<1 or amt+(select coalesce(sum(amount),0) from public.dbz_receipts where sale_id=s.id and reversed_on is null)>s.total then raise exception 'Invalid receipt date or amount exceeds amount owed';end if;
  eid=private.dbz_emit(oid,'sale',dt,amt,actor,o.name||' payment from '||s.buyer,jsonb_build_object('saleId',s.entry_id));
  insert into public.dbz_receipts(id,order_id,sale_id,received_on,collector,amount,notes,entry_id) values(aid,oid,s.id,dt,actor,amt,coalesce(input->>'notes',''),eid);
 elsif k='expense' then
  amt=(input->>'usd')::bigint;
  if amt is null or amt<1 or amt>100000000000 or length(trim(coalesce(input->>'notes','')))=0 then raise exception 'Expense amount and purpose required';end if;
  eid=private.dbz_emit(oid,'expense',dt,amt,actor,input->>'notes');
  insert into public.dbz_expenses values(aid,oid,dt,actor,amt,input->>'notes',eid);
 elsif k='cancel' then
  select * into strict s from public.dbz_sales where id=(input->>'sale_id')::uuid and order_id=oid and not cancelled;
  if dt<s.sold_on or s.shipped_on is not null or exists(select 1 from public.dbz_receipts where sale_id=s.id and reversed_on is null) then raise exception 'Paid sales require a reviewed refund correction';end if;
  if length(trim(coalesce(input->>'notes','')))=0 then raise exception 'Cancellation reason required';end if;
  select * into strict target from public.entries where id=s.entry_id;
  eid=private.dbz_emit(oid,'void',dt,0,'dread','Cancelled pack sale: '||(input->>'notes'),jsonb_build_object('target',s.entry_id,'_postings','[]'::jsonb));
  update public.dbz_sales set cancelled=true where id=s.id;
 elsif k='disposition' then
  if input->>'disposition' is null or input->>'disposition' not in ('resale','personal') then raise exception 'Invalid disposition';end if;
  select * into strict ii from public.dbz_items where id=(input->>'item_id')::uuid and order_id=oid;
  update public.dbz_items set disposition=input->>'disposition' where id=ii.id;
 elsif k='price' then
  amt=(input->>'usd')::bigint;
  if amt is null or amt<0 or amt>100000000 then raise exception 'Invalid price';end if;
  update public.dbz_items set suggested_usd=amt where id=(input->>'item_id')::uuid and order_id=oid;
  if not found then raise exception 'Item not found';end if;
 end if;
 return aid;
end $function$;
commit;
