begin;

alter table public.app_expense_entries
  add column if not exists receipt_photo_path text,
  add column if not exists pump_reading_photo_path text;

insert into storage.buckets (
  id,
  name,
  public,
  file_size_limit,
  allowed_mime_types
)
values (
  'expense-evidence',
  'expense-evidence',
  false,
  2097152,
  array['image/jpeg', 'image/png', 'image/webp']
)
on conflict (id) do update
set
  public = excluded.public,
  file_size_limit = excluded.file_size_limit,
  allowed_mime_types = excluded.allowed_mime_types;

comment on column public.app_expense_entries.receipt_photo_path is
  'Private Supabase Storage object path for the expense receipt photo.';

comment on column public.app_expense_entries.pump_reading_photo_path is
  'Private Supabase Storage object path for the genset fuel pump reading photo.';

commit;
