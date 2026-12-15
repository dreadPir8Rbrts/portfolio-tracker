begin;
-- Preserve invoice unit values as allocation weights when supplier settles
-- for a corrected total. A correction is allowed only alongside final payment.
do $$declare def text;begin
 def=pg_get_functiondef('private.dbz_write(jsonb)'::regprocedure);
 if position('basis=round(paidusd::numeric*o.cad_total/paidcad)' in def)=0 then raise exception 'Unexpected DBZ writer';end if;
 def=replace(def,'amt bigint; cad bigint;', 'original_cad_total bigint; amt bigint; cad bigint;');
 def=replace(def,'if paidcad>o.cad_total then', $patch$
 original_cad_total=o.cad_total;
 if input ? 'corrected_cad_total' then
  if k<>'supplier' or (input->>'expected_cad_total')::bigint is distinct from o.cad_total then raise exception 'Supplier total changed';end if;
  if (input->>'corrected_cad_total')::bigint is distinct from paidcad or paidcad>o.cad_total or length(trim(coalesce(input->>'correction_note','')))=0 then raise exception 'Correction must settle supplier balance and include a note';end if;
  update public.dbz_orders set cad_total=paidcad where id=oid;
  o.cad_total=paidcad;
 end if;
 if paidcad>o.cad_total then$patch$);
 def=replace(def,'with portions as(select i.*,floor(basis::numeric*cad_unit*quantity/o.cad_total)::bigint base,mod(basis::numeric*cad_unit*quantity,o.cad_total) rem', 'select sum(cad_unit*quantity) into totalcad from public.dbz_items where order_id=oid; with portions as(select i.*,floor(basis::numeric*cad_unit*quantity/totalcad)::bigint base,mod(basis::numeric*cad_unit*quantity,totalcad) rem');
 def=replace(def,'update public.dbz_actions set before_cost=oldd,after_cost=d where id=aid;', 'update public.dbz_actions set before_cost=oldd||jsonb_build_object(''supplier_cad_total'',original_cad_total),after_cost=d||jsonb_build_object(''supplier_cad_total'',o.cad_total,''invoice_cad_total'',totalcad,''correction_note'',input->>''correction_note'') where id=aid;');
 execute def;
end $$;
commit;
