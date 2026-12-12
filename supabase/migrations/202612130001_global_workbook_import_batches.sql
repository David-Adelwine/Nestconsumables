-- One uploaded consolidated workbook can produce several nest-level imports.
create table if not exists public.app_expense_workbook_batches (
  batch_id uuid primary key default gen_random_uuid(),
  source_period text not null,
  original_file_name text not null,
  file_sha256 text not null unique,
  status text not null default 'imported' check (status in ('imported')),
  nest_count integer not null default 0 check (nest_count >= 0),
  line_count integer not null default 0 check (line_count >= 0),
  planned_totals_by_currency jsonb not null default '{}'::jsonb,
  reconciliation jsonb not null default '{}'::jsonb,
  uploaded_by uuid references auth.users(id) on delete set null,
  imported_at timestamptz not null default now()
);

alter table public.app_expense_workbook_imports
  add column if not exists batch_id uuid references public.app_expense_workbook_batches(batch_id) on delete cascade;

create index if not exists app_expense_workbook_imports_batch_nest_idx
  on public.app_expense_workbook_imports(batch_id, nest_id);

create index if not exists app_expense_plan_lines_source_import_idx
  on public.app_expense_plan_lines(source_import_id)
  where source_import_id is not null;

alter table public.app_expense_workbook_batches enable row level security;
revoke all on public.app_expense_workbook_batches from anon, authenticated;
grant all on public.app_expense_workbook_batches to service_role;
