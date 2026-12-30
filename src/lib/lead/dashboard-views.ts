export const leadDashboardViews = {
  brief: { label: "Nest Brief", description: "Approvals and stock that need your attention." },
  fuel: { label: "Fuel approvals", description: "Review receipts and pump readings before fuel expenses are posted." },
  inventory: { label: "Inventory", description: "Explore team catalogs and recorded stock for this nest." },
  access: { label: "Access requests", description: "Review Quartermaster access requests for the selected nest." },
} as const;

export type LeadDashboardView = keyof typeof leadDashboardViews;

export function getLeadDashboardView(view?: string | null): LeadDashboardView {
  if (view === "overview") return "brief";
  return view === "brief" || view === "inventory" || view === "access" ? view : "fuel";
}
