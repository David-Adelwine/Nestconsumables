import type { ReactElement } from "react";
import {
  Bar,
  type BarShapeProps,
  BarChart,
  CartesianGrid,
  Legend,
  Pie,
  PieChart,
  ReferenceLine,
  ResponsiveContainer,
  Scatter,
  ScatterChart,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";

type SpendMonth = {
  value: string;
  label: string;
  allocation: number | null;
  expenses: number | null;
  expensesByDay: ReadonlyArray<{ day: string; amount: number }>;
};

export type MonthlySpendChartProps = {
  months: ReadonlyArray<SpendMonth>;
  currency: string;
  formatAmount: (amount: number) => string;
  onSelectMonth: (month: string) => void;
  heightClass?: string;
};

export type AnalysisKind = "candlestick" | "ohlc" | "waterfall" | "pie" | "donut" | "scatter";
export type SpendChartKind = "bar" | "line" | "area" | AnalysisKind;
export const spendChartTypes: ReadonlyArray<{ value: SpendChartKind; label: string }> = [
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

const monthName = new Intl.DateTimeFormat(undefined, { month: "short", timeZone: "UTC" });
const compact = new Intl.NumberFormat(undefined, { notation: "compact", maximumFractionDigits: 1 });
const formatPercent = new Intl.NumberFormat(undefined, { style: "percent", maximumFractionDigits: 1 });

const descriptions: Record<AnalysisKind, string> = {
  candlestick: "Monthly budget balance. Each candle opens at the allocation and closes after recorded expenses. Wicks show the highest and lowest daily closing balances, including the opening balance.",
  ohlc: "Monthly budget balance. The left tick marks the opening allocation and the right tick marks the closing balance. The vertical line shows the high and low reached at day-end or at opening.",
  waterfall: "Start with the quarter’s saved monthly allocations, subtract each month’s recorded expenses, and see the balance left.",
  pie: "Share of recorded expenses by month. Only months with positive net expenses appear.",
  donut: "Share of recorded expenses by month. Only months with positive net expenses appear.",
  scatter: "Each point is a month with both figures. Points above the diagonal had expenses greater than allocation.",
};

const nestDescriptions: Record<AnalysisKind, string> = {
  candlestick: "Each candle shows a nest’s opening allocation, its highest and lowest daily balances, and its closing balance for the selected period.",
  ohlc: "Each nest’s left tick marks its opening allocation and the right tick marks its closing balance. The vertical line shows the highest and lowest daily balances.",
  waterfall: "Start with the selected nests’ combined allocation, subtract each nest’s expenses, and see the balance left. This view includes nests with a saved allocation for the period.",
  pie: "Each slice shows a nest’s share of positive net spending for the selected period.",
  donut: "Each slice shows a nest’s share of positive net spending for the selected period.",
  scatter: "Each point is a nest with an allocation and recorded expenses. Points above the diagonal spent more than their allocation.",
};

function BudgetBalanceMark({
  x, y, width, height, payload, candle, interactive,
}: BarShapeProps & { candle: boolean; interactive: boolean }) {
  const { open, high, low, close } = payload as {
    open: number; high: number; low: number; close: number;
  };
  const center = x + width / 2;
  const spread = high - low;
  const openY = spread === 0 ? y : y + ((high - open) / spread) * height;
  const closeY = spread === 0 ? y : y + ((high - close) / spread) * height;
  const halfWidth = Math.min(width / 2, 11);
  const color = close < open ? "#b45309" : "#0f766e";

  return (
    <g stroke={color} strokeWidth={2} cursor={interactive ? "pointer" : undefined}>
      <line x1={center} x2={center} y1={y} y2={y + height} />
      {candle ? (
        <rect
          x={center - halfWidth}
          y={Math.min(openY, closeY)}
          width={halfWidth * 2}
          height={Math.max(1, Math.abs(closeY - openY))}
          fill={color}
        />
      ) : (
        <path d={`M ${center - halfWidth} ${openY} H ${center} M ${center} ${closeY} H ${center + halfWidth}`} />
      )}
      <rect x={x} y={y - 3} width={width} height={height + 6} fill="transparent" stroke="none" />
    </g>
  );
}

function BalanceTooltip({ title, values }: { title: string; values: Array<[string, string]> }) {
  return (
    <div className="rounded-lg border border-slate-200 bg-white p-3 text-sm text-slate-700 shadow-sm">
      <p className="mb-1 font-semibold text-slate-900">{title}</p>
      {values.map(([label, value]) => <p key={label}>{label} <strong>{value}</strong></p>)}
    </div>
  );
}

export function MonthlySpendAnalysisPlot({
  months, onSelectMonth, ...props
}: MonthlySpendChartProps & { kind: AnalysisKind }) {
  return (
    <SpendAnalysisPlot
      {...props}
      scope="month"
      rows={months.map((month) => ({ ...month, shortLabel: month.value === "unspecified" ? "Unspecified" : monthName.format(new Date(month.value)) }))}
      onSelect={onSelectMonth}
    />
  );
}

export function SpendAnalysisPlot({
  kind, rows, currency, formatAmount, scope, onSelect, heightClass = "h-60",
}: {
  kind: AnalysisKind;
  rows: ReadonlyArray<SpendMonth & { shortLabel: string }>;
  currency: string;
  formatAmount: (amount: number) => string;
  scope: "month" | "nest";
  onSelect?: (value: string) => void;
  heightClass?: string;
}) {
  const isNest = scope === "nest";
  const description = (isNest ? nestDescriptions : descriptions)[kind];
  const clickable = onSelect ? "pointer" : undefined;
  const moneyAxis = {
    tickFormatter: (value: number) => compact.format(value),
    tickLine: false,
    axisLine: false,
    tick: { fill: "#475569", fontSize: 12 },
  };
  const title = currency ? `${description} Amounts in ${currency}.` : description;
  let chart: ReactElement | null = null;
  let emptyMessage = "";

  if (kind === "pie" || kind === "donut") {
    const colors = ["#7c3aed", "#0f766e", "#b45309", "#2563eb", "#be185d", "#4d7c0f", "#7e22ce", "#0369a1"];
    const slices = rows.flatMap((month, index) =>
      month.expenses !== null && month.expenses > 0
        ? [{ ...month, fill: colors[index % colors.length] }]
        : [],
    );
    const total = slices.reduce((sum, month) => sum + (month.expenses ?? 0), 0);
    emptyMessage = `No ${scope}s have positive recorded expenses for this selection.`;
    if (slices.length) {
      chart = (
        <PieChart title={title}>
          <Pie data={slices} dataKey="expenses" nameKey="shortLabel" innerRadius={kind === "donut" ? "45%" : 0}
            outerRadius="85%" isAnimationActive={false} cursor={clickable}
            onClick={(_, index) => onSelect?.(slices[index].value)} />
          <Legend />
          <Tooltip formatter={(value) => typeof value === "number"
            ? `${formatAmount(value)} (${formatPercent.format(value / total)})`
            : value} />
        </PieChart>
      );
    }
  } else if (kind === "scatter") {
    const points = rows.flatMap((month) => month.allocation !== null && month.expenses !== null
      ? [{ ...month, allocation: month.allocation, expenses: month.expenses }]
      : []);
    emptyMessage = `No ${scope} has both a saved allocation and recorded expenses for this selection.`;
    if (points.length) {
      const values = points.flatMap(({ allocation, expenses }) => [allocation, expenses]);
      const domain: [number, number] = [Math.min(0, ...values), Math.max(1, ...values)];
      chart = (
        <ScatterChart title={title} margin={{ top: 8, right: 20, bottom: 8, left: 8 }}>
          <CartesianGrid stroke="#e2e8f0" strokeDasharray="3 3" />
          <XAxis type="number" dataKey="allocation" domain={domain} {...moneyAxis} height={40}
            label={{ value: "Allocation", position: "insideBottom", fontSize: 12 }} />
          <YAxis type="number" dataKey="expenses" domain={domain} {...moneyAxis} width={75}
            label={{ value: "Expenses", angle: -90, position: "insideLeft", fontSize: 12 }} />
          <ReferenceLine stroke="#64748b" strokeDasharray="4 4"
            segment={[{ x: domain[0], y: domain[0] }, { x: domain[1], y: domain[1] }]} />
          <Scatter data={points} fill="#7c3aed" isAnimationActive={false} cursor={clickable}
            onClick={(_, index) => onSelect?.(points[index].value)} />
          <Tooltip content={({ active, payload }) => {
            const month = payload?.[0]?.payload as (typeof points)[number] | undefined;
            return active && month ? <BalanceTooltip title={month.label} values={[
              ["Allocation", formatAmount(month.allocation)],
              ["Recorded expenses", formatAmount(month.expenses)],
            ]} /> : null;
          }} />
        </ScatterChart>
      );
    }
  } else if (kind === "waterfall") {
    const waterfallRows = isNest ? rows.filter(({ allocation }) => allocation !== null) : rows;
    const totalAllocation = waterfallRows.reduce((sum, row) => sum + (row.allocation ?? 0), 0);
    let balance = totalAllocation;
    const steps = [];
    for (const month of waterfallRows) {
      if (month.expenses === null) continue;
      const before = balance;
      balance -= month.expenses;
      steps.push({
        label: month.shortLabel,
        month: month.value,
        amount: -month.expenses,
        balance,
        range: [Math.min(before, balance), Math.max(before, balance)],
        fill: month.expenses > 0 ? "#b45309" : "#0f766e",
      });
    }
    const waterfall = [
      { label: "Allocation", month: null, amount: totalAllocation, balance: totalAllocation, range: [0, totalAllocation], fill: "#7c3aed" },
      ...steps,
      { label: "Balance left", month: null, amount: balance, balance, range: [Math.min(0, balance), Math.max(0, balance)], fill: balance < 0 ? "#b45309" : "#7c3aed" },
    ];

    emptyMessage = isNest
      ? "No selected nests have a saved allocation for this period."
      : "A saved monthly allocation is needed to show the quarter’s remaining balance.";
    if (waterfallRows.some(({ allocation }) => allocation !== null)) {
      chart = (
        <BarChart data={waterfall} title={title}>
          <CartesianGrid vertical={false} stroke="#e2e8f0" strokeDasharray="3 3" />
          <XAxis dataKey="label" tickLine={false} axisLine={false} tick={{ fontSize: 11 }} />
          <YAxis {...moneyAxis} width={60} />
          <ReferenceLine y={0} stroke="#64748b" />
          <Bar dataKey="range" maxBarSize={45} isAnimationActive={false}
            onClick={(_, index) => {
              const month = waterfall[index].month;
              if (month) onSelect?.(month);
            }} />
          <Tooltip content={({ active, payload }) => {
            const step = payload?.[0]?.payload as (typeof waterfall)[number] | undefined;
            return active && step ? <BalanceTooltip title={step.label} values={[
              [step.month ? "Balance change" : "Amount", formatAmount(step.amount)],
              ...(step.month ? [["Balance after expenses", formatAmount(step.balance)] as [string, string]] : []),
            ]} /> : null;
          }} />
        </BarChart>
      );
    }
  } else {
    const candles = rows.flatMap((month) => {
      if (month.allocation === null || month.expenses === null) return [];
      const dayTotals = new Map<string, number>();
      for (const { day, amount } of month.expensesByDay) {
        dayTotals.set(day, (dayTotals.get(day) ?? 0) + amount);
      }
      const open = month.allocation;
      let low = open;
      let high = open;
      let balance = open;
      for (const day of [...dayTotals.keys()].sort()) {
        balance -= dayTotals.get(day) ?? 0;
        low = Math.min(low, balance);
        high = Math.max(high, balance);
      }
      const close = open - month.expenses;
      return [{
        ...month, open, close,
        low: Math.min(low, close), high: Math.max(high, close),
        range: [Math.min(low, close), Math.max(high, close)],
      }];
    });

    emptyMessage = `A ${scope} needs both a saved allocation and dated expenses to show a budget balance range.`;
    if (candles.length) {
      chart = (
        <BarChart data={candles} title={title}>
          <CartesianGrid vertical={false} stroke="#e2e8f0" strokeDasharray="3 3" />
          <XAxis dataKey="shortLabel" tickLine={false} axisLine={false} />
          <YAxis {...moneyAxis} domain={["auto", "auto"]} width={60} />
          <Bar dataKey="range" maxBarSize={40} isAnimationActive={false}
            shape={(props) => <BudgetBalanceMark {...props} candle={kind === "candlestick"} interactive={Boolean(onSelect)} />}
            onClick={(_, index) => onSelect?.(candles[index].value)} />
          <Tooltip content={({ active, payload }) => {
            const month = payload?.[0]?.payload as (typeof candles)[number] | undefined;
            return active && month ? <BalanceTooltip title={month.label} values={[
              ["Open", formatAmount(month.open)], ["High", formatAmount(month.high)],
              ["Low", formatAmount(month.low)], ["Close", formatAmount(month.close)],
            ]} /> : null;
          }} />
        </BarChart>
      );
    }
  }

  return (
    <>
      <p className="mt-2 text-sm text-slate-600">{description}</p>
      {chart ? (
        <div className={`mt-3 w-full ${heightClass}`}>
          <ResponsiveContainer width="100%" height="100%" minWidth={0}>{chart}</ResponsiveContainer>
        </div>
      ) : <p className="mt-3 text-sm text-slate-600">{emptyMessage}</p>}
    </>
  );
}
