begin;

alter table public.app_expense_entries
  add column if not exists fuel_lead_review boolean not null default false;

-- Route open fuel submissions already in the ledger to the nest lead as well.
update public.app_expense_entries e
set fuel_lead_review = true,
    status = 'in_review',
    category = 'Fuel',
    actual_amount = null
where not e.fuel_lead_review
  and e.status in ('planned', 'in_review')
  and exists (
    select 1 from public.app_expense_cycles c
    where c.cycle_id = e.cycle_id and c.status in ('open', 'in_review')
  )
  and (
    e.fuel_asset_id is not null or lower(btrim(e.category)) = 'fuel'
    or exists (
      select 1 from public.app_expense_allocation_buckets b
      where b.allocation_id = e.allocation_id
        and b.allocation_type in ('fuel_generator', 'fuel_vehicle')
    )
  );

create index if not exists app_fuel_expense_review_queue
  on public.app_expense_entries (nest_id, created_at, expense_id)
  where fuel_lead_review and status = 'in_review';

create or replace function public.app_queue_fuel_expense()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  fuel_bucket boolean;
begin
  select exists (
    select 1 from public.app_expense_allocation_buckets b
    where b.allocation_id = new.allocation_id
      and b.cycle_id = new.cycle_id and b.nest_id = new.nest_id
      and b.allocation_type in ('fuel_generator', 'fuel_vehicle')
  ) into fuel_bucket;

  if fuel_bucket or new.fuel_asset_id is not null or lower(btrim(new.category)) = 'fuel' then
    if not fuel_bucket or new.fuel_asset_id is null
      or nullif(new.receipt_photo_path, '') is null
      or nullif(new.pump_reading_photo_path, '') is null
      or strpos(new.receipt_photo_path, new.cycle_id::text || '/' || new.nest_id || '/') <> 1
      or strpos(new.pump_reading_photo_path, new.cycle_id::text || '/' || new.nest_id || '/') <> 1 then
      raise exception 'Choose a fuel allocation and asset, and attach both fuel photos.';
    end if;
    if auth.uid() is not null and new.created_by is distinct from auth.uid() then
      raise exception 'Fuel submissions must identify the signed-in submitter.' using errcode = '42501';
    end if;

    perform 1 from public.app_expense_cycles c
    where c.cycle_id = new.cycle_id and c.status = 'open'
    for share;
    if not found then
      raise exception 'This quarter must be open for fuel submissions.';
    end if;

    new.fuel_lead_review := true;
    new.category := 'Fuel';
    new.status := 'in_review';
    new.actual_amount := null;
    new.reviewed_by := null;
    new.reviewed_at := null;
    new.review_note := null;
  else
    new.fuel_lead_review := false;
  end if;

  return new;
end;
$$;

drop trigger if exists app_queue_fuel_expense on public.app_expense_entries;
create trigger app_queue_fuel_expense
before insert on public.app_expense_entries
for each row execute function public.app_queue_fuel_expense();

create or replace function public.app_protect_fuel_expense_review()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if tg_op = 'DELETE' then
    if old.fuel_lead_review and current_user <> 'postgres' then
      raise exception 'Fuel submissions are retained in the review history.' using errcode = '42501';
    end if;
    return old;
  end if;

  if current_user <> 'postgres' and (
    old.fuel_lead_review or new.fuel_lead_review
    or (new.fuel_asset_id is not null and new.fuel_asset_id is distinct from old.fuel_asset_id)
    or (lower(btrim(new.category)) = 'fuel' and new.category is distinct from old.category)
    or (new.allocation_id is distinct from old.allocation_id and exists (
      select 1 from public.app_expense_allocation_buckets b
      where b.allocation_id = new.allocation_id
        and b.allocation_type in ('fuel_generator', 'fuel_vehicle')
    ))
  ) then
    raise exception 'Fuel submissions must be reviewed from the Nest Lead queue.' using errcode = '42501';
  end if;
  return new;
end;
$$;

drop trigger if exists app_protect_fuel_expense_review on public.app_expense_entries;
create trigger app_protect_fuel_expense_review
before update or delete on public.app_expense_entries
for each row execute function public.app_protect_fuel_expense_review();

