create table if not exists public.app_expense_allocation_buckets (
  allocation_id uuid primary key default gen_random_uuid(),
  cycle_id uuid not null references public.app_expense_cycles(cycle_id) on delete cascade,
  nest_id bigint not null references public.company_nests(nest_id) on delete cascade,
  allocation_key text not null,
  allocation_name text not null,
  allocation_type text not null default 'custom'
    check (allocation_type in ('general', 'fuel_vehicle', 'fuel_generator', 'custom')),
  notes text,
  created_by uuid references auth.users(id) on delete set null,
  updated_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (cycle_id, nest_id, allocation_key)
);

create table if not exists public.app_expense_allocation_months (
  monthly_allocation_id uuid primary key default gen_random_uuid(),
  allocation_id uuid not null references public.app_expense_allocation_buckets(allocation_id) on delete cascade,
  month_start date not null,
  allocated_amount numeric(14, 2) not null default 0 check (allocated_amount >= 0),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (allocation_id, month_start),
  check (extract(day from month_start) = 1)
);

alter table public.app_expense_entries
  add column if not exists allocation_id uuid references public.app_expense_allocation_buckets(allocation_id),
  add column if not exists fuel_asset_id uuid references public.app_expense_fuel_assets(asset_id) on delete set null,
  add column if not exists expense_date date;

update public.app_expense_entries
set expense_date = coalesce(expense_date, created_at::date)
where expense_date is null;

alter table public.app_expense_entries
  alter column expense_date set default current_date,
  alter column expense_date set not null;

create index if not exists app_expense_allocation_buckets_nest_cycle_idx
  on public.app_expense_allocation_buckets(cycle_id, nest_id, allocation_type);
create index if not exists app_expense_allocation_months_month_idx
  on public.app_expense_allocation_months(allocation_id, month_start);
create index if not exists app_expense_entries_allocation_date_idx
  on public.app_expense_entries(cycle_id, nest_id, allocation_id, expense_date)
  where allocation_id is not null;

alter table public.app_expense_allocation_buckets enable row level security;
alter table public.app_expense_allocation_months enable row level security;

revoke all on public.app_expense_allocation_buckets from anon, authenticated;
revoke all on public.app_expense_allocation_months from anon, authenticated;
grant select, insert, update, delete on public.app_expense_allocation_buckets to authenticated;
grant select, insert, update, delete on public.app_expense_allocation_months to authenticated;
grant all on public.app_expense_allocation_buckets to service_role;
grant all on public.app_expense_allocation_months to service_role;

drop policy if exists app_expense_allocation_buckets_read on public.app_expense_allocation_buckets;
create policy app_expense_allocation_buckets_read
on public.app_expense_allocation_buckets
for select to authenticated
using (
  public.app_user_has_role('it_admin')
  or exists (
    select 1
    from public.app_expense_cycles c
    join public.app_user_country_access a
      on lower(a.country) = lower(c.country)
    where c.cycle_id = app_expense_allocation_buckets.cycle_id
      and a.user_id = auth.uid()
  )
  or exists (
    select 1
    from public.app_user_nest_access a
    where a.user_id = auth.uid()
      and a.nest_id = app_expense_allocation_buckets.nest_id
  )
);

drop policy if exists app_expense_allocation_buckets_manage on public.app_expense_allocation_buckets;
create policy app_expense_allocation_buckets_manage
on public.app_expense_allocation_buckets
for all to authenticated
using (
  public.app_user_has_role('it_admin')
  or (
    (public.app_user_has_role('business_ops_manager')
      or public.app_user_has_role('procurement')
      or public.app_user_has_role('finance'))
    and exists (
      select 1
      from public.app_expense_cycles c
      join public.app_user_country_access a
        on lower(a.country) = lower(c.country)
      where c.cycle_id = app_expense_allocation_buckets.cycle_id
        and c.status = 'open'
        and a.user_id = auth.uid()
    )
  )
)
with check (
  public.app_user_has_role('it_admin')
  or (
    (public.app_user_has_role('business_ops_manager')
      or public.app_user_has_role('procurement')
      or public.app_user_has_role('finance'))
    and exists (
      select 1
      from public.app_expense_cycles c
      join public.app_user_country_access a
        on lower(a.country) = lower(c.country)
      where c.cycle_id = app_expense_allocation_buckets.cycle_id
        and c.status = 'open'
        and a.user_id = auth.uid()
    )
  )
);

drop policy if exists app_expense_allocation_months_read on public.app_expense_allocation_months;
create policy app_expense_allocation_months_read
on public.app_expense_allocation_months
for select to authenticated
using (
  exists (
    select 1
    from public.app_expense_allocation_buckets b
    where b.allocation_id = app_expense_allocation_months.allocation_id
  )
);

