begin;
alter table public.dbz_orders add column received_on date;
update public.dbz_orders set received_on=acquired;
alter table public.dbz_sales add column shipped_on date;
alter table public.dbz_sales add constraint dbz_shipping_after_sale check(shipped_on is null or shipped_on>=sold_on);
alter table public.dbz_lines alter column unit_usd drop not null;
alter table public.dbz_lines add column line_total bigint;
update public.dbz_lines set line_total=quantity::bigint*unit_usd;
alter table public.dbz_lines alter column line_total set not null;
alter table public.dbz_lines add constraint dbz_line_total_valid check(line_total between 0 and 100000000000 and (unit_usd is null or line_total=quantity::bigint*unit_usd));
do $$declare def text;begin
 def=pg_get_functiondef('private.dbz_write(jsonb)'::regprocedure);
 if position('total=total+qty*amt' in def)=0 then raise exception 'Unexpected DBZ writer version';end if;
 def=replace(def,'''price'',''disposition'')','''price'',''disposition'',''ship'')');
 def=replace(def,'insert into public.dbz_orders(id,name,acquired,cad_total) values(oid,''Dragon Ball Z booster packs'',dt,totalcad);','insert into public.dbz_orders(id,name,acquired,cad_total,received_on) values(oid,''Dragon Ball Z booster packs'',dt,totalcad,dt);');
 def=replace(def,'if k not in (''price'') and (dt is null or dt<o.acquired)', 'if k not in (''price'') and (dt is null or (k not in (''sale'',''receipt'') and dt<o.acquired))');
 def=replace(def,'qty=(line->>''quantity'')::integer;amt=(line->>''unit_usd'')::bigint;', 'qty=(line->>''quantity'')::integer;amt=case when line ? ''line_total'' then (line->>''line_total'')::bigint else qty::bigint*(line->>''unit_usd'')::bigint end;');
 def=replace(def,'amt>100000000 then raise exception ''Invalid quantity or price''','amt>100000000000 then raise exception ''Invalid quantity or price''');
 def=replace(def,'total=total+qty*amt','total=total+amt');
 def=replace(def,'insert into public.dbz_sales values(', 'insert into public.dbz_sales(id,order_id,sold_on,buyer,platform,notes,total,cancelled,entry_id) values(');
 def=replace(def,'insert into public.dbz_lines(sale_id,item_id,quantity,unit_usd) values(aid,(line->>''item_id'')::uuid,(line->>''quantity'')::integer,(line->>''unit_usd'')::bigint);',
 'insert into public.dbz_lines(sale_id,item_id,quantity,unit_usd,line_total) values(aid,(line->>''item_id'')::uuid,(line->>''quantity'')::integer,(line->>''unit_usd'')::bigint,coalesce((line->>''line_total'')::bigint,(line->>''quantity'')::bigint*(line->>''unit_usd'')::bigint));');
 def=replace(def,'if dt<s.sold_on or exists(select 1 from public.dbz_receipts where sale_id=s.id)', 'if dt<s.sold_on or s.shipped_on is not null or exists(select 1 from public.dbz_receipts where sale_id=s.id)');
 def=replace(def,'elsif k=''receipt'' then',$ship$elsif k='ship' then
  select * into strict s from public.dbz_sales where id=(input->>'sale_id')::uuid and order_id=oid and not cancelled;
  if s.shipped_on is not null or o.received_on is null or dt<o.received_on or dt<s.sold_on then raise exception 'Shipment must follow stock receipt and sale; shipment already recorded or stock not received';end if;
  update public.dbz_sales set shipped_on=dt where id=s.id;
 elsif k='receipt' then$ship$);
 execute def;
end $$;
commit;
