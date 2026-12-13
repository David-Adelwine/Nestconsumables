export type WorkbookCost = {
  nest_id: number;
  allocation_id: string | null;
  category: string;
  kind: "stock" | "non_stock";
  basis: "planned" | "historical" | "committed" | "received";
  expense_date: string | null;
  amount: number;
};

export function workbookCostMonth(date: string | null) {
  return date ? date.slice(0, 7) : "unspecified";
}

type CostColumn = "planned" | "committed" | "spend";
type CostTotals = Record<CostColumn, number | null>;
type CategoryCosts = CostTotals & { category: string };

export function summarizeWorkbookCosts(costs: WorkbookCost[], categoryName: (cost: WorkbookCost) => string) {
  const totals: CostTotals = { planned: null, committed: null, spend: null };
  const categories = new Map<string, CategoryCosts>();
  for (const cost of costs) {
    const category = categoryName(cost).trim() || "Unclassified";
    const key = category.toLowerCase();
    const row = categories.get(key) ?? { category, planned: null, committed: null, spend: null };
    const column = cost.basis === "historical" || cost.basis === "received" ? "spend" : cost.basis;
    row[column] = (row[column] ?? 0) + cost.amount;
    totals[column] = (totals[column] ?? 0) + cost.amount;
    categories.set(key, row);
  }
  const rows = [...categories.values()].sort((a, b) => {
    const largest = (row: CategoryCosts) => Math.max(...[row.planned, row.committed, row.spend].map((value) => Math.abs(value ?? 0)));
    return largest(b) - largest(a) || a.category.localeCompare(b.category);
  });
  return { totals, rows };
}
