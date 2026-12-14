import type { AppUserContext } from "@/lib/auth/get-user-context";
import { hasRole } from "@/lib/auth/get-user-context";

export const dashboardNavigation = [
  {
    href: "/finance/dashboard",
    access: [
      { role: "finance", scope: "country" },
      { role: "business_ops_manager", scope: "country" },
    ],
  },
  {
    href: "/procurement",
    access: [
      { role: "procurement", scope: "country" },
      { role: "business_ops_manager", scope: "country" },
    ],
  },
  {
    href: "/lead/dashboard",
    access: [
      { role: "nest_lead", scope: "nest" },
      { role: "business_ops_manager", scope: "country" },
    ],
  },
  {
    href: "/quartermaster/dashboard",
    access: [{ role: "quartermaster", scope: "nest" }],
  },
  {
    href: "/procurement/automatic-requisitions",
    access: [
      { role: "procurement", scope: "country" },
      { role: "business_ops_manager", scope: "country" },
    ],
  },
  {
    href: "/quartermaster/requisitions",
    access: [{ role: "quartermaster", scope: "nest" }],
  },
  {
    href: "/expenses/dashboard",
    access: [
      { role: "finance", scope: "country" },
      { role: "procurement", scope: "country" },
      { role: "business_ops_manager", scope: "country" },
      { role: "nest_lead", scope: "nest" },
      { role: "quartermaster", scope: "nest" },
    ],
  },
] as const;

export function getAccessibleDashboardHrefs(user: AppUserContext): string[] {
  if (hasRole(user, "it_admin")) {
    return ["/dashboard", ...dashboardNavigation.map((item) => item.href)];
  }

  const hasCountryScope = user.countryAccess.some((country) => country.trim());
  const hasNestScope = user.nestAccess.length > 0;

  return dashboardNavigation
    .filter((item) => {
      return item.access.some(({ role, scope }) => {
        const roleAssigned = hasRole(user, role);
        if (!roleAssigned) return false;
        return scope === "country" ? hasCountryScope : hasNestScope;
      });
    })
    .map((item) => item.href);
}

export function getDefaultDashboardHref(user: AppUserContext): string | null {
  if (hasRole(user, "it_admin")) return "/dashboard";

  const accessible = getAccessibleDashboardHrefs(user);
  return accessible[0] ?? null;
}
