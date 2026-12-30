"use client";

import { usePathname } from "next/navigation";
import type { AccountIdentity } from "@/lib/auth/account-identity";
import { AccountMenu } from "./AccountMenu";

const pageTitles: Record<string, string> = {
  "/dashboard": "Choose a dashboard",
  "/profile": "My profile",
  "/finance/dashboard": "Finance",
  "/expenses/dashboard": "Expense planning",
  "/lead/dashboard": "Nest Lead",
  "/procurement": "Procurement",
  "/procurement/automatic-requisitions": "Automatic requisitions",
  "/quartermaster/dashboard": "Quartermaster",
  "/quartermaster/requisitions": "Nest requisitions",
};

export function AppHeader({ account }: { account: AccountIdentity }) {
  const pathname = usePathname();

  const pageTitle =
    pageTitles[pathname] ??
    (pathname.startsWith("/procurement/") ? "Procurement" : "Workspace");

  return (
    <header className="flex min-h-16 items-center justify-between gap-2 border-b border-gray-200 bg-white px-2.5 sm:gap-4 sm:px-6 md:px-8">
      <div className="flex min-w-0 items-center gap-2 text-sm">
        <span className="hidden shrink-0 text-gray-500 sm:inline">Workspace</span>
        <span className="hidden text-gray-300 sm:inline" aria-hidden="true">
          /
        </span>
        <span className="truncate font-medium text-gray-800">{pageTitle}</span>
      </div>

      <AccountMenu key={pathname} account={account} />
    </header>
  );
}
