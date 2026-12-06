create table if not exists public.app_recurring_requisition_templates (
  template_id uuid primary key default gen_random_uuid(),
  nest_id bigint not null references public.company_nests(nest_id) on delete cascade,
  frequency text not null check (frequency in ('monthly', 'quarterly')),
  is_active boolean not null default true,
  created_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (nest_id, frequency)
);

create table if not exists public.app_recurring_requisition_template_lines (
  template_line_id uuid primary key default gen_random_uuid(),
  template_id uuid not null references public.app_recurring_requisition_templates(template_id) on delete cascade,
  item_id uuid not null references public.app_items(item_id) on delete restrict,
  quantity integer not null check (quantity > 0),
  unit text not null,
  unit_cost_snapshot numeric(14, 2),
  created_at timestamptz not null default now(),
  unique (template_id, item_id)
);

create table if not exists public.app_automatic_requisitions (
  requisition_id uuid primary key default gen_random_uuid(),
  nest_id bigint not null references public.company_nests(nest_id) on delete cascade,
  frequency text not null check (frequency in ('monthly', 'quarterly')),
  period_key text not null,
  period_start date not null,
  currency_code text not null,
  status text not null default 'open'
    check (status in ('open', 'pending_approval', 'approved', 'rejected', 'ordered', 'partially_received', 'received')),
  purchase_request_id uuid references public.app_purchase_requests(request_id) on delete set null,
  requested_by uuid references auth.users(id) on delete set null,
  submitted_at timestamptz,
  decided_by uuid references auth.users(id) on delete set null,
  decided_at timestamptz,
  decision_note text,
  ordered_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (nest_id, frequency, period_key)
);

create table if not exists public.app_automatic_requisition_lines (
  requisition_line_id uuid primary key default gen_random_uuid(),
  requisition_id uuid not null references public.app_automatic_requisitions(requisition_id) on delete cascade,
  item_id uuid not null references public.app_items(item_id) on delete restrict,
  quantity integer not null check (quantity > 0),
  unit text not null,
  unit_cost_snapshot numeric(14, 2),
  source text not null check (source in ('recurring', 'one_off')),
  line_status text not null default 'included'
    check (line_status in ('included', 'pending_approval', 'approved', 'rejected')),
  requested_by uuid references auth.users(id) on delete set null,
  reviewed_by uuid references auth.users(id) on delete set null,
  reviewed_at timestamptz,
  review_note text,
  created_at timestamptz not null default now(),
  unique (requisition_id, item_id, source)
);

create table if not exists public.app_automatic_requisition_notifications (
  notification_id uuid primary key default gen_random_uuid(),
  requisition_id uuid not null references public.app_automatic_requisitions(requisition_id) on delete cascade,
  event_type text not null check (event_type in ('generated', 'submitted_for_approval', 'approved', 'rejected')),
  recipients text[] not null default '{}',
  status text not null default 'pending'
    check (status in ('pending', 'sending', 'sent', 'failed', 'no_recipients')),
  attempts integer not null default 0,
  next_attempt_at timestamptz not null default now(),
  last_error text,
  sent_at timestamptz,
  created_at timestamptz not null default now(),
  unique (requisition_id, event_type)
);

create index if not exists app_auto_req_nest_period_idx
  on public.app_automatic_requisitions(nest_id, period_start desc);
create index if not exists app_auto_req_status_idx
  on public.app_automatic_requisitions(status, period_start desc);
create index if not exists app_auto_req_notifications_pending_idx
  on public.app_automatic_requisition_notifications(status, next_attempt_at)
  where status in ('pending', 'failed');

alter table public.app_recurring_requisition_templates enable row level security;
alter table public.app_recurring_requisition_template_lines enable row level security;
alter table public.app_automatic_requisitions enable row level security;
alter table public.app_automatic_requisition_lines enable row level security;
alter table public.app_automatic_requisition_notifications enable row level security;

