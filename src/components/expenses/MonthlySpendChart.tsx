import { useState } from "react";
import {
  Area,
  Bar,
  CartesianGrid,
  ComposedChart,
  Dot,
  type DotItemDotProps,
  Legend,
  Line,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";

import {
  MonthlySpendAnalysisPlot,
  type AnalysisKind,
  type MonthlySpendChartProps,
} from "./MonthlySpendAnalysisPlot";

type ChartType = "bar" | "line" | "area" | AnalysisKind;

const chartTypes: ReadonlyArray<{ value: ChartType; label: string }> = [
  { value: "bar", label: "Bar chart" },
  { value: "line", label: "Line chart" },
  { value: "area", label: "Area chart" },
  { value: "candlestick", label: "Candlestick chart" },
  { value: "ohlc", label: "OHLC chart" },
  { value: "waterfall", label: "Waterfall chart" },
  { value: "pie", label: "Pie chart" },
  { value: "donut", label: "Donut chart" },
  { value: "scatter", label: "Scatter plot" },
];

const series = [
  { dataKey: "allocation", name: "Allocation", color: "#7c3aed" },
  { dataKey: "expenses", name: "Recorded expenses", color: "#b45309" },
] as const;

const compactAmount = new Intl.NumberFormat(undefined, {
  notation: "compact",
  maximumFractionDigits: 1,
});

export function MonthlySpendChart({
  months,
  currency,
  formatAmount,
  onSelectMonth,
  heightClass = "h-60",
}: MonthlySpendChartProps) {
  const [chartType, setChartType] = useState<ChartType>("bar");
  const isComparison = chartType === "bar" || chartType === "line" || chartType === "area";
  const hasAllocation = months.some((month) => month.allocation !== null);
  const hasExpenses = months.some((month) => month.expenses !== null);
  const monthLabels = new Map(months.map((month) => [month.value, month.label]));
  const shortMonth = new Intl.DateTimeFormat(undefined, { month: "short", timeZone: "UTC" });

  function renderMonthDot({ cx, cy, index, stroke, className }: DotItemDotProps) {
    const month = months[index];
    if (!month || typeof cx !== "number" || typeof cy !== "number") return null;

    return (
      <Dot
        key={month.value}
        cx={cx}
        cy={cy}
        r={5}
        fill="white"
        stroke={stroke}
        strokeWidth={2}
        className={className}
        cursor="pointer"
        onClick={() => onSelectMonth(month.value)}
      />
    );
  }

  return (
    <figure className="mt-4 min-w-0 rounded-xl border border-slate-200 bg-white p-4">
      <figcaption className="flex flex-wrap items-center justify-between gap-3">
        <span className="text-sm font-semibold text-slate-900">
          Monthly allocation and recorded expenses{currency ? ` (${currency})` : ""}
        </span>
        <label className="flex items-center gap-2 text-sm font-medium text-slate-700">
          Chart type
          <select
            value={chartType}
            onChange={(event) => {
              const next = chartTypes.find(({ value }) => value === event.target.value);
              if (next) setChartType(next.value);
            }}
            className="max-w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-slate-900"
          >
            {chartTypes.map(({ value, label }) => <option key={value} value={value}>{label}</option>)}
          </select>
        </label>
      </figcaption>
      {!isComparison ? (
        <MonthlySpendAnalysisPlot
          kind={chartType}
          months={months}
          currency={currency}
          formatAmount={formatAmount}
          onSelectMonth={onSelectMonth}
          heightClass={heightClass}
        />
      ) : hasAllocation || hasExpenses ? (
        <div className={`mt-3 w-full ${heightClass}`}>
          <ResponsiveContainer width="100%" height="100%" minWidth={0}>
            <ComposedChart data={months} title="Monthly allocation and recorded expenses">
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
              {series.map(({ dataKey, name, color }) => {
                const props = { dataKey, name, isAnimationActive: false };
                if (chartType === "bar") {
                  return (
                    <Bar
                      key={dataKey}
                      {...props}
                      fill={color}
                      maxBarSize={36}
                      onClick={(_, index) => onSelectMonth(months[index].value)}
                      cursor="pointer"
                    />
                  );
                }

                if (chartType === "line") {
                  return <Line key={dataKey} {...props} stroke={color} strokeWidth={2} dot={renderMonthDot} activeDot={false} />;
                }

                return (
                  <Area
                    key={dataKey}
                    {...props}
                    stroke={color}
                    strokeWidth={2}
                    fill={color}
                    fillOpacity={0.18}
                    dot={renderMonthDot}
                    activeDot={false}
                  />
                );
              })}
            </ComposedChart>
          </ResponsiveContainer>
        </div>
      ) : (
        <p className="mt-2 text-sm text-slate-600">No monthly allocations for this selection.</p>
      )}
      {isComparison && !hasExpenses && <p className="mt-2 text-sm text-slate-600">No expenses recorded against a matching budget category.</p>}
    </figure>
  );
}
