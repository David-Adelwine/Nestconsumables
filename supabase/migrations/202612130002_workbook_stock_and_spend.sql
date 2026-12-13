-- Run this file as a single SQL script so each function body stays intact.
begin;

alter table public.app_expense_workbook_imports
  add column if not exists historical_applied_at timestamptz,
  add column if not exists historical_applied_by uuid references auth.users(id) on delete set null;

alter table public.app_expense_plan_lines
  add column if not exists workbook_stock_candidate boolean,
  add column if not exists workbook_expense_date date;

alter table public.app_purchase_request_lines
  add column if not exists workbook_plan_line_id uuid references public.app_expense_plan_lines(plan_line_id) on delete set null;
create unique index if not exists app_purchase_lines_workbook_source_uidx
  on public.app_purchase_request_lines(workbook_plan_line_id)
  where workbook_plan_line_id is not null;

create table if not exists public.app_workbook_stock_receipts (
  plan_line_id uuid primary key references public.app_expense_plan_lines(plan_line_id),
  posted_at timestamptz not null default now()
);

create table if not exists public.app_workbook_live_receipts (
  line_id uuid not null references public.app_purchase_request_lines(line_id) on delete cascade,
  receipt_date date not null,
  quantity numeric not null,
  primary key (line_id, receipt_date)
);

alter table public.app_workbook_stock_receipts enable row level security;
alter table public.app_workbook_live_receipts enable row level security;
revoke all on public.app_workbook_stock_receipts, public.app_workbook_live_receipts from anon, authenticated;
grant all on public.app_workbook_stock_receipts, public.app_workbook_live_receipts to service_role;

create or replace function public.app_workbook_is_stock(p_explicit boolean, p_type text, p_description text)
returns boolean
language sql immutable
set search_path = pg_catalog
as $app_workbook_is_stock$
  select coalesce(p_explicit,
    lower(trim(coalesce(p_type, ''))) in ('purchase', 'purchase order', 'buy', 'procurement', 'stock item', 'goods')
    and coalesce(p_description, '') !~* '^[[:space:]]*(drivers?([[:space:]]*$|[[:space:]:–-]+(services?|allowances?|wages?|salar(y|ies)|fees?|per diem|stipends?|payments?|hire|pay|overtime|monthly|weekly))|cleaners?([[:space:]]*$|[[:space:]:–-]+(services?|allowances?|wages?|salar(y|ies)|fees?|stipends?|payments?|hire|pay|monthly|weekly))|cleaning[[:space:]]+(services?|staff)|happy[[:space:]-]+hours?\y)'
  );
$app_workbook_is_stock$;

create or replace function public.app_apply_historical_workbook(
  p_import_ids uuid[], p_user_id uuid, p_mappings jsonb default '{}'::jsonb
)
returns jsonb
language plpgsql
set search_path = pg_catalog, public
as $app_apply_historical_workbook$
declare
  v_import public.app_expense_workbook_imports%rowtype;
  v_cycle public.app_expense_cycles%rowtype;
  v_line record;
  v_added integer := 0;
  v_review integer := 0;
begin
  for v_import in
    select * from public.app_expense_workbook_imports
    where import_id = any(p_import_ids) order by cycle_id, import_id for update
  loop
    select * into strict v_cycle from public.app_expense_cycles
    where cycle_id = v_import.cycle_id for share;
    if v_cycle.status not in ('closed', 'approved') or v_import.purchase_request_id is not null or v_import.status <> 'imported' then
      raise exception 'Historical stock can only be applied to a closed or approved workbook that was never dispatched.';
    end if;

    -- Allow missing catalog matches to be resolved later, without editing posted receipts.
    update public.app_expense_plan_lines p set inventory_item_id = i.item_id, team = i.team
    from public.app_items i
    where p.source_import_id = v_import.import_id
      and i.item_id::text = p_mappings ->> p.plan_line_id::text
      and lower(i.country) in (lower(v_import.country),
        (select lower(country) from public.company_nests where nest_id = v_import.nest_id))
      and i.is_active
      and upper(coalesce(i.currency_code, v_import.currency_code)) = upper(v_import.currency_code)
      and public.app_workbook_is_stock(p.workbook_stock_candidate, p.line_type, p.description)
      and not exists (select 1 from public.app_workbook_stock_receipts r where r.plan_line_id = p.plan_line_id);

    for v_line in
      select p.plan_line_id, p.planned_quantity, p.unit_measure, p.source_row,
             i.item_id, i.unit,
             coalesce(p.workbook_expense_date, make_date(v_cycle.fiscal_year::integer, v_cycle.quarter::integer * 3, 1)
               + interval '1 month - 1 day')::date as receipt_date
      from public.app_expense_plan_lines p
      left join public.app_items i on i.item_id = p.inventory_item_id and i.is_active
        and lower(i.country) in (lower(v_import.country),
          (select lower(country) from public.company_nests where nest_id = v_import.nest_id))
        and upper(coalesce(i.currency_code, v_import.currency_code)) = upper(v_import.currency_code)
      where p.source_import_id = v_import.import_id
        and public.app_workbook_is_stock(p.workbook_stock_candidate, p.line_type, p.description)
        and not exists (select 1 from public.app_workbook_stock_receipts r where r.plan_line_id = p.plan_line_id)
      order by p.plan_line_id
    loop
      if v_line.item_id is null or v_line.planned_quantity is null or v_line.planned_quantity <= 0
         or trunc(v_line.planned_quantity) <> v_line.planned_quantity
         or lower(trim(coalesce(nullif(trim(v_line.unit_measure), ''), v_line.unit))) <> lower(trim(v_line.unit)) then
        v_review := v_review + 1;
        continue;
      end if;

      insert into public.app_workbook_stock_receipts(plan_line_id) values (v_line.plan_line_id);
      insert into public.app_stock_movements(
        nest_id, item_id, movement_type, quantity_delta, unit, reference, note, created_by, created_at
      ) values (
        v_import.nest_id, v_line.item_id, 'receipt', v_line.planned_quantity, v_line.unit,
        'Workbook ' || v_import.source_period || ' / ' || v_import.source_sheet || ':' || v_line.source_row,
        'Historical workbook receipt. Purchase and receipt assumed by the importing user.',
        p_user_id, v_line.receipt_date::timestamp at time zone 'UTC'
      );
      v_added := v_added + 1;
    end loop;

    update public.app_expense_workbook_imports
    set historical_applied_at = coalesce(historical_applied_at, now()),
        historical_applied_by = coalesce(historical_applied_by, p_user_id),
        updated_at = now()
    where import_id = v_import.import_id;
  end loop;

  return jsonb_build_object('posted', v_added, 'needsReview', v_review);
