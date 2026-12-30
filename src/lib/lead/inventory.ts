import type { AppTeam } from "@/lib/auth/get-user-context";

export type LeadInventoryItem = {
  id: string;
  code: string;
  name: string;
  team: AppTeam;
  category: string | null;
  uom: string | null;
  stockQuantity: number | null;
  stockUnit: string | null;
  stockUpdatedAt: string | null;
  minimumQuantity: number | null;
  storageLocation: string | null;
};

export type LeadInventoryMovement = {
  type: string;
  quantity: number;
  unit: string | null;
  reference: string | null;
  createdAt: string;
};

export const leadTeamLabels: Record<AppTeam, string> = {
  flight: "Flight",
  fulfilment: "Fulfilment",
  facilities: "Facilities",
};

export const stockStatuses = {
  out: { label: "Out of stock", pill: "bg-rose-100 text-rose-950", bar: "bg-rose-400" },
  low: { label: "Low stock", pill: "bg-amber-100 text-amber-950", bar: "bg-amber-400" },
  ok: { label: "In stock", pill: "bg-emerald-100 text-emerald-950", bar: "bg-emerald-500" },
  untracked: { label: "Not tracked", pill: "bg-slate-100 text-slate-700", bar: "bg-slate-400" },
};

export type StockStatus = keyof typeof stockStatuses;

export function getStockStatus({ stockQuantity, minimumQuantity }: Pick<LeadInventoryItem, "stockQuantity" | "minimumQuantity">): StockStatus {
  if (stockQuantity === null) return "untracked";
  if (stockQuantity <= 0) return "out";
  if (minimumQuantity !== null && stockQuantity < minimumQuantity) return "low";
  return "ok";
}

export function summarizeStock(items: LeadInventoryItem[]) {
  const counts = { out: 0, low: 0, ok: 0, untracked: 0 };
  for (const item of items) counts[getStockStatus(item)] += 1;
  return counts;
}
