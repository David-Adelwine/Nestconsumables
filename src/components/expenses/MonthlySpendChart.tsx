import {
  Bar,
  BarChart,
  CartesianGrid,
  Legend,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";

type MonthlySpendChartProps = {
  months: Array<{
    value: string;
    label: string;
    allocation: number | null;
    expenses: number | null;
  }>;
  currency: string;
  formatAmount: (amount: number) => string;
  onSelectMonth: (month: string) => void;
};

const compactAmount = new Intl.NumberFormat(undefined, {
  notation: "compact",
  maximumFractionDigits: 1,
});

export function MonthlySpendChart({
  months,
  currency,
  formatAmount,
  onSelectMonth,
}: MonthlySpendChartProps) {
  const hasAllocation = months.some((month) => month.allocation !== null);
  const hasExpenses = months.some((month) => month.expenses !== null);
  const monthLabels = new Map(months.map((month) => [month.value, month.label]));
  const shortMonth = new Intl.DateTimeFormat(undefined, { month: "short", timeZone: "UTC" });

  return (
    <figure className="mt-4 min-w-0 rounded-xl border border-slate-200 bg-white p-4">
      <figcaption className="text-sm font-semibold text-slate-900">
        Monthly allocation and recorded expenses{currency ? ` (${currency})` : ""}
      </figcaption>
      {hasAllocation || hasExpenses ? (
        <div className="mt-3 h-60 w-full">
          <ResponsiveContainer width="100%" height="100%" minWidth={0}>
            <BarChart data={months} title="Monthly allocation and recorded expenses">
              <CartesianGrid vertical={false} stroke="#e2e8f0" strokeDasharray="3 3" />
              <XAxis
                dataKey="value"
                tickFormatter={(value: string) => shortMonth.format(new Date(value))}
                tick={{ fill: "#475569", fontSize: 12 }}
                tickLine={false}
                axisLine={false}
              />
              <YAxis
                width={60}
                tickFormatter={(value: number) => compactAmount.format(value)}
                tick={{ fill: "#475569", fontSize: 12 }}
                tickLine={false}
                axisLine={false}
              />
              <Tooltip
                labelFormatter={(value) => monthLabels.get(String(value)) ?? value}
                formatter={(value, name) => [typeof value === "number" ? formatAmount(value) : value, name]}
                cursor={{ fill: "#f1f5f9" }}
              />
              <Legend />
              <Bar
                dataKey="allocation"
                name="Allocation"
                fill="#7c3aed"
                maxBarSize={36}
                isAnimationActive={false}
                onClick={(_, index) => onSelectMonth(months[index].value)}
                cursor="pointer"
              />
              <Bar
                dataKey="expenses"
                name="Recorded expenses"
                fill="#b45309"
                maxBarSize={36}
                isAnimationActive={false}
                onClick={(_, index) => onSelectMonth(months[index].value)}
                cursor="pointer"
              />
            </BarChart>
          </ResponsiveContainer>
        </div>
      ) : (
        <p className="mt-2 text-sm text-slate-600">No monthly allocations for this selection.</p>
      )}
      {!hasExpenses && <p className="mt-2 text-sm text-slate-600">No expenses recorded against a matching budget category.</p>}
    </figure>
  );
}