end;
$app_apply_historical_workbook$;

create or replace function public.app_dispatch_workbook(p_import_id uuid, p_nest_id bigint, p_user_id uuid, p_lines jsonb)
returns uuid
language plpgsql
set search_path = pg_catalog, public
as $app_dispatch_workbook$
declare
  v_import public.app_expense_workbook_imports%rowtype;
  v_status text;
  v_request uuid;
  v_count integer;
begin
  select * into strict v_import from public.app_expense_workbook_imports
  where import_id = p_import_id and nest_id = p_nest_id for update;
  if v_import.purchase_request_id is not null then
    return v_import.purchase_request_id;
  end if;
  select status into strict v_status from public.app_expense_cycles where cycle_id = v_import.cycle_id for share;
  if v_status <> 'open' or v_import.status <> 'imported' or v_import.historical_applied_at is not null then
    raise exception 'Only open quarter workbooks can be dispatched.';
  end if;

  insert into public.app_purchase_requests(nest_id, currency_code, status, created_by)
    values (v_import.nest_id, v_import.currency_code, 'ordered', p_user_id)
    returning request_id into v_request;

  insert into public.app_purchase_request_lines(
    request_id, item_id, requested_quantity, ordered_quantity, received_quantity, unit, unit_cost_snapshot, workbook_plan_line_id
  )
  select v_request, l.item_id, l.ordered_quantity, l.ordered_quantity, 0, i.unit, l.unit_cost_snapshot, p.plan_line_id
  from jsonb_to_recordset(p_lines) as l(plan_line_id uuid, item_id uuid, ordered_quantity numeric, unit_cost_snapshot numeric)
  join public.app_expense_plan_lines p on p.plan_line_id = l.plan_line_id and p.source_import_id = p_import_id
  join public.app_items i on i.item_id = l.item_id and i.is_active
  where p.planned_quantity > 0 and public.app_workbook_is_stock(p.workbook_stock_candidate, p.line_type, p.description)
    and lower(i.country) = (select lower(country) from public.company_nests where nest_id = p_nest_id)
    and upper(coalesce(i.currency_code, v_import.currency_code)) = upper(v_import.currency_code)
    and l.ordered_quantity > 0 and trunc(l.ordered_quantity) = l.ordered_quantity and l.unit_cost_snapshot >= 0;
  get diagnostics v_count = row_count;
  if v_count = 0 or v_count <> jsonb_array_length(p_lines) then
    raise exception 'A workbook line changed during dispatch. Refresh and check the active items and quantities.';
  end if;

  update public.app_expense_workbook_imports
  set status = 'sent_to_nest', purchase_request_id = v_request, updated_at = now()
  where import_id = p_import_id;
  return v_request;
end;
$app_dispatch_workbook$;

create or replace function public.app_track_workbook_receipt()
returns trigger
language plpgsql security definer
set search_path = pg_catalog, public
as $app_track_workbook_receipt$
begin
  if new.workbook_plan_line_id is not null and new.received_quantity is distinct from old.received_quantity then
    insert into public.app_workbook_live_receipts(line_id, receipt_date, quantity)
    values (new.line_id, (now() at time zone 'UTC')::date, coalesce(new.received_quantity, 0) - coalesce(old.received_quantity, 0))
    on conflict (line_id, receipt_date) do update
    set quantity = app_workbook_live_receipts.quantity + excluded.quantity;
  end if;
  return new;
end;
$app_track_workbook_receipt$;

create or replace trigger app_track_workbook_receipt
after update of received_quantity on public.app_purchase_request_lines
for each row execute function public.app_track_workbook_receipt();