drop policy if exists app_expense_allocation_months_manage on public.app_expense_allocation_months;
create policy app_expense_allocation_months_manage
on public.app_expense_allocation_months
for all to authenticated
using (
  exists (
    select 1
    from public.app_expense_allocation_buckets b
    join public.app_expense_cycles c on c.cycle_id = b.cycle_id
    where b.allocation_id = app_expense_allocation_months.allocation_id
      and (
        public.app_user_has_role('it_admin')
        or (
          (public.app_user_has_role('business_ops_manager')
            or public.app_user_has_role('procurement')
            or public.app_user_has_role('finance'))
          and exists (
            select 1 from public.app_user_country_access a
            where a.user_id = auth.uid()
              and lower(a.country) = lower(c.country)
          )
          and c.status = 'open'
        )
      )
  )
)
with check (
  exists (
    select 1
    from public.app_expense_allocation_buckets b
    join public.app_expense_cycles c on c.cycle_id = b.cycle_id
    where b.allocation_id = app_expense_allocation_months.allocation_id
      and (
        public.app_user_has_role('it_admin')
        or (
          (public.app_user_has_role('business_ops_manager')
            or public.app_user_has_role('procurement')
            or public.app_user_has_role('finance'))
          and exists (
            select 1 from public.app_user_country_access a
            where a.user_id = auth.uid()
              and lower(a.country) = lower(c.country)
          )
          and c.status = 'open'
        )
      )
  )
);

-- Preserve each existing nest total as a general allocation while making the
-- new vehicle and generator fuel buckets available for managers to distribute.
insert into public.app_expense_allocation_buckets (
  cycle_id, nest_id, allocation_key, allocation_name, allocation_type
)
select a.cycle_id, a.nest_id, 'general', 'General / unassigned', 'general'
from public.app_expense_nest_allocations a
on conflict (cycle_id, nest_id, allocation_key) do nothing;

insert into public.app_expense_allocation_buckets (
  cycle_id, nest_id, allocation_key, allocation_name, allocation_type
)
select a.cycle_id, a.nest_id, seed.allocation_key, seed.allocation_name, seed.allocation_type
from public.app_expense_nest_allocations a
cross join (values
  ('fuel_generator', 'Fuel · Genset', 'fuel_generator'),
  ('fuel_vehicle', 'Fuel · Vehicle', 'fuel_vehicle')
) as seed(allocation_key, allocation_name, allocation_type)
on conflict (cycle_id, nest_id, allocation_key) do nothing;

with buckets as (
  select b.allocation_id, b.cycle_id, b.nest_id, b.allocation_type,
         c.fiscal_year, c.quarter,
         coalesce(a.allocation_amount, 0)::numeric(14,2) as old_total
  from public.app_expense_allocation_buckets b
  join public.app_expense_cycles c on c.cycle_id = b.cycle_id
  left join public.app_expense_nest_allocations a
    on a.cycle_id = b.cycle_id and a.nest_id = b.nest_id
), month_rows as (
  select b.*,
         make_date(b.fiscal_year, ((b.quarter - 1) * 3) + 1, 1) + make_interval(months => m.month_offset) as month_start,
         m.month_offset
  from buckets b
  cross join generate_series(0, 2) as m(month_offset)
)
insert into public.app_expense_allocation_months (allocation_id, month_start, allocated_amount)
select allocation_id,
       month_start::date,
       case
         when allocation_type <> 'general' then 0
         when month_offset < 2 then round(old_total / 3, 2)
         else old_total - (2 * round(old_total / 3, 2))
       end
from month_rows
on conflict (allocation_id, month_start) do nothing;

-- Keep historical and in-progress entries visible in the new monthly ledger.
update public.app_expense_entries e
set allocation_id = b.allocation_id,
    expense_date = coalesce(e.expense_date, e.created_at::date)
from public.app_expense_allocation_buckets b
where e.allocation_id is null
  and b.cycle_id = e.cycle_id
  and b.nest_id = e.nest_id
  and b.allocation_key = 'general';

create or replace function public.app_refresh_nest_quarter_allocation(
  p_cycle_id uuid,
  p_nest_id bigint
)
returns numeric
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_total numeric(14, 2);
  v_country text;
  v_status text;
begin
  select c.country, c.status into v_country, v_status
  from public.app_expense_cycles c
  where c.cycle_id = p_cycle_id;
  if not found then
    raise exception 'Quarter not found';
  end if;
  if v_status <> 'open' then
    raise exception 'Quarter must be open to update allocations';
  end if;
  if not exists (
    select 1 from public.company_nests n
    where n.nest_id = p_nest_id
      and n.is_production_nest
      and lower(n.country) = lower(v_country)
  ) then
    raise exception 'Nest does not belong to this quarter country';
  end if;
  if not (
    public.app_user_has_role('it_admin')
    or (
      (public.app_user_has_role('business_ops_manager')
        or public.app_user_has_role('procurement')
        or public.app_user_has_role('finance'))
      and exists (
        select 1 from public.app_user_country_access a
        where a.user_id = auth.uid() and lower(a.country) = lower(v_country)
      )
    )
  ) then
    raise exception 'Not authorized to update this quarter allocation';
  end if;

  select coalesce(sum(m.allocated_amount), 0)::numeric(14, 2)
  into v_total
  from public.app_expense_allocation_buckets b
  join public.app_expense_allocation_months m on m.allocation_id = b.allocation_id
  where b.cycle_id = p_cycle_id and b.nest_id = p_nest_id;

  update public.app_expense_nest_allocations
  set allocation_amount = v_total,
      updated_at = now()
  where cycle_id = p_cycle_id and nest_id = p_nest_id;

  return v_total;
end;
$function$;

revoke all on function public.app_refresh_nest_quarter_allocation(uuid, bigint) from public, anon;
grant execute on function public.app_refresh_nest_quarter_allocation(uuid, bigint) to authenticated, service_role;
