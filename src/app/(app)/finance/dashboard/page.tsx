import { QuarterlyExpenseWorkspace } from "@/components/expenses/QuarterlyExpenseWorkspace";
import { canAccessFinanceDashboard, getUserContext } from "@/lib/auth/get-user-context";

export default async function FinanceDashboardPage({
  searchParams,
}: {
  searchParams: Promise<{ cycleId?: string; nestId?: string }>;
}) {
  const user = await getUserContext();

  if (
    !user?.isActive ||
    !user.hasApplicationAccess ||
    !canAccessFinanceDashboard(user)
  ) {
    return (
      <p role="alert" className="rounded-xl border border-rose-200 bg-rose-50 p-4 text-sm text-rose-800">
        You do not have Finance dashboard access.
      </p>
    );
  }

  const { cycleId, nestId } = await searchParams;
  const initialCycleId = typeof cycleId === "string" && /^[0-9a-f-]{36}$/i.test(cycleId) ? cycleId : "";
  const initialNestId = typeof nestId === "string" && /^\d+$/.test(nestId) ? nestId : "";
  return <QuarterlyExpenseWorkspace mode="analysis" initialCycleId={initialCycleId} initialAnalysisNestId={initialNestId} />;
}