create or replace function public.app_workbook_finance(p_cycle_id uuid, p_nest_ids bigint[])
returns jsonb
language sql stable
set search_path = pg_catalog, public
as $app_workbook_finance$
  with imports as (
    select w.*, make_date(c.fiscal_year::integer, (c.quarter::integer - 1) * 3 + 1, 1) as quarter_start
    from public.app_expense_workbook_imports w
    join public.app_expense_cycles c using (cycle_id)
    where w.cycle_id = p_cycle_id and w.nest_id = any(p_nest_ids)
      and (w.historical_applied_at is not null or w.purchase_request_id is not null)
  ), plans as (
    select w.*, p.plan_line_id, p.inventory_item_id, p.workbook_expense_date, p.planned_amount,
      public.app_workbook_is_stock(p.workbook_stock_candidate, p.line_type, p.description) as is_stock,
      coalesce(p.category, p.expense_type, 'Unclassified') as category, b.allocation_id
    from imports w join public.app_expense_plan_lines p on p.source_import_id = w.import_id
    left join lateral (
      select allocation_id from public.app_expense_allocation_buckets b
      where b.source_import_id = w.import_id
        and split_part(b.allocation_name, ' · ', 1) = coalesce(nullif(p.gl_code, ''), 'Unmapped GL')
        and substring(b.allocation_name from ' · (.*)$') = coalesce(nullif(p.category, ''), 'Unclassified')
      limit 1
    ) b on true
  ), live as (
    select w.nest_id, w.quarter_start, r.created_at::date as dispatch_date, l.line_id,
      l.unit_cost_snapshot as unit_cost, l.ordered_quantity, coalesce(l.received_quantity, 0) as received_quantity,
      p.allocation_id, coalesce(p.category, 'Workbook stock purchases') as category
    from imports w
    join public.app_purchase_requests r on r.request_id = w.purchase_request_id and r.nest_id = w.nest_id
    join public.app_purchase_request_lines l on l.request_id = r.request_id
    left join lateral (
      select p.allocation_id, p.category from plans p
      where p.import_id = w.import_id
        and (p.plan_line_id = l.workbook_plan_line_id or (
          l.workbook_plan_line_id is null and p.is_stock and p.inventory_item_id = l.item_id
          and (select count(*) from plans other
               where other.import_id = w.import_id and other.is_stock and other.inventory_item_id = l.item_id) = 1
        ))
    ) p on true
    where r.status::text not in ('cancelled', 'canceled', 'rejected')
  ), dated as (
    select l.*, s.receipt_date, s.quantity as dated_quantity,
      sum(s.quantity) over (partition by l.line_id) as dated_total,
      row_number() over (partition by l.line_id order by s.receipt_date nulls last) as row_num
    from live l left join public.app_workbook_live_receipts s using (line_id)
  ), facts as (
    select nest_id, allocation_id, category, case when is_stock then 'stock' else 'non_stock' end as kind,
      workbook_expense_date as expense_date, planned_amount as amount, 'historical' as basis
    from plans where historical_applied_at is not null and planned_amount is not null
    union all
    select nest_id, allocation_id, category, 'stock',
      case when receipt_date >= quarter_start and receipt_date < quarter_start + interval '3 months' then receipt_date end,
      round(dated_quantity * unit_cost, 2), 'received'
    from dated where dated_quantity <> 0
    union all
    select nest_id, allocation_id, category, 'stock', null,
      round((received_quantity - coalesce(dated_total, 0)) * unit_cost, 2), 'received'
    from dated where row_num = 1 and received_quantity <> coalesce(dated_total, 0)
    union all
    select nest_id, allocation_id, category, 'stock',
      case when dispatch_date >= quarter_start and dispatch_date < quarter_start + interval '3 months' then dispatch_date end,
      round((ordered_quantity - received_quantity) * unit_cost, 2), 'committed'
    from live where ordered_quantity > received_quantity
  ), totals as (
    select nest_id, allocation_id, category, kind, expense_date, basis, sum(amount) as amount
    from facts group by nest_id, allocation_id, category, kind, expense_date, basis
  )
  select jsonb_build_object(
    'historicalNestIds', coalesce((select jsonb_agg(nest_id) from imports where historical_applied_at is not null), '[]'::jsonb),
    'entries', coalesce((select jsonb_agg(t) from totals t), '[]'::jsonb)
  );
$app_workbook_finance$;

revoke all on function public.app_apply_historical_workbook(uuid[], uuid, jsonb) from public, anon, authenticated;
revoke all on function public.app_dispatch_workbook(uuid, bigint, uuid, jsonb) from public, anon, authenticated;
revoke all on function public.app_workbook_finance(uuid, bigint[]) from public, anon, authenticated;
revoke all on function public.app_track_workbook_receipt() from public, anon, authenticated;
grant execute on function public.app_apply_historical_workbook(uuid[], uuid, jsonb) to service_role;
grant execute on function public.app_dispatch_workbook(uuid, bigint, uuid, jsonb) to service_role;
grant execute on function public.app_workbook_finance(uuid, bigint[]) to service_role;

commit;
