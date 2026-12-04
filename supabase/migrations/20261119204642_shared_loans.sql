begin;
-- Principal receivables shared equally by two partners; never card inventory/revenue.
create table public.loans (
 id uuid primary key,
 borrower text not null check(length(trim(borrower)) between 1 and 200),
 owner_a text not null references public.people(id),
 owner_b text not null references public.people(id),
 notes text not null default '' check(length(notes)<=5000),
 created_at timestamptz not null default now(),
 created_by uuid not null default auth.uid() references auth.users(id),
 check(owner_a<>owner_b)
);
create index loans_owner_a_idx on public.loans(owner_a);
create index loans_owner_b_idx on public.loans(owner_b);
create index loans_creator_idx on public.loans(created_by);
create table public.loan_movements (
 id uuid primary key,
 loan_id uuid not null references public.loans(id),
 kind text not null check(kind in ('advance','repayment')),
 occurred_on date not null,
 amount_cents bigint not null check(amount_cents between 1 and 100000000000),
 person_id text not null references public.people(id),
 notes text not null check(length(trim(notes)) between 1 and 5000),
 entry_id uuid not null unique references public.entries(id),
 seq bigint generated always as identity unique,
 created_at timestamptz not null default now(),
 created_by uuid not null default auth.uid() references auth.users(id)
);
create index loan_movements_loan_idx on public.loan_movements(loan_id,occurred_on,seq);
create index loan_movements_person_idx on public.loan_movements(person_id);
create index loan_movements_creator_idx on public.loan_movements(created_by);
alter table public.loans enable row level security;
alter table public.loan_movements enable row level security;
revoke all on public.loans,public.loan_movements from public,anon,authenticated;
grant select on public.loans,public.loan_movements to authenticated;
create policy loans_read on public.loans for select to authenticated using (
 (select private.is_admin()) or (select private.person_id()) in (owner_a,owner_b));
create policy loan_movements_read on public.loan_movements for select to authenticated using (
 exists(select 1 from public.loans l where l.id=loan_id));

-- Definer is intentional: clients have no direct write privileges. This is the
-- only writer; it authenticates an admin and derives the partner postings itself.
create function private.record_loan_movement(loan_data jsonb,movement jsonb,expected_count integer)
returns uuid language plpgsql security definer set search_path='' as $$
declare l public.loans; lid uuid; mid uuid; eid uuid; actor text; other text;
 k text; dt date; amt bigint; outstanding bigint; remaining bigint;
 share_before bigint; share_after bigint; share_change bigint; sender text; recipient text; e jsonb;
begin
 if auth.uid() is null or not private.is_admin() then raise exception 'Admin access required';end if;
 perform pg_advisory_xact_lock(90128672);
 if (select count(*) from public.entries) is distinct from expected_count then raise exception 'Ledger changed. Refresh and try again.';end if;
 lid=(movement->>'loan_id')::uuid;mid=(movement->>'id')::uuid;
 select * into l from public.loans where id=lid for update;
 if l.id is null then
  if loan_data is null or (loan_data->>'id')::uuid is distinct from lid then raise exception 'New loan details required';end if;
  insert into public.loans(id,borrower,owner_a,owner_b,notes)
  values(lid,loan_data->>'borrower',loan_data->>'owner_a',loan_data->>'owner_b',coalesce(loan_data->>'notes','')) returning * into l;
 elsif loan_data is not null then raise exception 'Loan already exists';end if;
 if exists(select 1 from public.loan_movements where id=mid) then raise exception 'Movement already recorded';end if;
 k=movement->>'kind';dt=(movement->>'occurred_on')::date;amt=(movement->>'amount_cents')::bigint;actor=movement->>'person_id';
 if k is null or k not in ('advance','repayment') or dt is null or amt is null or amt<1 or amt>100000000000 or actor is null or actor not in (l.owner_a,l.owner_b) then raise exception 'Invalid loan movement';end if;
 if exists(select 1 from public.loan_movements where loan_id=lid and occurred_on>dt) then raise exception 'Record loan movements in date order; earlier corrections require reviewed reconciliation';end if;
 select coalesce(sum(case when kind='advance' then amount_cents else -amount_cents end),0) into outstanding from public.loan_movements where loan_id=lid;
 remaining=outstanding+case when k='advance' then amt else -amt end;
 if remaining<0 or remaining>100000000000 then raise exception 'Repayment exceeds principal or loan limit exceeded';end if;
 other=case when actor=l.owner_a then l.owner_b else l.owner_a end;
 -- Allocate outstanding principal, not each installment independently. Owner A
 -- receives the odd cent, so splitting repayments cannot leave rounding debt.
 share_before=case when other=l.owner_a then (outstanding+1)/2 else outstanding/2 end;
 share_after=case when other=l.owner_a then (remaining+1)/2 else remaining/2 end;
 share_change=abs(share_after-share_before);
 sender=case when k='advance' then actor else other end;
 recipient=case when k='advance' then other else actor end;
 eid=gen_random_uuid();
 e=jsonb_build_object('id',eid,'dealId',null,'kind',case when k='advance' then 'on_behalf' else 'payment' end,
 'date',dt,'amount',share_change,'fees',0,'from',sender,'to',recipient,'notes',movement->>'notes','close',false,'target',null,
 'reference','loan:'||lid::text||':'||mid::text,'loanId',lid,'loanAmount',amt,
 '_postings',jsonb_build_array(jsonb_build_object('person',sender,'amount',share_change),jsonb_build_object('person',recipient,'amount',-share_change)));
 perform public.append_entry(e,expected_count);
 insert into public.loan_movements(id,loan_id,kind,occurred_on,amount_cents,person_id,notes,entry_id)
 values(mid,lid,k,dt,amt,actor,movement->>'notes',eid);
 return mid;
end $$;
revoke all on function private.record_loan_movement(jsonb,jsonb,integer) from public,anon,authenticated;
grant execute on function private.record_loan_movement(jsonb,jsonb,integer) to authenticated;
create function public.record_loan_movement(loan_data jsonb,movement jsonb,expected_count integer)
returns uuid language sql security invoker set search_path='' as $$
 select private.record_loan_movement(loan_data,movement,expected_count)
$$;
revoke all on function public.record_loan_movement(jsonb,jsonb,integer) from public,anon,authenticated;
grant execute on function public.record_loan_movement(jsonb,jsonb,integer) to authenticated;
-- Reversing just the partner share would leave the loan principal inconsistent.
create function private.protect_loan_reversal() returns trigger language plpgsql security invoker set search_path='' as $$
begin
 if new.payload->>'kind'='void' and exists(select 1 from public.loan_movements where entry_id=(new.payload->>'target')::uuid) then
 raise exception 'Loan corrections must reconcile principal and partner shares together';end if;
 return new;
end $$;
revoke all on function private.protect_loan_reversal() from public,anon,authenticated;
create trigger loan_reversal_guard before insert on public.entries for each row execute function private.protect_loan_reversal();
commit;
