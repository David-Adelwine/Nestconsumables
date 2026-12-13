import { QuarterlyExpenseWorkspace } from "@/components/expenses/QuarterlyExpenseWorkspace";
import { getUserContext, hasRole } from "@/lib/auth/get-user-context";

export default async function FinanceDashboardPage() {
  const user = await getUserContext();

  if (
    !user?.isActive ||
    !user.hasApplicationAccess ||
    (!hasRole(user, "finance") && !hasRole(user, "it_admin"))
  ) {
    return (
      <p role="alert" className="rounded-xl border border-rose-200 bg-rose-50 p-4 text-sm text-rose-800">
        You do not have Finance dashboard access.
      </p>
    );
  }

  return <QuarterlyExpenseWorkspace mode="analysis" />;
}
