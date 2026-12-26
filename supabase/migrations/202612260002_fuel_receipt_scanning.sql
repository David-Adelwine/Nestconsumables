begin;

alter table public.app_expense_entries
  add column if not exists receipt_total numeric(14, 2);

-- Existing entries remain reviewable. New fuel entries receive verified
-- scan data from the authenticated application server.
create or replace function public.app_validate_fuel_receipt()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if new.fuel_lead_review then
    if current_user not in ('service_role', 'postgres') then
      raise exception 'Submit fuel expenses through the receipt scanner.' using errcode = '42501';
    end if;

    if new.vendor_id is null or new.receipt_number is null
      or char_length(new.receipt_number) > 80
      or new.receipt_number !~ '[^[:space:]]' then
      raise exception 'The receipt scan must identify a receipt number.' using errcode = '22023';
    end if;
    if new.receipt_file_sha256 is null or new.receipt_file_sha256 !~ '^[0-9a-f]{64}$' then
      raise exception 'Attach a valid fuel receipt photo.' using errcode = '22023';
    end if;
    if new.receipt_total is null or new.receipt_total <= 0
      or new.receipt_total is distinct from round(new.amount::numeric, 2) then
      raise exception 'The scanned total must match the submitted fuel amount.' using errcode = '22023';
    end if;
  elsif new.receipt_number is not null or new.receipt_file_sha256 is not null or new.receipt_total is not null then
    raise exception 'Receipt validation applies to fuel expenses.' using errcode = '22023';
  end if;
  return new;
end;
$$;

drop trigger if exists app_validate_fuel_receipt on public.app_expense_entries;
create trigger app_validate_fuel_receipt
before insert or update of receipt_number, receipt_file_sha256, receipt_total on public.app_expense_entries
for each row execute function public.app_validate_fuel_receipt();

commit;
