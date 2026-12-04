begin;
alter table public.dbz_items add column disposition text not null default 'resale' check(disposition in ('resale','personal'));
-- Keep original purchase quantities and cost basis; disposition only controls sales.
do $$declare def text;begin
 def=pg_get_functiondef('private.dbz_write(jsonb)'::regprocedure);
 if position('k not in (''create'',''supplier'',''sale'',''receipt'',''expense'',''cancel'',''price'')' in def)=0 then raise exception 'Unexpected DBZ writer version';end if;
 def=replace(def,'k not in (''create'',''supplier'',''sale'',''receipt'',''expense'',''cancel'',''price'')','k not in (''create'',''supplier'',''sale'',''receipt'',''expense'',''cancel'',''price'',''disposition'')');
 def=replace(def,'qty=(line->>''quantity'')::integer;amt=', 'if ii.disposition<>''resale'' then raise exception ''Set is kept for personal use and unavailable for sale: %'',ii.name;end if; qty=(line->>''quantity'')::integer;amt=');
 def=replace(def,'elsif k=''price'' then',$replace$elsif k='disposition' then
  if input->>'disposition' is null or input->>'disposition' not in ('resale','personal') then raise exception 'Invalid disposition';end if;
  select * into strict ii from public.dbz_items where id=(input->>'item_id')::uuid and order_id=oid;
  update public.dbz_items set disposition=input->>'disposition' where id=ii.id;
 elsif k='price' then$replace$);
 execute def;
end $$;
commit;
