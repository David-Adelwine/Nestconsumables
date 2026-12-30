import type { ReactNode } from "react";
import type { AccountIdentity } from "@/lib/auth/account-identity";
import { AppHeader } from "./AppHeader";
import { AppSidebar } from "./AppSidebar";
import { LeadPendingWorkProvider } from "./LeadPendingWork";
import styles from "./AppShell.module.css";

type AppShellProps = {
  children: ReactNode;
  accessibleHrefs: string[];
  account: AccountIdentity;
};

export function AppShell({ children, accessibleHrefs, account }: AppShellProps) {
  return (
    <LeadPendingWorkProvider>
      <div className={`flex min-h-screen bg-gray-50 ${styles.shell}`}>
        <AppSidebar accessibleHrefs={accessibleHrefs} />
        <div className="flex min-w-0 flex-1 flex-col">
          <AppHeader account={account} />
          <main className={`flex-1 px-6 py-8 md:px-8 ${styles.content}`}>{children}</main>
        </div>
      </div>
    </LeadPendingWorkProvider>
  );
}
