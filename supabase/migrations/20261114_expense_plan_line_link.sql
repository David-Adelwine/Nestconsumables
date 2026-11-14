-- Link an actual expense to its planned line so the allocation balance can
-- reserve the plan once, then replace that reservation with actual cost.
ALTER TABLE public.app_expense_entries
  ADD COLUMN IF NOT EXISTS plan_line_id uuid
  REFERENCES public.app_expense_plan_lines(plan_line_id)
  ON DELETE SET NULL;

CREATE INDEX IF NOT EXISTS app_expense_entries_plan_line_id_idx
  ON public.app_expense_entries(plan_line_id);