create or replace function public.app_review_fuel_expense(
  p_cycle_id uuid,
  p_expense_id uuid,
  p_decision text,
  p_note text default null
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  reviewer_id uuid := auth.uid();
  expense public.app_expense_entries%rowtype;
  note text := nullif(btrim(p_note), '');
  expense_month date;
  allocated numeric;
  spent numeric;
begin
  if p_decision is null or p_decision not in ('approved', 'rejected') then
    raise exception 'Choose Approve or Return.' using errcode = '22023';
  end if;

  -- Check the precise assignment before taking any locks.
  if not exists (
    select 1 from public.app_expense_entries e
    join public.app_user_nest_access a on a.nest_id = e.nest_id
    join public.app_user_roles r on r.user_id = a.user_id
    join public.app_user_profiles p on p.user_id = a.user_id
    where e.expense_id = p_expense_id and e.cycle_id = p_cycle_id
      and e.fuel_lead_review
      and a.user_id = reviewer_id and a.team = '*'
      and r.role = 'nest_lead' and p.is_active
      and e.created_by is distinct from reviewer_id
  ) then
    raise exception 'Only an assigned nest lead can review fuel submitted by another user.' using errcode = '42501';
  end if;

  perform 1 from public.app_expense_cycles c
  where c.cycle_id = p_cycle_id and c.status in ('open', 'in_review')
  for share;
  if not found then
    raise exception 'This quarter is closed to review.' using errcode = 'PT409';
  end if;

  select e.* into strict expense from public.app_expense_entries e
  where e.expense_id = p_expense_id and e.cycle_id = p_cycle_id
  for update;

  if expense.status <> 'in_review' then
    raise exception 'This fuel submission has already been reviewed.' using errcode = 'PT409';
  end if;
  if p_decision = 'rejected' and note is null then
    raise exception 'Add a note explaining why the fuel submission is being returned.' using errcode = '22023';
  end if;

  if p_decision = 'approved' then
    expense_month := date_trunc('month', expense.expense_date)::date;

    -- Serialize approvals against the same monthly allocation.
    select m.allocated_amount into allocated from public.app_expense_allocation_months m
    where m.allocation_id = expense.allocation_id and m.month_start = expense_month
    for no key update;

    select coalesce(sum(coalesce(e.actual_amount, e.amount)), 0) into spent
    from public.app_expense_entries e
    where e.cycle_id = p_cycle_id and e.nest_id = expense.nest_id
      and e.allocation_id = expense.allocation_id
      and e.expense_date >= expense_month
      and e.expense_date < expense_month + interval '1 month'
      and e.status not in ('rejected', 'cancelled')
      and (not e.fuel_lead_review or e.status in ('approved', 'actual'));

    if expense.amount > coalesce(allocated, 0) - spent and note is null then
      raise exception 'This expense exceeds the remaining monthly allocation. Add a review note to explain the overrun.' using errcode = 'PT409';
    end if;
  end if;

  if p_decision = 'approved' then
    expense.status := 'approved';
  else
    expense.status := 'rejected';
  end if;
  update public.app_expense_entries
  set status = expense.status,
      actual_amount = case when p_decision = 'approved' then expense.amount else null end,
      reviewed_by = reviewer_id,
      reviewed_at = now(),
      review_note = note
  where expense_id = p_expense_id;
end;
$$;

alter function public.app_review_fuel_expense(uuid, uuid, text, text) owner to postgres;
revoke all on function public.app_review_fuel_expense(uuid, uuid, text, text) from public, anon;
grant execute on function public.app_review_fuel_expense(uuid, uuid, text, text) to authenticated;

create or replace function public.app_check_fuel_queue_before_quarter_close()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if exists (
    select 1 from public.app_expense_entries e
    where e.cycle_id = old.cycle_id and e.fuel_lead_review and e.status = 'in_review'
  ) then
    raise exception 'Resolve pending fuel submissions before closing this quarter.' using errcode = 'PT409';
  end if;
  return new;
end;
$$;

drop trigger if exists app_check_fuel_queue_before_quarter_close on public.app_expense_cycles;
create trigger app_check_fuel_queue_before_quarter_close
before update of status on public.app_expense_cycles
for each row when (new.status = 'closed' and old.status is distinct from new.status)
execute function public.app_check_fuel_queue_before_quarter_close();

commit;
