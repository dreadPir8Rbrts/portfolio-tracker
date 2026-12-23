-- All money is integer USD cents. No portfolio transactions or triggers.
create table public.naruto_preorder_settings (
  singleton boolean primary key default true check(singleton),
  price integer not null check(price between 1 and 100000000),
  cost integer not null check(cost between 0 and 100000000),
  target integer not null check(target between 1 and 100000),
  revision bigint not null default 0
);
insert into public.naruto_preorder_settings(price,cost,target) values (275000,175000,100);

create table public.naruto_preorders (
  id uuid primary key,
  name text not null check(length(trim(name)) between 1 and 200),
  street text not null check(length(trim(street)) between 1 and 300),
  city text not null check(length(trim(city)) between 1 and 120),
  state text not null check(length(trim(state)) between 1 and 120),
  zipcode text not null check(length(trim(zipcode)) between 1 and 30),
  email text not null check(length(email)<=254 and email ~ '^[^@[:space:]]+@[^@[:space:]]+[.][^@[:space:]]+$'),
  quantity integer not null check(quantity between 1 and 10000),
  price integer not null check(price between 1 and 100000000),
  cost integer not null check(cost between 0 and 100000000),
  status text not null check(status in ('pending','shipped','delivered','cancelled')),
  tracking text not null default '' check(length(tracking)<=200),
  shipped date,
  notes text not null default '' check(length(notes)<=3000),
  created_at timestamptz not null default now(),
  created_by text not null default private.person_id(),
  check(status<>'shipped' or shipped is not null)
);

create table public.naruto_preorder_payments (
  id uuid primary key,
  order_id uuid not null references public.naruto_preorders(id),
  kind text not null check(kind in ('payment','refund')),
  amount bigint not null check(amount between 1 and 1000000000000),
  partner text not null check(partner in ('dread','1of1')),
  paid_on date not null,
  notes text not null default '' check(length(notes)<=3000),
  created_by text not null default private.person_id(),
  created_at timestamptz not null default now()
);
create index naruto_payment_order on public.naruto_preorder_payments(order_id);

create table public.naruto_preorder_expenses (
  id uuid primary key,
  order_id uuid references public.naruto_preorders(id),
  kind text not null check(kind in ('supplier','shipping','processing','other')),
  amount bigint not null check(amount between 1 and 1000000000000),
  partner text not null check(partner in ('dread','1of1')),
  paid_on date not null,
  notes text not null default '' check(length(notes)<=3000),
  created_by text not null default private.person_id(),
  created_at timestamptz not null default now()
);
create index naruto_expense_order on public.naruto_preorder_expenses(order_id);

-- The other partner is always the recipient.
create table public.naruto_preorder_settlements (
  id uuid primary key,
  kind text not null check(kind in ('distribution','reimbursement')),
  amount bigint not null check(amount between 1 and 1000000000000),
  partner text not null check(partner in ('dread','1of1')),
  paid_on date not null,
  notes text not null default '' check(length(notes)<=3000),
  created_by text not null default private.person_id(),
  created_at timestamptz not null default now()
);

do $$
declare t text;
begin
  foreach t in array array['naruto_preorder_settings','naruto_preorders','naruto_preorder_payments','naruto_preorder_expenses','naruto_preorder_settlements'] loop
    execute format('alter table public.%I enable row level security',t);
    execute format('revoke all on public.%I from public, anon, authenticated',t);
    execute format('grant select on public.%I to authenticated',t);
    execute format('create policy partners_read on public.%I for select to authenticated using ((select private.person_id()) in (''dread'',''1of1''))',t);
  end loop;
end $$;

create function public.naruto_preorder_read() returns jsonb language sql stable security invoker set search_path='' as $$
  select jsonb_build_object(
    'settings',to_jsonb(s),
    'orders',coalesce((select jsonb_agg(o order by created_at desc,id) from public.naruto_preorders o),'[]'),
    'payments',coalesce((select jsonb_agg(p order by paid_on desc,created_at desc) from public.naruto_preorder_payments p),'[]'),
    'expenses',coalesce((select jsonb_agg(e order by paid_on desc,created_at desc) from public.naruto_preorder_expenses e),'[]'),
    'settlements',coalesce((select jsonb_agg(t order by paid_on desc,created_at desc) from public.naruto_preorder_settlements t),'[]')
  ) from public.naruto_preorder_settings s
