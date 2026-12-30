export const leadDashboardViews = {
  overview: { label: "Overview", description: "See the stock and review work assigned to this nest." },
  fuel: { label: "Fuel approvals", description: "Review receipts and pump readings before fuel expenses are posted." },
  inventory: { label: "Inventory", description: "Explore team catalogs and recorded stock for this nest." },
  access: { label: "Access requests", description: "Review Quartermaster access requests for the selected nest." },
} as const;

export type LeadDashboardView = keyof typeof leadDashboardViews;

export function getLeadDashboardView(view?: string | null): LeadDashboardView {
  return view === "overview" || view === "inventory" || view === "access" ? view : "fuel";
}
