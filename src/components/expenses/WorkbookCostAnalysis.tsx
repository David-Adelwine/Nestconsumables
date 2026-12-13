import { Bar, BarChart, CartesianGrid, Legend, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { summarizeWorkbookCosts, type WorkbookCost } from "@/lib/expenses/workbook-costs";

const costSeries = [
  { key: "planned", label: "Workbook plan", color: "#7c3aed" },
  { key: "committed", label: "Awaiting receipt", color: "#b45309" },
  { key: "spend", label: "Workbook spend", color: "#047857" },
] as const;
const compact = new Intl.NumberFormat(undefined, { notation: "compact", maximumFractionDigits: 1 });

export function WorkbookCostAnalysis({
  costs,
  categoryName,
  formatAmount,
  periodLabel,
  hasQuarterCosts,
  reportingAvailable,
}: {
  costs: WorkbookCost[];
  categoryName: (cost: WorkbookCost) => string;
  formatAmount: (amount: number) => string;
  periodLabel: string;
  hasQuarterCosts: boolean;
  reportingAvailable: boolean | null;
}) {
  const { totals, rows } = summarizeWorkbookCosts(costs, categoryName);
  const chartRows = rows.slice(0, 12);
  const displayAmount = (value: number | null) => value === null ? "—" : formatAmount(value);

  return (
    <section aria-labelledby="workbook-cost-title" className="min-w-0 rounded-2xl border border-slate-200 bg-white p-4 shadow-sm sm:p-5">
      <h2 id="workbook-cost-title" className="text-lg font-bold text-slate-950">Workbook cost analysis</h2>
      <p className="mt-1 text-sm text-slate-600">
        {periodLabel} · Workbook spend includes confirmed stock receipts and, when selected, applied historical costs.
      </p>
      {reportingAvailable === false && <p role="status" className="mt-3 rounded-lg bg-amber-50 p-3 text-sm text-amber-950">
        The connected database has not exposed workbook spend reporting. Ask an administrator to check the workbook migration for this deployment.
      </p>}
      <dl className="mt-4 grid gap-3 sm:grid-cols-3">
        {costSeries.map(({ key, label }) => (
          <div key={key} className="rounded-xl bg-slate-50 p-3">
            <dt className="text-sm font-medium text-slate-700">{label}</dt>
            <dd className="mt-1 text-xl font-bold tabular-nums text-slate-950">{displayAmount(totals[key])}</dd>
          </div>
        ))}
      </dl>
      {rows.length ? (
        <>
          <div className="mt-3 w-full" style={{ height: Math.max(210, chartRows.length * 52 + 55) }}>
            <ResponsiveContainer width="100%" height="100%" minWidth={0}>
              <BarChart data={chartRows} layout="vertical" title="Workbook costs by category" margin={{ right: 16 }}>
                <CartesianGrid horizontal={false} stroke="#e2e8f0" />
                <XAxis type="number" tickFormatter={(value: number) => compact.format(value)} />
                <YAxis type="category" dataKey="category" width={120} tick={{ fontSize: 11 }}
                  tickFormatter={(value: string) => value.length > 19 ? `${value.slice(0, 18)}…` : value} />
                <Tooltip formatter={(value) => typeof value === "number" ? formatAmount(value) : value} />
                <Legend />
                {costSeries.map(({ key, label, color }) => (
                  <Bar key={key} dataKey={key} name={label} fill={color} maxBarSize={12} isAnimationActive={false} />
                ))}
              </BarChart>
            </ResponsiveContainer>
          </div>
          {rows.length > chartRows.length && <p className="text-xs text-slate-600">Chart shows the 12 largest categories. The table includes all categories.</p>}
          <details className="mt-3 border-t border-slate-200 pt-3">
            <summary className="cursor-pointer text-sm font-semibold text-violet-800">View exact costs by category</summary>
            <div className="mt-2 overflow-x-auto">
              <table className="w-full min-w-[440px] text-sm">
                <thead className="text-slate-600"><tr>
                  <th scope="col" className="py-2 text-left font-medium">Category</th>
                  {costSeries.map(({ key, label }) => <th key={key} scope="col" className="py-2 pl-3 text-right font-medium">{label}</th>)}
                </tr></thead>
                <tbody>{rows.map((row) => (
                  <tr key={row.category} className="border-t border-slate-100">
                    <th scope="row" className="py-2 pr-2 text-left font-medium">{row.category}</th>
                    {costSeries.map(({ key }) => <td key={key} className="py-2 pl-3 text-right tabular-nums">{displayAmount(row[key])}</td>)}
                  </tr>
                ))}</tbody>
              </table>
            </div>
          </details>
        </>
      ) : <p className="mt-3 text-sm text-slate-600">{hasQuarterCosts
        ? "No workbook costs match this selection. Try Full quarter or All spending."
        : "No imported workbook costs were found for this quarter. Select the workbook’s quarter, or verify the saved import in Procurement."}</p>}
    </section>
  );
}
