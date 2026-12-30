import { hasRole, type getUserContext } from "@/lib/auth/get-user-context";
import { createAdminClient } from "@/lib/supabase/admin";

type AppUser = NonNullable<Awaited<ReturnType<typeof getUserContext>>>;

export const reviewableFuelCycleStatuses = ["open", "in_review"];

export function canReviewFuelAtNest(user: AppUser, nestId: string | null) {
  return hasRole(user, "nest_lead") && user.nestAccess.some(
    (access) => access.nestId === nestId && access.team === "*",
  );
}

export async function countPendingFuelApprovals(user: AppUser, nestId: string) {
  if (!canReviewFuelAtNest(user, nestId)) return 0;

  const admin = createAdminClient();
  const { data: cycles, error: cycleError } = await admin
    .from("app_expense_cycles")
    .select("cycle_id")
    .in("status", reviewableFuelCycleStatuses);
  if (cycleError) throw new Error(cycleError.message);
  if (!cycles.length) return 0;

  const { count, error } = await admin
    .from("app_expense_entries")
    .select("expense_id", { count: "exact", head: true })
    .eq("nest_id", nestId)
    .eq("status", "in_review")
    .eq("fuel_lead_review", true)
    .in("cycle_id", cycles.map((cycle) => cycle.cycle_id))
    .or(`created_by.is.null,created_by.neq.${user.userId}`);
  if (error) throw new Error(error.message);
  return count;
}