revoke all on public.app_recurring_requisition_templates from anon, authenticated;
revoke all on public.app_recurring_requisition_template_lines from anon, authenticated;
revoke all on public.app_automatic_requisitions from anon, authenticated;
revoke all on public.app_automatic_requisition_lines from anon, authenticated;
revoke all on public.app_automatic_requisition_notifications from anon, authenticated;
grant all on public.app_recurring_requisition_templates to service_role;
grant all on public.app_recurring_requisition_template_lines to service_role;
grant all on public.app_automatic_requisitions to service_role;
grant all on public.app_automatic_requisition_lines to service_role;
grant all on public.app_automatic_requisition_notifications to service_role;

create or replace function public.app_generate_automatic_requisitions(p_period_date date default current_date)
returns table (requisition_id uuid, nest_id bigint, frequency text, period_key text)
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_template record;
  v_requisition_id uuid;
  v_period_key text;
  v_period_start date;
  v_currency text;
begin
  for v_template in
    select t.template_id, t.nest_id, t.frequency, n.country
    from public.app_recurring_requisition_templates t
    join public.company_nests n on n.nest_id = t.nest_id
    where t.is_active
      and n.is_production_nest = true
      and exists (
        select 1
        from public.app_recurring_requisition_template_lines tl
        join public.app_items i on i.item_id = tl.item_id
        where tl.template_id = t.template_id
          and i.is_active = true
          and i.country = n.country
      )
      and (
        t.frequency = 'monthly'
        or (t.frequency = 'quarterly' and extract(month from p_period_date)::integer in (1, 4, 7, 10))
      )
  loop
    if v_template.frequency = 'monthly' then
      v_period_key := to_char(p_period_date, 'YYYY-MM');
      v_period_start := date_trunc('month', p_period_date)::date;
    else
      v_period_key := to_char(p_period_date, 'YYYY') || '-Q' || extract(quarter from p_period_date)::integer::text;
      v_period_start := date_trunc('quarter', p_period_date)::date;
    end if;

    v_currency := case upper(coalesce(v_template.country, ''))
      when 'GH' then 'GHS'
      when 'RW' then 'RWF'
      when 'NG' then 'NGN'
      when 'CI' then 'XOF'
      when 'KE' then 'KES'
      when 'JP' then 'JPY'
      else null
    end;

    if v_currency is null then
      continue;
    end if;

    insert into public.app_automatic_requisitions (
      nest_id, frequency, period_key, period_start, currency_code, status
    ) values (
      v_template.nest_id, v_template.frequency, v_period_key, v_period_start, v_currency, 'open'
    )
    on conflict (nest_id, frequency, period_key) do nothing
    returning app_automatic_requisitions.requisition_id into v_requisition_id;

    if v_requisition_id is null then
      continue;
    end if;

    insert into public.app_automatic_requisition_lines (
      requisition_id, item_id, quantity, unit, unit_cost_snapshot, source, line_status
    )
    select
      v_requisition_id,
      tl.item_id,
      tl.quantity,
      tl.unit,
      tl.unit_cost_snapshot,
      'recurring',
      'included'
    from public.app_recurring_requisition_template_lines tl
    join public.app_items i on i.item_id = tl.item_id
    where tl.template_id = v_template.template_id
      and i.is_active = true
      and i.country = v_template.country;

    insert into public.app_automatic_requisition_notifications (
      requisition_id, event_type
    ) values (v_requisition_id, 'generated')
    on conflict (requisition_id, event_type) do nothing;

    requisition_id := v_requisition_id;
    nest_id := v_template.nest_id;
    frequency := v_template.frequency;
    period_key := v_period_key;
    return next;
    v_requisition_id := null;
  end loop;
end;
$function$;

create or replace function public.app_claim_automatic_requisition_notifications(p_limit integer default 25)
returns table (
  notification_id uuid,
  requisition_id uuid,
  event_type text,
  recipients text[],
  attempts integer
)
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
begin
  return query
  with candidates as (
    select n.notification_id
    from public.app_automatic_requisition_notifications n
    where n.status in ('pending', 'failed')
      and n.next_attempt_at <= now()
    order by n.created_at
    for update skip locked
    limit greatest(1, least(coalesce(p_limit, 25), 100))
  ), claimed as (
    update public.app_automatic_requisition_notifications n
    set status = 'sending', attempts = n.attempts + 1
    from candidates c
    where n.notification_id = c.notification_id
    returning n.notification_id, n.requisition_id, n.event_type, n.recipients, n.attempts
  )
  select * from claimed;
