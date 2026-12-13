import { useState } from "react";
import {
  Area,
  Bar,
  ComposedChart,
  CartesianGrid,
  Legend,
  Line,
  ReferenceLine,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import { SpendAnalysisPlot, spendChartTypes, type SpendChartKind } from "./MonthlySpendAnalysisPlot";

type Nest = { id: string; label: string };

export type NestFinancialRow = Nest & {
  allocation: number | null;
  spending: number | null;
  balance: number | null;
  expensesByDay: ReadonlyArray<{ day: string; amount: number }>;
};

type NestAllocationComparisonProps = {
  nests: Nest[];
  rows: NestFinancialRow[];
  selectedNestIds: string[] | null;
  onSelectionChange: (ids: string[] | null) => void;
  periodLabel: string;
  currency: string;
  formatAmount: (amount: number) => string;
};

const compact = new Intl.NumberFormat(undefined, { maximumFractionDigits: 1, notation: "compact" });

const series = [
  { dataKey: "allocation", name: "Allocation", fill: "#7c3aed" },
  { dataKey: "spending", name: "Recorded expenses", fill: "#b45309" },
  { dataKey: "balance", name: "Remaining balance", fill: "#0f766e" },
] as const;

export function NestAllocationComparison({
  nests, rows, selectedNestIds, onSelectionChange, periodLabel, currency, formatAmount,
}: NestAllocationComparisonProps) {
  const [chartType, setChartType] = useState<SpendChartKind>("bar");
  const isSeriesChart = chartType === "bar" || chartType === "line" || chartType === "area";
  const selected = new Set(selectedNestIds ?? nests.map((nest) => nest.id));
  const selectedNests = nests.filter((nest) => selected.has(nest.id));
  const selectedRows = rows.filter((row) => selected.has(row.id));
  const chartRows = selectedRows.filter((row) => row.allocation !== null || row.spending !== null);
  const title = "Compare nests";

  function toggleNest(nestId: string, checked: boolean) {
    const next = new Set(selectedNests.map((nest) => nest.id));
    if (checked) next.add(nestId);
    else next.delete(nestId);
    onSelectionChange([...next]);
  }

  return (
    <section id="finance-compare-nests" aria-label={title} className="min-w-0 scroll-mt-6 rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
      <header className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-lg font-bold text-slate-950">{title}</h2>
          <p className="mt-1 text-sm text-slate-600">{periodLabel}{currency ? ` · ${currency}` : ""}</p>
        </div>
        <label className="flex items-center gap-2 text-sm font-medium text-slate-700">
          Comparison chart type
          <select
            value={chartType}
            onChange={(event) => {
              const next = spendChartTypes.find(({ value }) => value === event.target.value);
              if (next) setChartType(next.value);
            }}
            className="max-w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-slate-900"
          >
            {spendChartTypes.map(({ value, label }) => <option key={value} value={value}>{label}</option>)}
          </select>
        </label>
      </header>
      <fieldset className="mt-4 rounded-xl border border-slate-200 bg-slate-50 p-3">
        <legend className="px-1 text-sm font-semibold text-slate-800">Nests to compare</legend>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <p className="text-sm text-slate-600" aria-live="polite">{selectedNests.length} of {nests.length} selected</p>
          <div className="flex gap-3 text-sm font-semibold text-violet-800">
            <button type="button" onClick={() => onSelectionChange(null)} disabled={selectedNests.length === nests.length}
              className="rounded px-2 py-1 hover:bg-violet-100 disabled:text-slate-500">Select all</button>
            <button type="button" onClick={() => onSelectionChange([])} disabled={selectedNests.length === 0}
              className="rounded px-2 py-1 hover:bg-violet-100 disabled:text-slate-500">Clear all</button>
          </div>
        </div>
        <div className="mt-2 grid max-h-44 gap-2 overflow-y-auto sm:grid-cols-2 xl:grid-cols-3">
          {nests.map((nest) => (
            <label key={nest.id} className="flex cursor-pointer items-center gap-2 rounded-lg bg-white px-2 py-2 text-sm text-slate-800">
              <input
                type="checkbox"
                checked={selected.has(nest.id)}
                onChange={(event) => toggleNest(nest.id, event.target.checked)}
                className="h-4 w-4 shrink-0 accent-violet-700"
              />
              <span>{nest.label}</span>
            </label>
          ))}
        </div>
      </fieldset>

      {chartRows.length > 0 && !isSeriesChart ? (
        <SpendAnalysisPlot
          kind={chartType}
          scope="nest"
          rows={chartRows.map((row) => ({
            ...row,
            value: row.id,
            shortLabel: row.label.split(" · ")[0],
            expenses: row.spending,
          }))}
          currency={currency}
          formatAmount={formatAmount}
          heightClass="h-72"
        />
      ) : chartRows.length > 0 ? (
        <div className="mt-4 max-h-[32rem] overflow-y-auto">
          <div className="w-full" style={{ height: Math.max(190, chartRows.length * 70 + 55) }}>
            <ResponsiveContainer width="100%" height="100%" minWidth={0}>
              <ComposedChart data={chartRows} layout="vertical" title="Allocation, spending, and balance by nest" margin={{ right: 20 }}>
                <CartesianGrid horizontal={false} stroke="#e2e8f0" strokeDasharray="3 3" />
                <XAxis
                  type="number"
                  domain={([min, max]) => [Math.min(0, min), min === 0 && max === 0 ? 1 : Math.max(0, max)]}
                  tickFormatter={(value: number) => compact.format(value)}
                  tick={{ fill: "#475569", fontSize: 11 }}
                  tickLine={false}
                />
                <YAxis
                  type="category"
                  dataKey="label"
                  width={125}
                  interval={0}
                  tickFormatter={(label: string) => label.length > 19 ? `${label.slice(0, 18)}…` : label}
                  tick={{ fill: "#334155", fontSize: 12 }}
                  axisLine={false}
                  tickLine={false}
                />
                <ReferenceLine x={0} stroke="#94a3b8" />
                <Tooltip cursor={{ fill: "#f1f5f9" }}
                  formatter={(value) => typeof value === "number" ? formatAmount(value) : value} />
                <Legend />
                {series.map(({ dataKey, name, fill }) => {
                  const props = { dataKey, name, isAnimationActive: false };
                  if (chartType === "line") {
                    return <Line key={dataKey} {...props} stroke={fill} strokeWidth={2} dot={{ r: 4 }} />;
                  }
                  if (chartType === "area") {
                    return <Area key={dataKey} {...props} fill={fill} fillOpacity={0.2} stroke={fill} strokeWidth={2} dot={{ r: 4 }} />;
                  }
                  return <Bar key={dataKey} {...props} fill={fill} maxBarSize={17} />;
                })}
              </ComposedChart>
            </ResponsiveContainer>
          </div>
        </div>
      ) : (
        <p className="mt-4 rounded-xl bg-slate-50 p-4 text-sm text-slate-600">
          {selectedRows.length
            ? "No allocations or expenses were recorded for the selected nests in this period."
            : "Select the nests you want to compare."}
        </p>
      )}

      {selectedRows.length > 0 && (
        <div className="mt-4 overflow-x-auto border-t border-slate-100">
          <table className="min-w-md w-full text-sm">
            <caption className="sr-only">Exact amounts for the selected nests</caption>
            <thead className="text-slate-600">
              <tr>
                <th scope="col" className="px-2 py-2 text-left font-medium">Nest</th>
                <th scope="col" className="px-2 py-2 text-right font-medium">Allocation</th>
                <th scope="col" className="px-2 py-2 text-right font-medium">Recorded expenses</th>
                <th scope="col" className="px-2 py-2 text-right font-medium">Remaining balance</th>
              </tr>
            </thead>
            <tbody>
              {selectedRows.map((row) => (
                <tr key={row.id} className="border-t border-slate-100 text-slate-800">
                  <th scope="row" className="px-2 py-2 text-left font-medium">{row.label}</th>
                  <td className="px-2 py-2 text-right">{row.allocation === null ? "No allocation" : formatAmount(row.allocation)}</td>
                  <td className="px-2 py-2 text-right">{row.spending === null ? "No entries" : formatAmount(row.spending)}</td>
                  <td className={row.balance !== null && row.balance < 0
                    ? "px-2 py-2 text-right font-semibold text-rose-700"
                    : "px-2 py-2 text-right"}>
                    {row.balance === null ? "—" : formatAmount(row.balance)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}
