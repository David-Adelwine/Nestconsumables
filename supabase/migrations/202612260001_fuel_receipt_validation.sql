begin;

alter table public.app_expense_entries
  add column if not exists receipt_number text,
  add column if not exists receipt_number_key text generated always as (
    regexp_replace(lower(receipt_number), '[[:space:]]+', '', 'g')
  ) stored,
  add column if not exists receipt_file_sha256 text;

-- Receipt series can overlap between vendors. A file can match across vendors.
create unique index if not exists app_fuel_receipt_vendor_number_uidx
  on public.app_expense_entries (vendor_id, receipt_number_key)
  where receipt_number_key is not null and status in ('planned', 'in_review', 'approved', 'actual');

create unique index if not exists app_fuel_receipt_file_uidx
  on public.app_expense_entries (receipt_file_sha256)
  where receipt_file_sha256 is not null and status in ('planned', 'in_review', 'approved', 'actual');

create or replace function public.app_validate_fuel_receipt()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if new.fuel_lead_review then
    if new.vendor_id is null or new.receipt_number is null
      or char_length(new.receipt_number) > 80
      or new.receipt_number !~ '[^[:space:]]' then
      raise exception 'Enter the receipt number shown on the fuel receipt.' using errcode = '22023';
    end if;
    if new.receipt_file_sha256 is null or new.receipt_file_sha256 !~ '^[0-9a-f]{64}$' then
      raise exception 'Attach a valid fuel receipt photo.' using errcode = '22023';
    end if;
  elsif new.receipt_number is not null or new.receipt_file_sha256 is not null then
    raise exception 'Receipt validation applies to fuel expenses.' using errcode = '22023';
  end if;
  return new;
end;
$$;

-- PostgreSQL runs same-kind triggers in name order. The approval trigger
-- app_queue_fuel_expense classifies the entry before receipt validation.
drop trigger if exists app_validate_fuel_receipt on public.app_expense_entries;
create trigger app_validate_fuel_receipt
before insert or update of receipt_number, receipt_file_sha256 on public.app_expense_entries
for each row execute function public.app_validate_fuel_receipt();

commit;