end;
$function$;

create or replace function public.app_convert_automatic_requisition_to_purchase(
  p_requisition_id uuid,
  p_user_id uuid
)
returns uuid
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_req public.app_automatic_requisitions%rowtype;
  v_purchase_request_id uuid;
begin
  select * into v_req
  from public.app_automatic_requisitions
  where app_automatic_requisitions.requisition_id = p_requisition_id
  for update;

  if not found then
    raise exception 'Automatic requisition not found.';
  end if;

  if v_req.purchase_request_id is not null then
    return v_req.purchase_request_id;
  end if;

  if v_req.status <> 'approved' then
    raise exception 'Only an approved requisition can be sent for purchasing.';
  end if;

  if not exists (
    select 1 from public.app_automatic_requisition_lines l
    where l.requisition_id = p_requisition_id and l.line_status = 'approved'
  ) then
    raise exception 'The approved requisition has no approved item lines.';
  end if;

  insert into public.app_purchase_requests (nest_id, currency_code, status, created_by)
  values (v_req.nest_id, v_req.currency_code, 'ordered', p_user_id)
  returning request_id into v_purchase_request_id;

  insert into public.app_purchase_request_lines (
    request_id, item_id, requested_quantity, ordered_quantity,
    received_quantity, unit, unit_cost_snapshot
  )
  select
    v_purchase_request_id,
    l.item_id,
    sum(l.quantity),
    sum(l.quantity),
    0,
    l.unit,
    max(l.unit_cost_snapshot)
  from public.app_automatic_requisition_lines l
  where l.requisition_id = p_requisition_id
    and l.line_status = 'approved'
  group by l.item_id, l.unit;

  update public.app_automatic_requisitions
  set status = 'ordered',
      purchase_request_id = v_purchase_request_id,
      ordered_at = now(),
      updated_at = now()
  where app_automatic_requisitions.requisition_id = p_requisition_id;

  return v_purchase_request_id;
end;
$function$;

create or replace function public.app_decide_automatic_requisition(
  p_requisition_id uuid,
  p_decision text,
  p_user_id uuid,
  p_note text default null
)
returns text
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_status text;
begin
  if p_decision not in ('approve', 'reject') then
    raise exception 'Choose approve or reject.';
  end if;
  if p_decision = 'reject' and nullif(trim(p_note), '') is null then
    raise exception 'Add a note explaining what needs to change.';
  end if;

  select status into v_status
  from public.app_automatic_requisitions
  where requisition_id = p_requisition_id
  for update;

  if not found then
    raise exception 'Automatic requisition not found.';
  end if;
  if v_status <> 'pending_approval' then
    raise exception 'This requisition is not waiting for approval.';
  end if;

  v_status := case when p_decision = 'approve' then 'approved' else 'rejected' end;

  update public.app_automatic_requisitions
  set status = v_status,
      decided_by = p_user_id,
      decided_at = now(),
      decision_note = nullif(trim(p_note), ''),
      updated_at = now()
  where requisition_id = p_requisition_id;

  update public.app_automatic_requisition_lines
  set line_status = case when p_decision = 'approve' then 'approved' else 'rejected' end,
      reviewed_by = p_user_id,
      reviewed_at = now(),
      review_note = nullif(trim(p_note), '')
  where requisition_id = p_requisition_id
    and line_status in ('included', 'pending_approval');

  return v_status;
end;
$function$;

revoke all on function public.app_generate_automatic_requisitions(date) from public, anon, authenticated;
revoke all on function public.app_claim_automatic_requisition_notifications(integer) from public, anon, authenticated;
revoke all on function public.app_convert_automatic_requisition_to_purchase(uuid, uuid) from public, anon, authenticated;
revoke all on function public.app_decide_automatic_requisition(uuid, text, uuid, text) from public, anon, authenticated;
grant execute on function public.app_generate_automatic_requisitions(date) to service_role;
grant execute on function public.app_claim_automatic_requisition_notifications(integer) to service_role;
grant execute on function public.app_convert_automatic_requisition_to_purchase(uuid, uuid) to service_role;
grant execute on function public.app_decide_automatic_requisition(uuid, text, uuid, text) to service_role;
