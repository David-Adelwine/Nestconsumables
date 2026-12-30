import { hasRole, type getUserContext } from "@/lib/auth/get-user-context";
import { createAdminClient } from "@/lib/supabase/admin";
import { briefApprovalLimit, type LeadBriefApproval } from "./brief";

type AppUser = NonNullable<Awaited<ReturnType<typeof getUserContext>>>;

export const reviewableFuelCycleStatuses = ["open", "in_review"];

export function canReviewFuelAtNest(user: AppUser, nestId: string | null) {
  return hasRole(user, "nest_lead") && user.nestAccess.some(
    (access) => access.nestId === nestId && access.team === "*",
  );
}

export async function readPendingFuelWork(
  user: AppUser,
  nestId: string,
  includeDetails: boolean,
): Promise<{ count: number | null; entries: LeadBriefApproval[] }> {
  if (!canReviewFuelAtNest(user, nestId)) return { count: 0, entries: [] };

  const admin = createAdminClient();
  const { data: cycles, error: cycleError } = await admin
    .from("app_expense_cycles")
    .select("cycle_id, currency_code")
    .in("status", reviewableFuelCycleStatuses);
  if (cycleError) throw new Error(cycleError.message);
  if (!cycles.length) return { count: 0, entries: [] };

  const pending = admin
    .from("app_expense_entries")
    .select("expense_id, cycle_id, description, item_name_snapshot, amount, created_at", { count: "exact", head: !includeDetails })
    .eq("nest_id", nestId)
    .eq("status", "in_review")
    .eq("fuel_lead_review", true)
    .in("cycle_id", cycles.map((cycle) => cycle.cycle_id))
    .or(`created_by.is.null,created_by.neq.${user.userId}`);
  const { data, count, error } = await (includeDetails
    ? pending.order("created_at", { nullsFirst: false }).order("expense_id").limit(briefApprovalLimit)
    : pending);

  if (error) throw new Error(error.message);

  const currencies = new Map(cycles.map((cycle) => [cycle.cycle_id, cycle.currency_code]));
  const entries: LeadBriefApproval[] = (data ?? []).map((row) => {
    const currency = currencies.get(row.cycle_id);
    const amount = row.amount == null ? NaN : Number(row.amount);
    const formattedAmount = Number.isFinite(amount)
      ? [typeof currency === "string" ? currency : "", amount.toLocaleString("en", {
          minimumFractionDigits: 2, maximumFractionDigits: 2,
        })].filter(Boolean).join(" ")
      : null;

    return {
      id: row.expense_id,
      type: "fuel",
      title: row.description?.trim() || row.item_name_snapshot?.trim() || "Fuel expense",
      detail: ["Fuel expense", formattedAmount].filter(Boolean).join(" · "),
      submittedAt: row.created_at,
    };
  });

  return { count, entries };
}
