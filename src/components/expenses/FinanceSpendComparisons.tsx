import type { ReactNode } from "react";
import {
  Bar,
  BarChart,
  CartesianGrid,
  ReferenceLine,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import { NestAllocationComparison, type NestFinancialRow } from "./NestAllocationComparison";

type ComparisonEntry = {
  allocationId: string;
  nestId: string;
  category: string;
  month: string;
  day: string;
  amount: number;
};

type NamedRow = { id: string; label: string };
type SpendingRow = NamedRow & { amount: number | null; entryCount: number };

type FinanceSpendComparisonsProps = {
  overview: ReactNode;
  historicalBasis: boolean;
  workbookAnalysis: ReactNode;
  entries: ComparisonEntry[];
  categories: Array<NamedRow & { nestId: string }>;
  monthlyAllocations: Array<{ allocationId: string; month: string; amount: number }>;
  quarterlyAllocations: Array<{ nestId: string; amount: number }>;
  comparisonNestIds: string[] | null;
  onComparisonNestIdsChange: (ids: string[] | null) => void;
  nests: NamedRow[];
  nestId: string;
  period: string;
  periodLabel: string;
  currency: string;
  formatAmount: (amount: number) => string;
};

const compact = new Intl.NumberFormat(undefined, { maximumFractionDigits: 1, notation: "compact" });

function bySpend(a: SpendingRow, b: SpendingRow) {
  return (b.amount ?? -Infinity) - (a.amount ?? -Infinity) || a.label.localeCompare(b.label);
}

function SpendComparison({
  title, detail, rows, color, currency, formatAmount,
}: {
  title: string;
  detail: string;
  rows: SpendingRow[];
  color: string;
  currency: string;
  formatAmount: (amount: number) => string;
}) {
  const chartRows = rows.filter((row) => row.amount !== null);
  const chartHeight = Math.max(150, chartRows.length * 34 + 40);

  return (
    <section id="finance-categories" aria-label={title} className="min-w-0 scroll-mt-6 rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
      <h2 className="text-lg font-bold text-slate-950">{title}</h2>
      <p className="mt-1 text-sm text-slate-600">{detail}{currency ? ` · ${currency}` : ""}</p>
      {chartRows.length ? (
        <div className="mt-3 max-h-[28rem] overflow-y-auto">
          <div className="w-full" style={{ height: chartHeight }}>
            <ResponsiveContainer width="100%" height="100%" minWidth={0}>
              <BarChart data={chartRows} layout="vertical" title={title} margin={{ left: 0, right: 14 }}>
                <CartesianGrid horizontal={false} stroke="#e2e8f0" strokeDasharray="3 3" />
                <XAxis
                  type="number"
                  domain={([min, max]) => [Math.min(0, min), min === 0 && max === 0 ? 1 : Math.max(0, max)]}
                  tickFormatter={(value: number) => compact.format(value)}
                  tickLine={false}
                  tick={{ fill: "#475569", fontSize: 11 }}
                />
                <YAxis
                  type="category"
                  dataKey="label"
                  width={125}
                  interval={0}
                  tickFormatter={(label: string) => label.length > 19 ? `${label.slice(0, 18)}…` : label}
                  tickLine={false}
                  axisLine={false}
                  tick={{ fill: "#334155", fontSize: 12 }}
                />
                <ReferenceLine x={0} stroke="#94a3b8" />
                <Tooltip
                  cursor={{ fill: "#f1f5f9" }}
                  formatter={(value) => typeof value === "number" ? formatAmount(value) : value}
                />
                <Bar dataKey="amount" name="Recorded expenses" fill={color} maxBarSize={22} isAnimationActive={false} />
              </BarChart>
            </ResponsiveContainer>
          </div>
        </div>
      ) : (
        <p className="mt-4 rounded-xl bg-slate-50 p-4 text-sm text-slate-600">
          No expenses were recorded for this selection.
        </p>
      )}
      {rows.length > 0 && (
        <details className="mt-3 border-t border-slate-100 pt-3">
          <summary className="cursor-pointer text-sm font-semibold text-violet-800">View exact amounts</summary>
          <table className="mt-2 w-full table-auto text-sm">
            <caption className="sr-only">{title} · {detail}</caption>
            <thead className="text-slate-600">
              <tr>
                <th scope="col" className="py-1 text-left font-medium">Name</th>
                <th scope="col" className="py-1 text-right font-medium">Expenses</th>
                <th scope="col" className="py-1 pl-3 text-right font-medium">Entries</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((row) => (
                <tr key={row.id} className="border-t border-slate-100">
                  <th scope="row" className="py-2 pr-2 text-left font-medium text-slate-800">{row.label}</th>
                  <td className="py-2 text-right text-slate-800">{row.amount === null ? "No entries" : formatAmount(row.amount)}</td>
                  <td className="py-2 pl-3 text-right text-slate-600">{row.entryCount}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </details>
      )}
    </section>
  );
}

export function FinanceSpendComparisons({
  overview, historicalBasis, workbookAnalysis, entries, categories, monthlyAllocations, quarterlyAllocations, nests, nestId, period,
  periodLabel, currency, formatAmount, comparisonNestIds, onComparisonNestIdsChange,
}: FinanceSpendComparisonsProps) {
  const categoriesByAllocation = new Map(categories.map((category) => [category.id, category]));
  const spendingByNest = new Map<string, SpendingRow>(nests.map((nest) => [
    nest.id, { ...nest, amount: null, entryCount: 0 },
  ]));
  const spendingByCategory = new Map<string, SpendingRow>();
  const expensesByNest = new Map<string, Array<{ day: string; amount: number }>>();


  for (const entry of entries) {
    if (period !== "quarter" && entry.month !== (period === "unspecified" ? period : period.slice(0, 7))) continue;
    const nest = spendingByNest.get(entry.nestId);
    if (!nest) continue;

    nest.amount = (nest.amount ?? 0) + entry.amount;
    nest.entryCount += 1;

    const datedExpenses = expensesByNest.get(entry.nestId) ?? [];
    if (entry.day) datedExpenses.push({ day: entry.day, amount: entry.amount });
    expensesByNest.set(entry.nestId, datedExpenses);

    if (nestId !== "all" && entry.nestId !== nestId) continue;
    const label = (categoriesByAllocation.get(entry.allocationId)?.label ?? entry.category).trim() || "Unassigned";
    const id = label.toLowerCase();
    const category = spendingByCategory.get(id) ?? { id, label, amount: 0, entryCount: 0 };
    category.amount = (category.amount ?? 0) + entry.amount;
    category.entryCount += 1;
    spendingByCategory.set(id, category);
  }

  const allocationsByNest = new Map<string, number>();
  for (const allocation of monthlyAllocations) {
    if (period !== "quarter" && allocation.month !== period) continue;
    const category = categoriesByAllocation.get(allocation.allocationId);
    if (!category) continue;
    const total = allocationsByNest.get(category.nestId) ?? 0;
    allocationsByNest.set(category.nestId, total + allocation.amount);
  }
  // Older quarters can have a saved nest total without a monthly breakdown.
  const quarterlyTotals = period === "quarter"
    ? new Map(quarterlyAllocations.map(({ nestId, amount }) => [nestId, amount]))
    : new Map<string, number>();
  const nestRows: NestFinancialRow[] = [...spendingByNest.values()].sort(bySpend).map((row) => {
    const allocation = allocationsByNest.get(row.id) ?? quarterlyTotals.get(row.id) ?? null;
    return {
      ...row,
      allocation,
      spending: row.amount,
      expensesByDay: expensesByNest.get(row.id) ?? [],
      balance: allocation === null ? null : Math.round((allocation - (row.amount ?? 0)) * 100) / 100,
    };
  });
  const categoryScope = spendingByNest.get(nestId)?.label ?? "All available nests";

  const overviewRows = nestRows.filter((row) => nestId === "all" || nestId === row.id);
  const allocation = overviewRows.reduce((sum, row) => sum + (row.allocation ?? 0), 0);
  const spending = overviewRows.reduce((sum, row) => sum + (row.spending ?? 0), 0);
  const hasAllocation = overviewRows.some((row) => row.allocation !== null);
  const hasSpending = overviewRows.some((row) => row.spending !== null);
  const balance = Math.round((allocation - spending) * 100) / 100;
  const metrics = [
    { label: "Total allocation", value: hasAllocation ? formatAmount(allocation) : "—", detail: "Saved budgets for the period" },
    { label: historicalBasis ? "Historical and recorded spend" : "Recorded expenses", value: hasSpending ? formatAmount(spending) : "—", detail: historicalBasis ? "Uses workbook history for nests with an applied import" : hasSpending ? "Includes entries awaiting review and received workbook orders" : "No expenses recorded" },
    { label: "Remaining balance", value: hasAllocation ? formatAmount(balance) : "—", detail: "Saved allocation less recorded expenses" },
    { label: "Budget used", value: allocation > 0 ? `${Math.round((spending / allocation) * 100)}%` : "—", detail: `${overviewRows.length} ${overviewRows.length === 1 ? "nest" : "nests"} · All categories` },
  ];

  return (
    <div className="space-y-5">
      <section aria-label="Financial overview" className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        {metrics.map(({ label, value, detail }, index) => (
          <article key={label} className={index === 2
            ? "min-w-0 rounded-xl border border-violet-200 bg-violet-50 p-4 shadow-sm"
            : "min-w-0 rounded-xl border border-slate-200 bg-white p-4 shadow-sm"}>
            <h2 className="text-sm font-semibold text-slate-700">{label}</h2>
            <p className={index === 2 && hasAllocation && balance < 0
              ? "mt-1 break-words text-2xl font-bold tracking-tight text-rose-700 tabular-nums"
              : "mt-1 break-words text-2xl font-bold tracking-tight text-slate-950 tabular-nums"}>{value}</p>
            <p className="mt-1 text-xs text-slate-600">{detail}</p>
          </article>
        ))}
      </section>
      {workbookAnalysis}
      <div className="grid gap-5 xl:grid-cols-[minmax(0,3fr)_minmax(0,2fr)] xl:items-start">
        {overview}
        <SpendComparison
          title="Spending by category"
          detail={`${periodLabel} · ${categoryScope}`}
          rows={[...spendingByCategory.values()].sort(bySpend)}
          color="#7c3aed"
          currency={currency}
          formatAmount={formatAmount}
        />
      </div>
      <NestAllocationComparison
        nests={nests}
        rows={nestRows}
        selectedNestIds={comparisonNestIds}
        onSelectionChange={onComparisonNestIdsChange}
        periodLabel={periodLabel}
        currency={currency}
        formatAmount={formatAmount}
      />
    </div>
  );
}
