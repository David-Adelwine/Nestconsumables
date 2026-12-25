type ExpenseStatusFields = {
  status?: unknown;
  category?: unknown;
  fuel_asset_id?: unknown;
};

export function isFuelExpense(entry: ExpenseStatusFields) {
  return Boolean(entry.fuel_asset_id) || String(entry.category ?? "").trim().toLowerCase() === "fuel";
}

export function awaitsNestLead(entry: ExpenseStatusFields) {
  return ["planned", "in_review"].includes(String(entry.status)) && isFuelExpense(entry);
}

export function countsTowardSpend(entry: ExpenseStatusFields) {
  return !["rejected", "cancelled"].includes(String(entry.status)) && !awaitsNestLead(entry);
}
