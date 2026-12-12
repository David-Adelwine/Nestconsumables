create table if not exists public.app_expense_workbook_imports (
  import_id uuid primary key default gen_random_uuid(),
  cycle_id uuid not null references public.app_expense_cycles(cycle_id) on delete cascade,
  nest_id bigint not null references public.company_nests(nest_id) on delete cascade,
  country text not null,
  source_period text not null,
  source_sheet text not null,
  original_file_name text not null,
  file_sha256 text not null,
  currency_code text not null,
  status text not null default 'imported' check (status in ('imported', 'sent_to_nest')),
  line_count integer not null default 0 check (line_count >= 0),
  planned_total numeric(14, 2) not null default 0,
  reconciliation jsonb not null default '{}'::jsonb,
  purchase_request_id uuid references public.app_purchase_requests(request_id) on delete set null,
  uploaded_by uuid references auth.users(id) on delete set null,
  imported_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (cycle_id, nest_id),
  unique (cycle_id, nest_id, file_sha256)
);

alter table public.app_expense_plan_lines
  add column if not exists source_import_id uuid references public.app_expense_workbook_imports(import_id) on delete cascade,
  add column if not exists inventory_item_id uuid references public.app_items(item_id) on delete set null;

alter table public.app_expense_allocation_buckets
  add column if not exists source_import_id uuid references public.app_expense_workbook_imports(import_id) on delete cascade;

create unique index if not exists app_expense_plan_lines_workbook_source_uidx
  on public.app_expense_plan_lines(cycle_id, source_line_key)
  where source_line_key like 'workbook:%';

create index if not exists app_expense_workbook_imports_cycle_nest_idx
  on public.app_expense_workbook_imports(cycle_id, nest_id, imported_at desc);

alter table public.app_expense_workbook_imports enable row level security;
revoke all on public.app_expense_workbook_imports from anon, authenticated;
grant all on public.app_expense_workbook_imports to service_role;