$$;

-- Partners cannot mutate the underlying tables directly. Serialize the two
-- editors on the revision so stale forms and repeated submissions fail closed.
create function private.naruto_preorder_write(input jsonb) returns void
language plpgsql security definer set search_path='' as $$
declare
  k text:=input->>'kind';
  key_id uuid:=(input->>'id')::uuid;
  oid uuid:=(input->>'order_id')::uuid;
  amt bigint:=(input->>'amount')::bigint;
  actor text:=input->>'partner';
  dt date:=(input->>'paid_on')::date;
  memo text:=coalesce(input->>'notes','');
  o public.naruto_preorders;
  gross bigint;
  refunded bigint;
begin
  if coalesce(private.person_id(),'') not in ('dread','1of1') then raise exception 'Access denied'; end if;
  update public.naruto_preorder_settings set revision=revision+1 where revision=(input->>'revision')::bigint;
  if not found then raise exception 'Preorders changed. Refresh and try again.'; end if;
  if k='settings' then
    update public.naruto_preorder_settings set price=(input->>'price')::int,cost=(input->>'cost')::int,target=(input->>'target')::int;
    return;
  elsif k in ('create','edit') then
    o:=jsonb_populate_record(null::public.naruto_preorders,input-'created_by'-'created_at');
    oid:=key_id;
    if k='create' then
      insert into public.naruto_preorders(id,name,street,city,state,zipcode,email,quantity,price,cost,status,tracking,shipped,notes)
      values(oid,o.name,o.street,o.city,o.state,o.zipcode,o.email,o.quantity,o.price,o.cost,o.status,coalesce(o.tracking,''),o.shipped,memo);
      if amt<0 then raise exception 'Invalid payment amount'; end if;
      if amt>0 then
        insert into public.naruto_preorder_payments(id,order_id,kind,amount,partner,paid_on,notes)
          values(gen_random_uuid(),oid,'payment',amt,actor,dt,'Initial payment');
      end if;
    else
      update public.naruto_preorders set name=o.name,street=o.street,city=o.city,state=o.state,zipcode=o.zipcode,email=o.email,
        quantity=o.quantity,price=o.price,cost=o.cost,status=o.status,tracking=coalesce(o.tracking,''),shipped=o.shipped,notes=memo where id=oid;
      if not found then raise exception 'Unknown preorder'; end if;
    end if;
  elsif k in ('payment','refund') then
    insert into public.naruto_preorder_payments(id,order_id,kind,amount,partner,paid_on,notes) values(key_id,oid,k,amt,actor,dt,memo);
  elsif k in ('supplier','shipping','processing','other') then
    insert into public.naruto_preorder_expenses(id,order_id,kind,amount,partner,paid_on,notes) values(key_id,oid,k,amt,actor,dt,memo);
    return;
  elsif k in ('reimbursement','distribution') then
    insert into public.naruto_preorder_settlements(id,kind,amount,partner,paid_on,notes) values(key_id,k,amt,actor,dt,memo);
    return;
  else raise exception 'Unknown preorder action';
  end if;
  select * into strict o from public.naruto_preorders where id=oid;
  select coalesce(sum(amount) filter(where kind='payment'),0),coalesce(sum(amount) filter(where kind='refund'),0)
    into gross,refunded from public.naruto_preorder_payments where order_id=oid;
  if refunded>gross then raise exception 'Refund exceeds payments'; end if;
  if gross>o.price::bigint*o.quantity then raise exception 'Payments exceed order total'; end if;
  if o.status='cancelled' and gross<>refunded then raise exception 'Refund payments before cancelling'; end if;
end $$;

create function public.naruto_preorder_write(input jsonb) returns void language sql security invoker set search_path='' as $$
  select private.naruto_preorder_write(input)
$$;
revoke all on function private.naruto_preorder_write(jsonb), public.naruto_preorder_write(jsonb), public.naruto_preorder_read() from public,anon,authenticated;
grant execute on function private.naruto_preorder_write(jsonb), public.naruto_preorder_write(jsonb), public.naruto_preorder_read() to authenticated;
