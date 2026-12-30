import type { ReactNode } from "react";
import { AppHeader } from "./AppHeader";
import { AppSidebar } from "./AppSidebar";
import styles from "./AppShell.module.css";

type AppShellProps = {
  children: ReactNode;
  accessibleHrefs: string[];
};

export function AppShell({ children, accessibleHrefs }: AppShellProps) {
  return (
    <div className={`flex min-h-screen bg-gray-50 ${styles.shell}`}>
      <AppSidebar accessibleHrefs={accessibleHrefs} />
      <div className="flex min-w-0 flex-1 flex-col">
        <AppHeader />
        <main className={`flex-1 px-6 py-8 md:px-8 ${styles.content}`}>{children}</main>
      </div>
    </div>
  );
}
