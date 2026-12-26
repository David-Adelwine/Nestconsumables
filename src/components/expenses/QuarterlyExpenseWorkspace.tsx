"use client";

import { awaitsNestLead, countsTowardSpend, isFuelExpense } from "@/lib/expenses/expense-status";
import { FormEvent, useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { EvidencePhoto, ExpenseEvidenceReview } from "./ExpenseEvidenceReview";
import { MonthlySpendChart } from "./MonthlySpendChart";
import { FinanceSpendComparisons } from "./FinanceSpendComparisons";
import { WorkbookCostAnalysis } from "./WorkbookCostAnalysis";
import { workbookCostMonth, type WorkbookCost } from "@/lib/expenses/workbook-costs";

type WorkspaceMode = "planning" | "finance" | "analysis";
type TabName = "overview" | "plan" | "entries" | "budgets" | "fuel" | "catalog";
type Row = Record<string, any>;

type WorkbookFinance = {
  historicalNestIds: number[];
  entries: WorkbookCost[];
};

type WorkspaceData = {
  workbookFinance: WorkbookFinance | null;
  workbookReportingAvailable: boolean | null;
  workbookPlannedCosts: WorkbookCost[];
  countries: Array<Row | string>;
  country: string;
  currencyCode: string;
  nests: Array<Row | string | number>;
  cycles: Row[];
  selectedCycle: Row | null;
  allocations: Row[];
  allocationBuckets: Row[];
  monthlyAllocations: Row[];
  budgetLines: Row[];
  planLines: Row[];
  planLineQuotes: Row[];
  entries: Row[];
  historyEntries: Row[];
  historyAllocations: Row[];
  historyFuelPlans: Row[];
  fuelPlans: Row[];
  items: Row[];
  vendors: Row[];
  glCodes: Row[];
  fuelAssets: Row[];
  quotes: Row[];
  countryComparison: Row[];
  evidenceStorageReady?: boolean;
  permissions: {
    canManageCountry?: boolean;
    canRecordNestIds?: string[];
  };
};

const EMPTY_DATA: WorkspaceData = {
  workbookFinance: null,
  workbookReportingAvailable: null,
  workbookPlannedCosts: [],
  countries: [],
  country: "",
  currencyCode: "",
  nests: [],
  cycles: [],
  selectedCycle: null,
  allocations: [],
  allocationBuckets: [],
  monthlyAllocations: [],
  budgetLines: [],
  planLines: [],
  planLineQuotes: [],
  entries: [],
  historyEntries: [],
  historyAllocations: [],
  historyFuelPlans: [],
  fuelPlans: [],
  items: [],
  vendors: [],
  glCodes: [],
  fuelAssets: [],
  quotes: [],
  countryComparison: [],
  evidenceStorageReady: true,
  permissions: {},
};

const tabs: { id: TabName; label: string }[] = [
  { id: "overview", label: "Overview" },
  { id: "plan", label: "Quarter plan" },
  { id: "entries", label: "Activities & expenses" },
  { id: "budgets", label: "Budget lines" },
  { id: "fuel", label: "Fuel" },
  { id: "catalog", label: "Country catalogs" },
];

function text(value: unknown, fallback = "—") {
  if (value === null || value === undefined || value === "") return fallback;
  return String(value);
}

function money(value: unknown, currency = "") {
  const amount = Number(value ?? 0);
  return `${currency ? `${currency} ` : ""}${new Intl.NumberFormat(undefined, {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }).format(Number.isFinite(amount) ? amount : 0)}`;
}

function numberValue(value: unknown) {
  const result = Number(value ?? 0);
  return Number.isFinite(result) ? result : 0;
}

function getCountryValue(item: Row | string) {
  if (typeof item === "string") return item;

  return (
    item.country_code ??
    item.country ??
    item.code ??
    item.name ??
    null
  );
}

const financeCountryNames = new Intl.DisplayNames(["en"], { type: "region" });

function getCountryLabel(item: Row | string, value: string) {
  if (typeof item === "string") return item;

  return item.country_name ?? item.name ?? value;
}

function getNestId(nest: Row | string | number | null | undefined) {
  if (nest === null || nest === undefined) return null;
  if (typeof nest === "string" || typeof nest === "number") return nest;

  return nest.nest_id ?? nest.nestId ?? nest.id ?? null;
}

function getNestLabel(nest: Row | string | number) {
  if (typeof nest === "string" || typeof nest === "number") {
    return String(nest);
  }

  return nest.nest_name ?? nest.nestName ?? nest.name ?? nest.label ?? "Nest";
}

function statusLabel(value: unknown) {
  return text(value, "draft").replaceAll("_", " ");
}

function cx(...values: Array<string | false | null | undefined>) {
  return values.filter(Boolean).join(" ");
}

function Card({
  title,
  value,
  detail,
  accent = "violet",
}: {
  title: string;
  value: string;
  detail?: string;
  accent?: "violet" | "blue" | "emerald" | "amber";
}) {
  const accents = {
    violet: "bg-violet-50 text-violet-800 ring-violet-100",
    blue: "bg-blue-50 text-blue-800 ring-blue-100",
    emerald: "bg-emerald-50 text-emerald-800 ring-emerald-100",
    amber: "bg-amber-50 text-amber-800 ring-amber-100",
  };

  return (
    <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
      <p className="text-sm font-semibold text-slate-500">{title}</p>
      <p className="mt-2 text-2xl font-bold tracking-tight text-slate-950">
        {value}
      </p>
      {detail && (
        <p className="mt-1 text-xs leading-5 text-slate-500">{detail}</p>
      )}
      <span
        className={cx(
          "mt-4 inline-flex h-1.5 w-12 rounded-full ring-4",
          accents[accent],
        )}
      />
    </div>
  );
}

function Field({
  label,
  children,
  hint,
  className,
}: {
  label: string;
  children: React.ReactNode;
  hint?: string;
  className?: string;
}) {
  return (
    <label className={cx("block", className)}>
      <span className="mb-1.5 block text-sm font-semibold text-slate-700">
        {label}
      </span>
      {children}
      {hint && <span className="mt-1 block text-xs text-slate-500">{hint}</span>}
    </label>
  );
}

function FuelReceiptFields() {
  const [receiptPreview, setReceiptPreview] = useState<string | null>(null);
  const [pumpPreview, setPumpPreview] = useState<string | null>(null);

  useEffect(() => () => {
    if (receiptPreview) URL.revokeObjectURL(receiptPreview);
  }, [receiptPreview]);
  useEffect(() => () => {
    if (pumpPreview) URL.revokeObjectURL(pumpPreview);
  }, [pumpPreview]);

  return (
    <>
      <div>
        <Field label="Fuel receipt photo" hint="Include the full receipt. The app reads the receipt number and final total when you submit. JPEG, PNG, or WebP, up to 2 MB.">
          <input
            className={inputClass}
            type="file"
            name="receipt_photo"
            accept="image/jpeg,image/png,image/webp"
            capture="environment"
            onChange={(event) => {
              const file = event.currentTarget.files?.[0];
              setReceiptPreview(file ? URL.createObjectURL(file) : null);
            }}
            required
          />
        </Field>
        {receiptPreview && <div className="mt-2"><EvidencePhoto label="Receipt photo preview" url={receiptPreview} /></div>}
      </div>
      <div>
        <Field label="Fuel pump reading photo" hint="Show the pump display. JPEG, PNG, or WebP, up to 2 MB.">
          <input
            className={inputClass}
            type="file"
            name="pump_reading_photo"
            accept="image/jpeg,image/png,image/webp"
            capture="environment"
            onChange={(event) => {
              const file = event.currentTarget.files?.[0];
              setPumpPreview(file ? URL.createObjectURL(file) : null);
            }}
            required
          />
        </Field>
        {pumpPreview && <div className="mt-2"><EvidencePhoto label="Pump reading photo preview" url={pumpPreview} /></div>}
      </div>
    </>
  );
}

function ExpenseEvidence({ entry, currency }: { entry: Row; currency: string }) {
  return (
    <ExpenseEvidenceReview
      receiptNumber={entry.receipt_number}
      receiptTotal={entry.receipt_total == null ? null : money(entry.receipt_total, currency)}
      receiptUrl={entry.receipt_photo_url}
      pumpUrl={entry.pump_reading_photo_url}
    />
  );
}

function EvidenceMigrationNotice() {
  return (
    <div role="status" className="mb-5 rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm leading-6 text-amber-950">
      Expense data loaded, but fuel photo uploads are unavailable until the Supabase migration <strong>202612140001_generator_fuel_evidence.sql</strong> is applied. An administrator can run it in the Supabase SQL Editor.
    </div>
  );
}

const inputClass =
  "min-h-11 w-full rounded-xl border border-slate-300 bg-white px-3.5 py-2.5 text-sm text-slate-900 shadow-sm outline-none transition placeholder:text-slate-400 hover:border-slate-400 focus:border-violet-500 focus:ring-4 focus:ring-violet-500/15";

const selectClass = `${inputClass} cursor-pointer`;

const buttonPrimary =
  "inline-flex min-h-11 items-center justify-center rounded-xl bg-violet-700 px-4 py-2.5 text-sm font-bold text-white shadow-sm transition hover:bg-violet-800 focus:outline-none focus:ring-4 focus:ring-violet-600/20 disabled:cursor-not-allowed disabled:opacity-50";

const buttonSecondary =
  "inline-flex min-h-10 items-center justify-center rounded-xl border border-slate-300 bg-white px-3.5 py-2 text-sm font-semibold text-slate-700 shadow-sm transition hover:border-violet-300 hover:bg-violet-50 hover:text-violet-800 focus:outline-none focus:ring-4 focus:ring-violet-600/15 disabled:cursor-not-allowed disabled:opacity-50";

function SectionHeading({
  eyebrow,
  title,
  description,
  action,
}: {
  eyebrow?: string;
  title: string;
  description?: string;
  action?: React.ReactNode;
}) {
  return (
    <div className="mb-5 flex flex-wrap items-end justify-between gap-3">
      <div>
        {eyebrow && (
          <p className="text-xs font-bold uppercase tracking-[0.15em] text-violet-700">
            {eyebrow}
          </p>
        )}
        <h2 className="mt-1 text-xl font-bold tracking-tight text-slate-950">
          {title}
        </h2>
        {description && (
          <p className="mt-1 max-w-3xl text-sm leading-6 text-slate-500">
            {description}
          </p>
        )}
      </div>
      {action}
    </div>
  );
}

function EmptyState({ children }: { children: React.ReactNode }) {
  return (
    <div className="rounded-2xl border border-dashed border-slate-300 bg-slate-50 px-5 py-10 text-center text-sm text-slate-500">
      {children}
    </div>
  );
}

function StatusPill({ status }: { status: unknown }) {
  const normalized = String(status ?? "draft").toLowerCase();
  const style =
    normalized === "approved" || normalized === "open"
      ? "bg-emerald-50 text-emerald-800 ring-emerald-200"
      : normalized === "rejected" || normalized === "closed"
        ? "bg-slate-100 text-slate-600 ring-slate-200"
        : normalized === "in_review"
          ? "bg-amber-50 text-amber-800 ring-amber-200"
          : "bg-violet-50 text-violet-800 ring-violet-200";

  return (
    <span
      className={cx(
        "inline-flex rounded-full px-2.5 py-1 text-xs font-bold capitalize ring-1 ring-inset",
        style,
      )}
    >
      {statusLabel(status)}
    </span>
  );
}

function TableWrap({ children }: { children: React.ReactNode }) {
  return (
    <div className="overflow-x-auto rounded-2xl border border-slate-200">
      {children}
    </div>
  );
}

function Th({ children }: { children: React.ReactNode }) {
  return (
    <th className="whitespace-nowrap bg-slate-50 px-4 py-3 text-left text-xs font-bold uppercase tracking-wide text-slate-500">
      {children}
    </th>
  );
}

function Td({
  children,
  className,
}: {
  children: React.ReactNode;
  className?: string;
}) {
  return (
    <td
      className={cx(
        "border-t border-slate-100 px-4 py-3 align-top text-sm text-slate-700",
        className,
      )}
    >
      {children}
    </td>
  );
}

export function QuarterlyExpenseWorkspace({
  mode = "planning",
  initialCycleId = "",
  initialCountry = "",
  initialAnalysisNestId = "",
  workspaceOnly = false,
}: {
  mode?: WorkspaceMode;
  initialCycleId?: string;
  initialCountry?: string;
  initialAnalysisNestId?: string;
  workspaceOnly?: boolean;
}) {
  const router = useRouter();
  const [useWorkbookHistory, setUseWorkbookHistory] = useState(true);
  const [workbookSpendKind, setWorkbookSpendKind] = useState("all");
  const [data, setData] = useState<WorkspaceData>(EMPTY_DATA);
  const [country, setCountry] = useState(initialCountry);
  const [cycleId, setCycleId] = useState(initialCycleId);
  const [activeTab, setActiveTab] = useState<TabName>("overview");
  const [loading, setLoading] = useState(true);
  const [analysisReloadCount, setAnalysisReloadCount] = useState(0);
  const [saving, setSaving] = useState(false);
  const [errorMessage, setErrorMessage] = useState("");
  const [successMessage, setSuccessMessage] = useState("");
  const [planLineDraft, setPlanLineDraft] = useState<Row | null>(null);
  const [expenseDraft, setExpenseDraft] = useState({
    nestId: "",
    allocationId: "",
    fuelAssetId: "",
    expenseDate: "",
    amount: "",
    quantity: "1",
    unitCost: "",
  });
  const [selectedSpendMonth, setSelectedSpendMonth] = useState("quarter");
  const [monthlyControlNestChoice, setMonthlyControlNestChoice] = useState(mode === "analysis" ? initialAnalysisNestId || "all" : "");
  const [comparisonNestIds, setComparisonNestIds] = useState<string[] | null>(null);
  const monthlySpendDetailsRef = useRef<HTMLDetailsElement>(null);
  const [monthlyControlCategoryChoice, setMonthlyControlCategoryChoice] = useState("all");
  const [allocationMonthView, setAllocationMonthView] = useState("quarter");
  const [allocationCategoryChoice, setAllocationCategoryChoice] = useState("all");
  const [financeSpendCategoryFilter, setFinanceSpendCategoryFilter] = useState("all");
  const [allocationNestChoice, setAllocationNestChoice] = useState("");
  const [showCustomAllocationForm, setShowCustomAllocationForm] = useState(false);
  const [customAllocationName, setCustomAllocationName] = useState("");

  const isFinance = mode === "finance";
  const isAnalysis = mode === "analysis";
  const canManage = Boolean(data.permissions.canManageCountry);
  const canRecordNestIds = data.permissions.canRecordNestIds ?? [];

  const selectedCycle =
    data.cycles.find((cycle) => String(cycle.cycle_id) === cycleId) ??
    data.selectedCycle ??
    null;
  const allocationNestId = data.nests.some(
    (nest) => String(getNestId(nest)) === allocationNestChoice,
  )
    ? allocationNestChoice
    : "";
  const selectedAllocationNest = data.nests.find(
    (nest) => String(getNestId(nest)) === allocationNestId,
  );
  const quarterMonths = useMemo(() => {
    if (!selectedCycle) return [] as Array<{ value: string; label: string }>;
    const firstMonth = (Number(selectedCycle.quarter) - 1) * 3;
    return [0, 1, 2].map((offset) => {
      const date = new Date(Date.UTC(Number(selectedCycle.fiscal_year), firstMonth + offset, 1));
      return {
        value: date.toISOString().slice(0, 10),
        label: new Intl.DateTimeFormat(undefined, { month: "long", year: "numeric", timeZone: "UTC" }).format(date),
      };
    });
  }, [selectedCycle]);
  const activeSpendPeriod = selectedSpendMonth === "quarter" || (isAnalysis && selectedSpendMonth === "unspecified") || quarterMonths.some((month) => month.value === selectedSpendMonth)
    ? selectedSpendMonth
    : "quarter";
  const nestChoiceAvailable = data.nests.some((nest) => String(getNestId(nest)) === monthlyControlNestChoice);
  const monthlyControlNestId = isAnalysis && data.nests.length === 1
    ? String(getNestId(data.nests[0]))
    : nestChoiceAvailable || monthlyControlNestChoice === "all" || isAnalysis
      ? (nestChoiceAvailable ? monthlyControlNestChoice : "all")
      : "";
  const activeAllocationMonthView = allocationMonthView === "quarter" || quarterMonths.some((month) => month.value === allocationMonthView)
    ? allocationMonthView
    : "quarter";
  const allocationVisibleMonths = activeAllocationMonthView === "quarter"
    ? quarterMonths
    : quarterMonths.filter((month) => month.value === activeAllocationMonthView);
  const quarterGroups = useMemo(() => {
    const groups = new Map<string, Row[]>();
    for (const cycle of data.cycles) {
      const year = String(cycle.fiscal_year ?? "Other");
      groups.set(year, [...(groups.get(year) ?? []), cycle]);
    }
    return [...groups.entries()].sort(
      ([yearA], [yearB]) => Number(yearB) - Number(yearA),
    );
  }, [data.cycles]);
  const canEditCycle = selectedCycle?.status === "open";
  const canEditPlanLine = (line: Row) =>
    canManage ||
    (line.nest_id != null &&
      canRecordNestIds.includes(String(line.nest_id)));

  const requestUrl = useMemo(() => {
    const params = new URLSearchParams();
    if (country) params.set("country", country);
    if (cycleId) params.set("cycleId", cycleId);
    if (isAnalysis) params.set("analytics", "1");
    if (mode === "planning" && !workspaceOnly) params.set("directory", "1");
    const query = params.toString();
    return `/api/expenses/quarterly${query ? `?${query}` : ""}`;
  }, [country, cycleId, isAnalysis, mode, workspaceOnly]);

  const loadData = useCallback(async (signal?: AbortSignal) => {
    setLoading(true);
    setErrorMessage("");

    try {
      const response = await fetch(requestUrl, { cache: "no-store", signal });
      const body = await response.json();

      if (!response.ok) {
        throw new Error(body.error || "Unable to load quarterly expense data.");
      }

      if (signal?.aborted) return;
      const next = { ...EMPTY_DATA, ...body } as WorkspaceData;
      setData(next);

      if (!isAnalysis && !country && next.country) setCountry(next.country);

      if (
        !cycleId &&
        next.selectedCycle?.cycle_id &&
        (workspaceOnly || mode === "finance")
      ) {
        setCycleId(String(next.selectedCycle.cycle_id));
      }
    } catch (error) {
      if (signal?.aborted) return;
      setErrorMessage(
        error instanceof Error
          ? error.message
          : "Unable to load quarterly expense data.",
      );
    } finally {
      if (!signal?.aborted) setLoading(false);
    }
  }, [requestUrl, country, cycleId, isAnalysis, mode, workspaceOnly]);

  useEffect(() => {
    const controller = new AbortController();
    void loadData(controller.signal);
    return () => controller.abort();
  }, [loadData, analysisReloadCount]);

  async function submitAction(
    action: string,
    values: Record<string, unknown>,
    options?: { quiet?: boolean },
  ) {
    const editableActions = new Set([
      "save_fx_rate",
      "save_allocation_bucket",
      "delete_allocation_bucket",
      "save_budget_line",
      "save_plan_line",
      "delete_plan_line",
      "add_expense",
      "add_fuel_asset",
      "save_fuel_plan",
      "record_fuel_actual",
    ]);

    if (editableActions.has(action) && selectedCycle?.status !== "open") {
      setErrorMessage("This quarter is view-only. Open quarters can be edited.");
      return null;
    }
    if (
      action === "review_expense" &&
      !["open", "in_review"].includes(String(selectedCycle?.status))
    ) {
      setErrorMessage("Expense reviews are available while work is open.");
      return null;
    }
    if (
      action === "add_expense" &&
      data.evidenceStorageReady === false &&
      data.allocationBuckets.some((bucket) =>
        String(bucket.allocation_id) === String(values.allocationId ?? values.allocation_id) &&
        ["fuel_generator", "fuel_vehicle"].includes(String(bucket.allocation_type)),
      )
    ) {
      setErrorMessage("Fuel photo evidence is not ready in the database yet. Ask an administrator to run migration 202612140001_generator_fuel_evidence.sql, then refresh this page.");
      return null;
    }

    setSaving(true);
    setErrorMessage("");
    if (!options?.quiet) setSuccessMessage("");

    try {
      const submitFiles = action === "add_expense";
      let requestBody: BodyInit;
      if (submitFiles) {
        const formData = new FormData();
        for (const [key, value] of Object.entries({
          action,
          country,
          cycleId: cycleId || selectedCycle?.cycle_id || null,
          ...values,
        })) {
          if (value === null || value === undefined) continue;
          if (typeof File !== "undefined" && value instanceof File) {
            if (value.size > 0) formData.append(key, value);
          } else if (typeof value === "string") {
            formData.append(key, value);
          } else {
            formData.append(key, JSON.stringify(value));
          }
        }
        requestBody = formData;
      } else {
        requestBody = JSON.stringify({
          action,
          country,
          cycleId: cycleId || selectedCycle?.cycle_id || null,
          ...values,
        });
      }

      const response = await fetch("/api/expenses/quarterly", {
        method: "POST",
        ...(submitFiles ? {} : { headers: { "Content-Type": "application/json" } }),
        body: requestBody,
      });

      const body = await response.json();

      if (!response.ok) {
        throw new Error(body.error || "Unable to save quarterly expense data.");
      }

      if (!options?.quiet) setSuccessMessage("Saved successfully.");
      await loadData();
      return body;
    } catch (error) {
      setErrorMessage(
        error instanceof Error
          ? error.message
          : "Unable to save quarterly expense data.",
      );
      return null;
    } finally {
      setSaving(false);
    }
  }

  function handleForm(
    action: string,
    readValues: (form: HTMLFormElement) => Record<string, unknown>,
    success = "Saved successfully.",
  ) {
    return async (event: FormEvent<HTMLFormElement>) => {
      event.preventDefault();
      const form = event.currentTarget;
      const values = readValues(form);
      const result = await submitAction(action, values, { quiet: true });

      if (result) {
        form.reset();
        if (action === "save_allocation_bucket" && !values.allocationId) {
          setShowCustomAllocationForm(false);
          setCustomAllocationName("");
        }

        if (action === "create_cycle" && result.cycle?.cycle_id) {
          const newCycleId = String(result.cycle.cycle_id);
          const seeded = result.cycle.seeded ?? {};
          const seededTotal = [
            seeded.allocations,
            seeded.plan_lines,
            seeded.budget_lines,
            seeded.fuel_plans,
          ].reduce((sum: number, value: unknown) => sum + numberValue(value), 0);
          setSuccessMessage(`Quarter workspace created with ${seededTotal} starter rows. Opening it now…`);
          router.push(`/expenses/quarterly/${encodeURIComponent(newCycleId)}`);
        } else {
          if (action === "add_expense") {
            setExpenseDraft({
              nestId: "",
              allocationId: "",
              fuelAssetId: "",
              expenseDate: "",
              amount: "",
              quantity: "1",
              unitCost: "",
            });
          }
          if (action === "save_plan_line") setPlanLineDraft(null);
          setSuccessMessage(result.awaitsNestLead ? "Fuel submitted to the assigned nest lead for approval." : success);
          if (result.quoteWarning) setErrorMessage("The submission was saved, but its vendor quotes could not be saved.");
        }
      }
    };
  }

  const currency = selectedCycle?.currency_code || data.currencyCode || "";
  const cycleEntries = data.entries ?? [];
  const currentAllocations = data.allocations ?? [];
  const currentBudgetLines = data.budgetLines ?? [];

  const monthlyNestBuckets = data.allocationBuckets
    .filter((bucket) => monthlyControlNestId === "all" || String(bucket.nest_id) === monthlyControlNestId);
  const monthlyCategoryOptions = [...new Set(monthlyNestBuckets.map((bucket) => text(bucket.allocation_name, "Budget category")))]
    .sort((a, b) => a.localeCompare(b));
  const activeMonthlyCategory = monthlyCategoryOptions.includes(monthlyControlCategoryChoice)
    ? monthlyControlCategoryChoice
    : "all";
  const monthlySpendBuckets = monthlyNestBuckets.filter(
    (bucket) => activeMonthlyCategory === "all" || text(bucket.allocation_name, "Budget category") === activeMonthlyCategory,
  );
  const quarterMonthKeys = new Set(quarterMonths.map((month) => month.value.slice(0, 7)));
  const historicalNestIds = new Set(data.workbookFinance?.historicalNestIds.map(String));
  const workbookEntries = isAnalysis ? data.workbookFinance?.entries ?? [] : [];
  const hasWorkbookCosts = workbookEntries.length > 0 || data.workbookPlannedCosts.length > 0;
  const useHistoricalBasis = useWorkbookHistory && historicalNestIds.size > 0;
  const workbookExpenses = workbookEntries.filter((entry) =>
    entry.basis !== "committed" && (entry.basis !== "historical" || useHistoricalBasis)
    && (workbookSpendKind === "all" || workbookSpendKind === entry.kind),
  );
  const allocationNames = new Map(data.allocationBuckets.map((bucket) => [String(bucket.allocation_id), bucket.allocation_name]));
  const monthlyEntries = cycleEntries.flatMap((entry) => {
    if (isAnalysis && (workbookSpendKind !== "all" || (useHistoricalBasis && historicalNestIds.has(String(entry.nest_id))))) return [];
    const day = String(entry.expense_date ?? entry.created_at ?? "").slice(0, 10);
    const month = day.slice(0, 7);
    if (!quarterMonthKeys.has(month) || !countsTowardSpend(entry)) return [];

    const allocationId = String(entry.allocation_id ?? "");
    const category = (isFuelExpense(entry) && allocationNames.get(allocationId)) ||
      entry.summary_group || entry.category || entry.expense_type || entry.gl_code;
    return [{
      month,
      day,
      allocationId,
      nestId: String(entry.nest_id ?? ""),
      category: text(category, "Unassigned"),
      amount: numberValue(entry.actual_amount ?? entry.amount ?? entry.total_cost),
    }];
  });
  for (const entry of workbookExpenses) {
    const day = entry.expense_date ?? "";
    monthlyEntries.push({
      month: day ? day.slice(0, 7) : "unspecified",
      day,
      allocationId: entry.allocation_id ?? "",
      nestId: String(entry.nest_id),
      category: entry.category,
      amount: numberValue(entry.amount),
    });
  }
  const scopeIncludesNest = (nestId: string) => monthlyControlNestId === "all" || monthlyControlNestId === nestId;
  const scopedWorkbookCosts = isAnalysis
    ? [...data.workbookPlannedCosts, ...workbookEntries].filter((entry) =>
        scopeIncludesNest(String(entry.nest_id)) && (entry.basis !== "historical" || useHistoricalBasis)
        && (workbookSpendKind === "all" || workbookSpendKind === entry.kind),
      )
    : [];
  const hasUnspecifiedCosts = scopedWorkbookCosts.some((cost) => workbookCostMonth(cost.expense_date) === "unspecified");
  const chartMonths = hasUnspecifiedCosts || monthlyEntries.some((entry) => entry.month === "unspecified" && scopeIncludesNest(entry.nestId))
    ? [...quarterMonths, { value: "unspecified", label: "Month unspecified" }]
    : quarterMonths;
  const monthlySpendByBucket = monthlySpendBuckets.map((bucket) => {
    const allocationId = String(bucket.allocation_id);
    const allocations = data.monthlyAllocations.filter((row) => String(row.allocation_id) === allocationId);
    const entries = monthlyEntries.filter((entry) => entry.allocationId === allocationId);

    return {
      key: allocationId,
      name: text(bucket.allocation_name, "Budget category"),
      nestId: String(bucket.nest_id),
      months: chartMonths.map((month) => {
        const matchingAllocations = allocations.filter((row) => String(row.month_start).slice(0, 10) === month.value);
        const matchingEntries = entries.filter((entry) => entry.month === (month.value === "unspecified" ? month.value : month.value.slice(0, 7)));
        return {
          month: month.value,
          amount: matchingAllocations.reduce((sum, row) => sum + numberValue(row.allocated_amount), 0),
          allocationCount: matchingAllocations.length,
          committed: matchingEntries.reduce((sum, entry) => sum + entry.amount, 0),
          entryCount: matchingEntries.length,
          expensesByDay: matchingEntries.filter(({ day }) => day).map(({ day, amount }) => ({ day, amount })),
        };
      }),
    };
  });
  const monthlySpendRows = monthlySpendByBucket.map(({ months, ...bucket }) => {
    const selectedMonths = activeSpendPeriod === "quarter"
      ? months
      : months.filter((month) => month.month === activeSpendPeriod);
    const amount = selectedMonths.reduce((sum, month) => sum + month.amount, 0);
    const committed = selectedMonths.reduce((sum, month) => sum + month.committed, 0);

    return {
      ...bucket,
      amount,
      committed,
      balance: amount > 0 ? amount - committed : 0,
      hasAllocation: amount > 0,
      utilization: amount > 0 ? (committed / amount) * 100 : 0,
      entryCount: selectedMonths.reduce((sum, month) => sum + month.entryCount, 0),
    };
  });
  const monthlySpendChartData = chartMonths.map((month, index) => {
    const entries = isAnalysis && activeMonthlyCategory === "all"
      ? monthlyEntries.filter((entry) => scopeIncludesNest(entry.nestId) && entry.month === (month.value === "unspecified" ? month.value : month.value.slice(0, 7)))
      : null;
    const bucketMonths = monthlySpendByBucket.map((bucket) => bucket.months[index]);
    return {
      ...month,
      allocation: bucketMonths.some((row) => row.allocationCount > 0)
        ? bucketMonths.reduce((sum, row) => sum + row.amount, 0)
        : null,
      expensesByDay: entries ? entries.filter(({ day }) => day).map(({ day, amount }) => ({ day, amount })) : bucketMonths.flatMap((row) => row.expensesByDay),
      expenses: entries ? (entries.length ? entries.reduce((sum, entry) => sum + entry.amount, 0) : null) : bucketMonths.some((row) => row.entryCount > 0)
        ? bucketMonths.reduce((sum, row) => sum + row.committed, 0)
        : null,
    };
  });
  const knownAllocationIds = new Set(data.allocationBuckets.map((bucket) => String(bucket.allocation_id)));
  const visibleNestIds = new Set(data.nests.map((nest) => String(getNestId(nest))));
  const unmatchedMonthlyEntries = activeMonthlyCategory === "all"
    ? monthlyEntries.filter((entry) =>
        !knownAllocationIds.has(entry.allocationId) &&
        (monthlyControlNestId === "all" ? visibleNestIds.has(entry.nestId) : entry.nestId === monthlyControlNestId) &&
        (activeSpendPeriod === "quarter" || entry.month === (activeSpendPeriod === "unspecified" ? "unspecified" : activeSpendPeriod.slice(0, 7))),
      )
    : [];
  const monthlyNestAllocation = monthlySpendRows.reduce(
    (sum, row) => sum + row.amount,
    0,
  );
  const monthlyNestCommitted = monthlySpendRows.reduce(
    (sum, row) => sum + row.committed,
    0,
  );
  const unmatchedSpend = isAnalysis ? unmatchedMonthlyEntries.reduce((sum, entry) => sum + entry.amount, 0) : 0;
  const monthlyNestSpent = monthlyNestCommitted + unmatchedSpend;
  const workbookPeriod = activeSpendPeriod === "unspecified" ? activeSpendPeriod : activeSpendPeriod.slice(0, 7);
  const workbookCostsForPeriod = activeSpendPeriod === "quarter"
    ? scopedWorkbookCosts
    : scopedWorkbookCosts.filter((cost) => workbookCostMonth(cost.expense_date) === workbookPeriod);
  const workbookCategories = new Map(data.allocationBuckets.map((bucket) => [String(bucket.allocation_id), text(bucket.allocation_name)]));
  const monthlyNestBalance = monthlyNestAllocation - monthlyNestSpent;
  const monthlySpendPeriodLabel = activeSpendPeriod === "quarter"
    ? "Full quarter"
    : chartMonths.find((month) => month.value === activeSpendPeriod)?.label ?? "Selected month";

  const summary = useMemo(() => {
    const allocated = currentAllocations.reduce(
      (sum, allocation) => sum + numberValue(allocation.allocation_amount),
      0,
    );

    const spent = cycleEntries
      .filter(countsTowardSpend)
      .reduce(
        (sum, entry) =>
          sum +
          numberValue(entry.actual_amount ?? entry.amount ?? entry.total_cost),
        0,
      );

    const fuelForecast = (data.fuelPlans ?? []).reduce((sum, plan) => {
      return sum + numberValue(plan.quarterly_cost ?? plan.estimated_quarterly_cost);
    }, 0);

    const remaining = allocated - spent;

    return { allocated, spent, fuelForecast, remaining };
  }, [currentAllocations, cycleEntries, data.fuelPlans]);

  const entriesByGroup = useMemo(() => {
    const groups = new Map<string, number>();

    for (const entry of cycleEntries) {
      if (!countsTowardSpend(entry)) continue;

      const group = text(
        entry.summary_group || entry.category || entry.gl_code,
        "Uncategorised",
      );

      groups.set(
        group,
        (groups.get(group) ?? 0) +
          numberValue(entry.actual_amount ?? entry.amount ?? entry.total_cost),
      );
    }

    return Array.from(groups.entries()).sort((a, b) => b[1] - a[1]);
  }, [cycleEntries]);

  type BudgetVarianceRow = Row & {
    spent: number;
    variance: number;
  };

  const budgetVarianceRows = useMemo<BudgetVarianceRow[]>(() => {
    return currentBudgetLines.map((line): BudgetVarianceRow => {
      const spent = cycleEntries
        .filter((entry) => {
          if (
            line.nest_id !== null &&
            line.nest_id !== undefined &&
            String(line.nest_id) !== String(entry.nest_id)
          ) {
            return false;
          }
          if (line.gl_code && entry.gl_code) {
            return String(line.gl_code) === String(entry.gl_code);
          }

          const lineGroup = line.summary_group || line.category;
          const entryGroup = entry.summary_group || entry.category;

          return Boolean(
            lineGroup && entryGroup && lineGroup === entryGroup,
          );
        })
        .filter(countsTowardSpend)
        .reduce(
          (sum, entry) =>
            sum +
            numberValue(
              entry.actual_amount ?? entry.amount ?? entry.total_cost,
            ),
          0,
        );

      const budget = numberValue(line.budget_amount);

      return {
        ...line,
        spent,
        variance: budget - spent,
      };
    });
  }, [currentBudgetLines, cycleEntries]);

  const quarterSpendingRows = useMemo(() => {
    const rows = new Map<string, { category: string; total: number; entries: Row[] }>();

    for (const entry of cycleEntries) {
      if (!countsTowardSpend(entry)) continue;
      const bucket = data.allocationBuckets.find(
        (item) => String(item.allocation_id) === String(entry.allocation_id),
      );
      const category = bucket
        ? text(bucket.allocation_name, "Uncategorised")
        : text(entry.summary_group || entry.category || entry.expense_type || entry.gl_code, "Uncategorised");
      const amount = numberValue(entry.actual_amount ?? entry.amount ?? entry.total_cost);
      const row = rows.get(category) ?? { category, total: 0, entries: [] };
      row.total += amount;
      row.entries.push(entry);
      rows.set(category, row);
    }

    return [...rows.values()].sort((a, b) => b.total - a.total || a.category.localeCompare(b.category));
  }, [cycleEntries, data.allocationBuckets]);
  const financeSpendCategories = quarterSpendingRows.map((row) => row.category);
  const activeFinanceSpendCategory = financeSpendCategoryFilter === "all" || financeSpendCategories.includes(financeSpendCategoryFilter)
    ? financeSpendCategoryFilter
    : "all";
  const filteredQuarterSpendingRows = quarterSpendingRows.filter(
    (row) => activeFinanceSpendCategory === "all" || row.category === activeFinanceSpendCategory,
  );
  const filteredQuarterSpendTotal = filteredQuarterSpendingRows.reduce((sum, row) => sum + row.total, 0);
  const filteredQuarterExpenseCount = filteredQuarterSpendingRows.reduce((sum, row) => sum + row.entries.length, 0);

  function nestName(nestId: unknown) {
    const nest = data.nests.find(
      (item) => String(getNestId(item)) === String(nestId),
    );

    return nest ? getNestLabel(nest) : text(nestId);
  }

  function activityCostForNest(nestId: unknown) {
    return cycleEntries
      .filter(
        (entry) =>
          String(entry.nest_id) === String(nestId) &&
          countsTowardSpend(entry),
      )
      .reduce(
        (sum, entry) =>
          sum +
          numberValue(entry.actual_amount ?? entry.amount ?? entry.total_cost),
        0,
      );
  }

  const previewQuantity = Number(expenseDraft.quantity || 0);
  const previewUnitCost = Number(expenseDraft.unitCost || 0);
  const previewAmount =
    expenseDraft.amount.trim() !== ""
      ? Number(expenseDraft.amount)
      : previewQuantity * previewUnitCost;
  const previewBucket = data.allocationBuckets.find((bucket) => String(bucket.allocation_id) === expenseDraft.allocationId);
  const expenseFuelAssetType = previewBucket?.allocation_type === "fuel_generator"
    ? "generator"
    : previewBucket?.allocation_type === "fuel_vehicle"
      ? "vehicle"
      : null;
  const availableExpenseFuelAssets = expenseFuelAssetType
    ? data.fuelAssets.filter((asset) =>
        asset.is_active !== false &&
        asset.asset_type === expenseFuelAssetType &&
        (asset.nest_id == null || String(asset.nest_id) === expenseDraft.nestId),
      )
    : [];
  const previewMonth = expenseDraft.expenseDate.slice(0, 7);
  const previewAllocated = numberValue(data.monthlyAllocations.find((row) => String(row.allocation_id) === expenseDraft.allocationId && String(row.month_start).slice(0, 7) === previewMonth)?.allocated_amount);
  const previewCommitted = expenseDraft.allocationId
    ? cycleEntries.filter((entry) => String(entry.allocation_id) === expenseDraft.allocationId && String(entry.expense_date ?? entry.created_at ?? "").slice(0, 7) === previewMonth && countsTowardSpend(entry)).reduce((sum, entry) => sum + numberValue(entry.actual_amount ?? entry.amount), 0)
    : 0;
  const previewRemaining = previewAllocated - previewCommitted;
  const previewAfterRequest = previewRemaining - numberValue(previewAmount);

  function quarterBrowser() {    return (
    <details className="rounded-2xl border border-slate-200 bg-white shadow-sm">
      <summary className="flex cursor-pointer list-none items-center justify-between gap-4 px-5 py-4 font-bold text-slate-900 marker:hidden">
        <span>Browse available quarters</span>
        <span className="rounded-full bg-violet-50 px-3 py-1 text-xs font-bold text-violet-800">
          {data.cycles.length} {data.cycles.length === 1 ? "quarter" : "quarters"}
        </span>
      </summary>
      <div className="border-t border-slate-100 p-4">
        {quarterGroups.length ? (
          <div className="space-y-3">
            {quarterGroups.map(([year, cycles]) => (
              <details
                key={`quarter-year-${year}`}
                className="overflow-hidden rounded-xl border border-slate-200"
              >
                <summary className="flex cursor-pointer list-none items-center justify-between bg-slate-50 px-4 py-3 text-sm font-bold text-slate-800 marker:hidden">
                  <span>Fiscal year {year}</span>
                  <span className="text-xs font-semibold text-slate-500">
                    {cycles.length} {cycles.length === 1 ? "quarter" : "quarters"}
                  </span>
                </summary>
                <div className="grid gap-2 p-3 sm:grid-cols-2 xl:grid-cols-3">
                  {cycles.map((cycle) => {
                    const isCurrent = String(cycle.cycle_id) === cycleId;
                    return (
                      <Link
                        key={`quarter-link-${String(cycle.cycle_id)}`}
                        href={`/expenses/quarterly/${encodeURIComponent(String(cycle.cycle_id))}`}
                        className={cx(
                          "flex items-center justify-between gap-3 rounded-xl border px-4 py-3 transition",
                          isCurrent
                            ? "border-violet-300 bg-violet-50 ring-1 ring-violet-200"
                            : "border-slate-200 bg-white hover:border-violet-200 hover:bg-violet-50/60",
                        )}
                      >
                        <span>
                          <span className="block font-bold text-slate-900">
                            Q{cycle.quarter} {isCurrent ? "· Current view" : ""}
                          </span>
                          <span className="mt-1 block text-xs text-slate-500">
                            Open to view this quarter’s plan and activity
                          </span>
                        </span>
                        <span className="flex shrink-0 flex-col items-end gap-2">
                          <StatusPill status={cycle.status} />
                          <span className="text-xs font-bold text-violet-800">Open →</span>
                        </span>
                      </Link>
                    );
                  })}
                </div>
              </details>
            ))}
          </div>
        ) : (
          <p className="rounded-xl bg-slate-50 px-4 py-5 text-sm text-slate-600">
            {country
              ? `No quarters have been created for ${country} yet.`
              : "Choose a country above to see its available quarters."}
          </p>
        )}
      </div>
    </details>
  );
}

function refreshButton() {
  return (
    <button
      type="button"
      className={buttonSecondary}
      onClick={() => {
        if (isAnalysis) setAnalysisReloadCount((count) => count + 1);
        else void loadData();
      }}
      disabled={loading || saving}
    >
      Refresh data
    </button>
  );
}

function analysisNestField(countryCode: string, disabled = false) {
  return (
    <Field label="Nest">
      <select
        className={selectClass}
        value={disabled ? "" : monthlyControlNestId}
        disabled={disabled}
        onChange={(event) => {
          setMonthlyControlNestChoice(event.target.value);
          setMonthlyControlCategoryChoice("all");
        }}
      >
        {(!isAnalysis || disabled) && <option value="">Select a nest</option>}
        {(!isAnalysis || data.nests.length > 1) && <option value="all">All accessible nests{isAnalysis ? "" : ` in ${countryCode}`}</option>}
        {data.nests.map((nest) => {
          const nestId = String(getNestId(nest) ?? "");
          return (
            <option key={nestId} value={nestId}>
              {isAnalysis && typeof nest === "object" && nest.code ? `${nest.code} · ` : ""}
              {getNestLabel(nest)}
            </option>
          );
        })}
      </select>
    </Field>
  );
}

function spendPeriodField(disabled = false) {
  return (
    <Field label="Period">
      <select
        className={selectClass}
        value={activeSpendPeriod}
        disabled={disabled}
        onChange={(event) => setSelectedSpendMonth(event.target.value)}
      >
        <option value="quarter">Full quarter</option>
        {chartMonths.map((month) => <option key={month.value} value={month.value}>{month.label}</option>)}
      </select>
    </Field>
  );
}

function monthlyAnalysis() {
  if (!selectedCycle) return null;
  return (
    <section className="min-w-0 rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
      <div className="mb-4">
        <SectionHeading
          eyebrow="Monthly trend"
          title={isAnalysis ? "Allocation vs. spending" : "Monthly allocation details"}
          description={isAnalysis
            ? "Select a month in the chart to open its breakdown."
            : "Filter planned allocations and recorded expenses together by nest, month, and budget category. Expand the matching details when you need the breakdown."}
        />
      </div>
      <div className={isAnalysis ? "max-w-xs" : "grid gap-3 rounded-xl border border-violet-100 bg-violet-50/50 p-4 sm:grid-cols-2 xl:grid-cols-3"}>
        {!isAnalysis && analysisNestField(country)}
        {!isAnalysis && spendPeriodField()}
        <Field label="Budget category">
          <select
            className={selectClass}
            value={activeMonthlyCategory}
            onChange={(event) => setMonthlyControlCategoryChoice(event.target.value)}
            disabled={!monthlyControlNestId}
          >
            <option value="all">All categories</option>
            {monthlyCategoryOptions.map((category) => <option key={`monthly-category-${category}`} value={category}>{category}</option>)}
          </select>
        </Field>
      </div>
      {!monthlyControlNestId ? (
        <div className="mt-4 rounded-xl border border-dashed border-slate-300 bg-slate-50 px-4 py-5 text-sm text-slate-600">
          Select a nest or all nests to see the quarter total, monthly spend, and category breakdown.
        </div>
      ) : (
        <>
          <MonthlySpendChart
            months={monthlySpendChartData}
            heightClass={isAnalysis ? "h-64 lg:h-72" : undefined}
            currency={currency}
            formatAmount={(value) => money(value, currency)}
            onSelectMonth={(month) => {
              setSelectedSpendMonth(month);
              if (monthlySpendDetailsRef.current) monthlySpendDetailsRef.current.open = true;
            }}
          />
          {unmatchedMonthlyEntries.length > 0 && (
            <p className="mt-3 text-sm text-slate-600">
              Expenses without a matching budget category for {monthlySpendPeriodLabel.toLowerCase()}:{" "}
              <strong className="text-slate-900">
                {money(unmatchedMonthlyEntries.reduce((sum, entry) => sum + entry.amount, 0), currency)}
              </strong>{" "}
              across {unmatchedMonthlyEntries.length} {unmatchedMonthlyEntries.length === 1 ? "entry" : "entries"}.
            </p>
          )}
        <details ref={monthlySpendDetailsRef} className="mt-4 overflow-hidden rounded-xl border border-slate-200 bg-white">
          <summary className="flex cursor-pointer list-none flex-wrap items-center justify-between gap-3 bg-slate-50 px-4 py-3 marker:hidden">
            <span className="min-w-0">
              <span className="font-semibold text-slate-900">{monthlyControlNestId === "all" ? `All nests · ${country || data.country}` : nestName(monthlyControlNestId)}</span>
              <span className="ml-2 text-sm text-slate-600">{monthlySpendPeriodLabel} · {text(selectedCycle.label, `Q${selectedCycle.quarter} ${selectedCycle.fiscal_year}`)}</span>
            </span>
            <span className="flex flex-wrap items-center gap-3 text-sm">
              <span className="text-slate-600">Budget <strong className="text-slate-900">{money(monthlyNestAllocation, currency)}</strong></span>
              <span className="text-amber-800">Spent <strong>{money(monthlyNestSpent, currency)}</strong></span>
              <span className="rounded-full bg-violet-50 px-3 py-1 text-xs font-semibold text-violet-800 ring-1 ring-inset ring-violet-200">
                {activeMonthlyCategory === "all" ? `${monthlySpendRows.length} ${monthlySpendRows.length === 1 ? "category" : "categories"}` : activeMonthlyCategory}
              </span>
            </span>
          </summary>
          <div className="border-t border-slate-100 p-4">
          <div className="grid gap-3 sm:grid-cols-3">
            <div className="rounded-xl border border-slate-200 bg-white p-4">
              <p className="text-xs font-bold uppercase tracking-wide text-slate-500">{activeSpendPeriod === "quarter" ? "Quarter budget" : "Monthly budget"}</p>
              <p className="mt-2 text-xl font-bold tracking-tight text-slate-950">{money(monthlyNestAllocation, currency)}</p>
              <p className="mt-1 text-xs text-slate-500">{activeMonthlyCategory === "all" ? "Across the selected nest scope" : activeMonthlyCategory}</p>
            </div>
            <div className="rounded-xl border border-amber-200 bg-amber-50/60 p-4">
              <p className="text-xs font-bold uppercase tracking-wide text-amber-800">{activeSpendPeriod === "quarter" ? "Quarter expenses" : "Monthly expenses"}</p>
              <p className="mt-2 text-xl font-bold tracking-tight text-amber-950">{money(monthlyNestSpent, currency)}</p>
              <p className="mt-1 text-xs text-amber-800">{isAnalysis ? "Spend for the selected source and period" : "Includes recorded entries and non-fuel entries awaiting review"}</p>
            </div>
            <div className={cx(
              "rounded-xl border p-4",
              monthlyNestAllocation === 0
                ? "border-slate-200 bg-slate-50"
                : monthlyNestBalance < 0
                  ? "border-rose-200 bg-rose-50/70"
                  : "border-emerald-200 bg-emerald-50/70",
            )}>
              <p className={cx(
                "text-xs font-bold uppercase tracking-wide",
                monthlyNestAllocation === 0 ? "text-slate-600" : monthlyNestBalance < 0 ? "text-rose-800" : "text-emerald-800",
              )}>Balance remaining</p>
              <p className={cx(
                "mt-2 text-xl font-bold tracking-tight",
                monthlyNestAllocation > 0 && monthlyNestBalance < 0 ? "text-rose-950" : "text-emerald-950",
              )}>{monthlyNestAllocation > 0 ? money(monthlyNestBalance, currency) : "—"}</p>
              <p className="mt-1 text-xs text-slate-600">
                {monthlyNestAllocation === 0
                  ? monthlyNestCommitted > 0 ? "No budget set for this selection" : "No budget set"
                  : monthlyNestBalance < 0 ? "Expenses exceed the selected budget" : "Available in the selected budget"}
              </p>
            </div>
          </div>

          {monthlySpendRows.length ? (
              <div className="mt-4">
                <TableWrap>
                  <table className="min-w-[900px] w-full border-collapse text-sm">
                    <thead className="bg-violet-50/60 text-left text-xs font-bold uppercase tracking-wide text-slate-600">
                      <tr>
                        {monthlyControlNestId === "all" && <Th>Nest</Th>}
                        <Th>Budget category</Th>
                        <Th>{activeSpendPeriod === "quarter" ? "Quarter budget" : "Monthly budget"}</Th>
                        <Th>Expenses entered</Th>
                        <Th>Entries</Th>
                        <Th>Balance left</Th>
                        <Th>Used</Th>
                      </tr>
                    </thead>
                    <tbody>
                      {monthlySpendRows.map((row) => (
                        <tr key={row.key} className="border-t border-slate-100">
                          {monthlyControlNestId === "all" && <Td className="font-semibold text-slate-900">{nestName(row.nestId)}</Td>}
                          <Td className="font-semibold text-slate-900">{row.name}</Td>
                          <Td>{money(row.amount, currency)}</Td>
                          <Td>{money(row.committed, currency)}</Td>
                          <Td>{row.entryCount}</Td>
                          <Td className={row.hasAllocation ? row.balance < 0 ? "font-bold text-rose-700" : "font-bold text-emerald-700" : "text-slate-500"}>{row.hasAllocation ? money(row.balance, currency) : "No budget set"}</Td>
                          <Td>{row.amount > 0 ? `${row.utilization.toFixed(1)}%` : "No limit set"}</Td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </TableWrap>
              </div>
          ) : (
            <div className="mt-4"><EmptyState>No allocations or expense entries match this selection.</EmptyState></div>
          )}
          </div>
        </details>
        </>
      )}
    </section>
  );
}

if (isAnalysis) {
  const analysisCountry = country || data.country;
  const isLoadedSelection = Boolean(
    analysisCountry && data.country === analysisCountry &&
    (!cycleId || String(data.selectedCycle?.cycle_id) === cycleId),
  );
  const canAnalyzeQuarter = isLoadedSelection && !loading && !errorMessage && Boolean(selectedCycle);
  const countryName = (code: string) => /^[A-Z]{2}$/.test(code) ? financeCountryNames.of(code) ?? code : code;
  const selectedNest = data.nests.find((nest) => String(getNestId(nest)) === monthlyControlNestId);
  const scopeLabel = selectedNest ? getNestLabel(selectedNest) : `${data.nests.length} accessible ${data.nests.length === 1 ? "nest" : "nests"}`;
  return (
    <div id="finance-overview" className="mx-auto max-w-[93rem] scroll-mt-6 space-y-5">
      <header className="flex flex-wrap items-end justify-between gap-4 rounded-2xl border border-violet-100 bg-gradient-to-br from-violet-100/80 via-white to-white px-5 py-5 sm:px-7">
        <div>
          <p className="text-xs font-bold uppercase tracking-widest text-violet-800">Operations finance</p>
          <h1 className="mt-1 text-3xl font-bold tracking-tight text-slate-950 sm:text-4xl">Finance dashboard</h1>
          <p className="mt-2 text-sm font-medium text-slate-600">
            {canAnalyzeQuarter && selectedCycle
              ? `${countryName(analysisCountry)} · ${activeSpendPeriod === "quarter" ? `Q${selectedCycle.quarter} ${selectedCycle.fiscal_year}` : monthlySpendPeriodLabel} · ${scopeLabel}`
              : "Quarterly allocations, spending, and balances"}
          </p>
        </div>
        {canAnalyzeQuarter && data.nests.length > 0 && (
          <nav aria-label="Finance overview sections" className="flex flex-wrap gap-1 text-sm font-semibold text-violet-800">
            <a className="rounded-lg bg-violet-100 px-3 py-2" href="#finance-overview">Overview</a>
            <a className="rounded-lg px-3 py-2 hover:bg-violet-100" href="#finance-categories">Categories</a>
            <a className="rounded-lg px-3 py-2 hover:bg-violet-100" href="#finance-compare-nests">Compare nests</a>
          </nav>
        )}
      </header>
      <section aria-label="Finance filters" className="grid gap-4 rounded-2xl border border-slate-200 bg-white p-4 shadow-sm sm:grid-cols-2 lg:grid-cols-4">
        <Field label="Country">
          <select
            className={selectClass}
            value={analysisCountry}
            disabled={data.countries.length <= 1}
            onChange={(event) => {
              setCountry(event.target.value);
              setCycleId("");
              setMonthlyControlNestChoice("all");
              setComparisonNestIds(null);
              setMonthlyControlCategoryChoice("all");
              setSelectedSpendMonth("quarter");
            }}
          >
            <option value="" disabled>Select a country</option>
            {data.countries.map((item) => {
              const value = String(getCountryValue(item) ?? "");
              return value ? <option key={value} value={value}>{typeof item === "string" ? countryName(value) : getCountryLabel(item, value)}</option> : null;
            })}
          </select>
        </Field>
        <Field label="Quarter">
          <select
            className={selectClass}
            value={cycleId || (isLoadedSelection ? String(selectedCycle?.cycle_id ?? "") : "")}
            disabled={data.country !== analysisCountry || !data.cycles.length}
            onChange={(event) => {
              setCycleId(event.target.value);
              setMonthlyControlCategoryChoice("all");
              setSelectedSpendMonth("quarter");
            }}
          >
            <option value="" disabled>Select a quarter</option>
            {data.country === analysisCountry && data.cycles.map((cycle) => (
              <option key={cycle.cycle_id} value={cycle.cycle_id}>
                {cycle.fiscal_year} Q{cycle.quarter} · {statusLabel(cycle.status)}
              </option>
            ))}
          </select>
        </Field>
        {analysisNestField(analysisCountry, !canAnalyzeQuarter || !data.nests.length)}
        {spendPeriodField(!canAnalyzeQuarter)}
        {historicalNestIds.size > 0 && (
          <Field label="Spending source">
            <select className={selectClass} value={useWorkbookHistory ? "workbook" : "recorded"} onChange={(event) => {
              setUseWorkbookHistory(event.target.value === "workbook");
              setSelectedSpendMonth("quarter");
              setWorkbookSpendKind("all");
            }}>
              <option value="workbook">Workbook history where available</option>
              <option value="recorded">Recorded transactions</option>
            </select>
          </Field>
        )}
        {hasWorkbookCosts && (
          <Field label="Spending type">
            <select className={selectClass} value={workbookSpendKind} onChange={(event) => {
              setWorkbookSpendKind(event.target.value);
              setSelectedSpendMonth("quarter");
            }}>
              <option value="all">All spending</option>
              <option value="stock">Workbook stock purchases</option>
              <option value="non_stock">Workbook services and activities</option>
            </select>
          </Field>
        )}
      </section>
      {errorMessage ? (
        <div role="alert" className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-rose-200 bg-rose-50 p-4 text-sm text-rose-800">
          <span>{errorMessage}</span>
          {refreshButton()}
        </div>
      ) : loading || (analysisCountry && !isLoadedSelection) ? (
        <div role="status" className="space-y-3">
          <p className="text-sm font-medium text-slate-600">Loading quarterly analysis…</p>
          <div aria-hidden="true" className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
            {Array.from({ length: 4 }, (_, index) => (
              <div key={index} className="h-24 rounded-xl border border-slate-200 bg-white motion-safe:animate-pulse" />
            ))}
          </div>
        </div>
      ) : !analysisCountry ? (
        <EmptyState>{data.countries.length ? "Select a country to view its quarters." : "No countries are available for your account."}</EmptyState>
      ) : !selectedCycle ? (
        <EmptyState>No quarters are available for this country.</EmptyState>
      ) : !data.nests.length ? (
        <EmptyState>No nests are available for this country.</EmptyState>
      ) : (
        <FinanceSpendComparisons
            overview={monthlyAnalysis()}
            historicalBasis={useHistoricalBasis}
            workbookAnalysis={
              <WorkbookCostAnalysis
                costs={workbookCostsForPeriod}
                hasQuarterCosts={hasWorkbookCosts}
                reportingAvailable={data.workbookReportingAvailable}
                categoryName={(cost) => (cost.allocation_id && workbookCategories.get(cost.allocation_id)) || cost.category}
                formatAmount={(amount) => money(amount, currency)}
                periodLabel={monthlySpendPeriodLabel}
              />
            }
            entries={monthlyEntries}
            categories={data.allocationBuckets.map((bucket) => ({
              id: String(bucket.allocation_id),
              label: text(bucket.allocation_name, "Unassigned"),
              nestId: String(bucket.nest_id),
            }))}
            monthlyAllocations={data.monthlyAllocations.map((row) => ({
              allocationId: String(row.allocation_id),
              month: String(row.month_start).slice(0, 10),
              amount: numberValue(row.allocated_amount),
            }))}
            quarterlyAllocations={data.allocations.map((row) => ({
              nestId: String(row.nest_id),
              amount: numberValue(row.allocation_amount),
            }))}
            comparisonNestIds={comparisonNestIds}
            onComparisonNestIdsChange={setComparisonNestIds}
            nests={data.nests.map((nest) => ({
              id: String(getNestId(nest)),
              label: typeof nest === "object" && nest.code
                ? `${nest.code} · ${getNestLabel(nest)}`
                : getNestLabel(nest),
            }))}
            nestId={monthlyControlNestId || "all"}
            period={activeSpendPeriod}
            periodLabel={monthlySpendPeriodLabel}
            currency={currency}
            formatAmount={(amount) => money(amount, currency)}
        />
      )}
    </div>
  );
}

if (loading && !data.countries.length) {
  return (
    <main className="mx-auto max-w-7xl px-4 py-8 sm:px-6 lg:px-8">
      <div className="rounded-2xl border border-slate-200 bg-white p-8 text-sm text-slate-500 shadow-sm">
        Loading quarterly expense workspace…
      </div>
    </main>
  );
}

if (!workspaceOnly && mode === "planning") {
  return (
    <main className="mx-auto max-w-7xl px-4 py-8 sm:px-6 lg:px-8">
      <header className="mb-7 overflow-hidden rounded-3xl bg-gradient-to-br from-violet-950 via-violet-900 to-indigo-900 p-6 text-white shadow-xl shadow-violet-950/10 sm:p-8">
        <p className="text-xs font-bold uppercase tracking-[0.18em] text-violet-200">
          Expense planning
        </p>
        <h1 className="mt-2 text-3xl font-bold tracking-tight sm:text-4xl">
          Quarterly workspaces
        </h1>
        <p className="mt-3 max-w-2xl text-sm leading-6 text-violet-100 sm:text-base">
          Create a quarter or open one you’re authorized to view. Each quarter
          has its own shared plan, activity log, budgets, and fuel requests.
        </p>
      </header>

      {(errorMessage || successMessage) && (
        <div
          role={errorMessage ? "alert" : "status"}
          className={cx(
            "mb-5 rounded-xl border px-4 py-3 text-sm font-medium",
            errorMessage
              ? "border-rose-200 bg-rose-50 text-rose-800"
              : "border-emerald-200 bg-emerald-50 text-emerald-800",
          )}
        >
          {errorMessage || successMessage}
        </div>
      )}

      <section className="mb-5 flex flex-wrap items-end justify-between gap-4 rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
        <div className="w-full sm:max-w-sm">
          <Field label="Country workspace">
            <select
              className={selectClass}
              value={country}
              onChange={(event) => {
                const nextCountry = event.target.value;
                setCountry(nextCountry);
                setCycleId("");
                router.replace(
                  nextCountry
                    ? `/expenses/dashboard?country=${encodeURIComponent(nextCountry)}`
                    : "/expenses/dashboard",
                );
              }}
            >
              <option value="">Select a country</option>
              {data.countries.map((item, index) => {
                const value = getCountryValue(item);
                if (value === null || value === "") return null;
                return (
                  <option
                    key={`country-${String(value)}-${index}`}
                    value={String(value)}
                  >
                    {getCountryLabel(item, String(value))}
                  </option>
                );
              })}
            </select>
          </Field>
        </div>
        {refreshButton()}
      </section>

      {canManage && (
        <section className="mb-5 rounded-2xl border border-violet-200 bg-white p-5 shadow-sm sm:p-6">
          <div className="mb-4">
            <h2 className="text-lg font-bold text-slate-950">Create a quarter</h2>
            <p className="mt-1 text-sm text-slate-600">
              Creating it prepares the shared workspace and opens it for your team.
            </p>
          </div>
          <form
            className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4"
            onSubmit={handleForm(
              "create_cycle",
              (form) => {
                const values = new FormData(form);
                return {
                  fiscal_year: Number(values.get("fiscal_year")),
                  quarter: values.get("quarter"),
                  currency_code: values.get("currency_code"),
                  source_cycle_id: values.get("source_cycle_id") || null,
                };
              },
              "Quarter created.",
            )}
          >
            <Field label="Fiscal year">
              <input
                className={inputClass}
                name="fiscal_year"
                type="number"
                min="2020"
                max="2100"
                defaultValue={new Date().getFullYear()}
                required
              />
            </Field>
            <Field label="Quarter">
              <select className={selectClass} name="quarter" defaultValue="1">
                <option value="1">Q1</option>
                <option value="2">Q2</option>
                <option value="3">Q3</option>
                <option value="4">Q4</option>
              </select>
            </Field>
            <Field label="Copy plan from (optional)">
              <select className={selectClass} name="source_cycle_id" defaultValue="">
                <option value="">Use the country template</option>
                {data.cycles.map((cycle) => (
                  <option key={`source-${cycle.cycle_id}`} value={String(cycle.cycle_id)}>
                    {cycle.fiscal_year} · Q{cycle.quarter} · {statusLabel(cycle.status)}
                  </option>
                ))}
              </select>
            </Field>
            <div className="flex items-end">
              <button
                type="submit"
                className={buttonPrimary}
                disabled={saving || !country}
              >
                Create and open workspace
              </button>
            </div>
            <input type="hidden" name="currency_code" value={data.currencyCode || ""} />
          </form>
        </section>
      )}

      <section className="mb-3">
        <h2 className="mb-1 text-xl font-bold text-slate-950">Past and current quarters</h2>
        <p className="mb-4 text-sm text-slate-600">
          Quarters are grouped by year and collapsed until you choose one. Open quarters allow edits; completed quarters remain available to review.
        </p>
        {quarterBrowser()}
      </section>
    </main>
  );
}

return (
  <main className="mx-auto max-w-7xl px-4 py-8 sm:px-6 lg:px-8">
    <div className="mb-7 overflow-hidden rounded-3xl bg-gradient-to-br from-violet-950 via-violet-900 to-indigo-900 p-6 text-white shadow-xl shadow-violet-950/10 sm:p-8">
      <div className="flex flex-wrap items-start justify-between gap-6">
        <div className="max-w-3xl">
          <p className="text-xs font-bold uppercase tracking-[0.18em] text-violet-200">
            {isFinance ? "Finance workspace" : "Nest expense workspace"}
          </p>
          <h1 className="mt-2 text-3xl font-bold tracking-tight sm:text-4xl">
            {workspaceOnly ? "Quarter expense workspace" : "Quarterly expense planning"}
          </h1>
          <p className="mt-3 max-w-2xl text-sm leading-6 text-violet-100 sm:text-base">
            Plan quarterly allocations, record activities and vendor costs,
            and follow how each nest is using its available amount.
          </p>
        </div>

        <div className="min-w-52 rounded-2xl border border-white/15 bg-white/10 p-4 backdrop-blur">
          <p className="text-xs font-semibold uppercase tracking-wide text-violet-200">
            Selected quarter
          </p>
          <p className="mt-1 text-lg font-bold">
            {selectedCycle
              ? `${selectedCycle.fiscal_year} · ${selectedCycle.quarter}`
              : "No quarter selected"}
          </p>
          {selectedCycle && (
            <div className="mt-2">
              <StatusPill status={selectedCycle.status} />
            </div>
          )}
        </div>
      </div>
    </div>

    {data.evidenceStorageReady === false && <EvidenceMigrationNotice />}

    {selectedCycle && selectedCycle.status !== "open" && (
      <div className="mb-5 rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900">
        This quarter is <strong>{statusLabel(selectedCycle.status)}</strong> and is view-only. Select an open quarter to edit its plan or activities.
      </div>
    )}

    {(errorMessage || successMessage) && (
      <div
        role={errorMessage ? "alert" : "status"}
        className={cx(
          "mb-5 rounded-xl border px-4 py-3 text-sm font-medium",
          errorMessage
            ? "border-rose-200 bg-rose-50 text-rose-800"
            : "border-emerald-200 bg-emerald-50 text-emerald-800",
        )}
      >
        {errorMessage || successMessage}
      </div>
    )}

    {workspaceOnly && (
      <div className="mb-5 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <Link
            href={`/expenses/dashboard?country=${encodeURIComponent(country)}`}
            className={buttonSecondary}
          >
            ← Quarter list and creation
          </Link>
          {selectedCycle && (
            <p className="text-sm font-semibold text-slate-600">
              {country} · {selectedCycle.fiscal_year} · Q{selectedCycle.quarter}
            </p>
          )}
        </div>
        {quarterBrowser()}
      </div>
    )}

    {!workspaceOnly && (
    <section className="mb-6 grid gap-4 rounded-2xl border border-slate-200 bg-white p-4 shadow-sm sm:grid-cols-2 lg:grid-cols-4">
      <Field label="Country">
        <select
          className={selectClass}
          value={country}
          onChange={(event) => {
            setCountry(event.target.value);
            setCycleId("");
            setFinanceSpendCategoryFilter("all");
          }}
        >
          <option value="">Select a country</option>
          {data.countries.map((item, index) => {
            const value = getCountryValue(item);

            if (value === null || value === "") return null;

            return (
              <option
                key={`country-${String(value)}-${index}`}
                value={String(value)}
              >
                {getCountryLabel(item, String(value))}
              </option>
            );
          })}
        </select>
      </Field>

      <Field label="View quarter">
        <select
          className={selectClass}
          value={cycleId}
          onChange={(event) => {
            setCycleId(event.target.value);
            setFinanceSpendCategoryFilter("all");
          }}
        >
          <option value="">Select a quarter</option>
          {data.cycles.map((cycle, index) => (
            <option
              key={`cycle-${String(cycle.cycle_id ?? "unknown")}-${index}`}
              value={String(cycle.cycle_id ?? "")}
            >
              {cycle.fiscal_year} · {cycle.quarter} ·{" "}
              {statusLabel(cycle.status)}
            </option>
          ))}
        </select>
      </Field>

      <div className="flex items-end">
        {canManage && (
          <form
            className="grid w-full grid-cols-1 gap-2 sm:grid-cols-4"
            onSubmit={handleForm(
              "create_cycle",
              (form) => {
                const values = new FormData(form);

                return {
                  fiscal_year: Number(values.get("fiscal_year")),
                  quarter: values.get("quarter"),
                  currency_code: values.get("currency_code"),
                };
              },
              "Quarter created.",
            )}
          >
            <Field label="Year">
              <input
                className={inputClass}
                name="fiscal_year"
                type="number"
                min="2020"
                max="2100"
                defaultValue={new Date().getFullYear()}
                required
              />
            </Field>

            <Field label="New quarter">
              <select
                className={selectClass}
                name="quarter"
                defaultValue="1"
              >
                <option value="1">Q1</option>
                <option value="2">Q2</option>
                <option value="3">Q3</option>
                <option value="4">Q4</option>
              </select>
            </Field>

            <Field label="Copy plan from">
              <select
                className={selectClass}
                name="source_cycle_id"
                defaultValue=""
              >
                <option value="">Start without a copied plan</option>
                {data.cycles.map((cycle, index) => (
                  <option
                    key={`source-cycle-${String(cycle.cycle_id ?? "unknown")}-${index}`}
                    value={String(cycle.cycle_id ?? "")}
                  >
                    {cycle.fiscal_year} · Q{cycle.quarter} · {statusLabel(cycle.status)}
                  </option>
                ))}
              </select>
            </Field>

            <div className="flex items-end">
              <button
                className={buttonPrimary}
                disabled={saving || !country}
              >
                Create &amp; open
              </button>
            </div>

            <input
              type="hidden"
              name="currency_code"
              value={data.currencyCode || ""}
            />
          </form>
        )}
      </div>

      <div className="flex items-end justify-end">{refreshButton()}</div>
    </section>
    )}

    {!workspaceOnly && selectedCycle && (
      <div className="mb-5 flex justify-end">
        <Link
          href={`/expenses/quarterly/${encodeURIComponent(String(selectedCycle.cycle_id))}`}
          className={buttonPrimary}
        >
          Open quarter workspace →
        </Link>
      </div>
    )}

    <nav
      aria-label="Expense workspace sections"
      className="mb-6 flex gap-1 overflow-x-auto rounded-2xl border border-slate-200 bg-white p-1.5 shadow-sm"
    >
      {tabs.map((tab) => (
        <button
          type="button"
          key={tab.id}
          onClick={() => setActiveTab(tab.id)}
          className={cx(
            "whitespace-nowrap rounded-xl px-4 py-2.5 text-sm font-bold transition",
            activeTab === tab.id
              ? "bg-violet-700 text-white shadow-sm"
              : "text-slate-600 hover:bg-slate-100 hover:text-slate-950",
          )}
        >
          {tab.label}
        </button>
      ))}
    </nav>

    {activeTab === "overview" && (
      <div className="space-y-7">
        <section className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
          <Card
            title="Nest allocations"
            value={money(summary.allocated, currency)}
            detail="Total allocated across the selected quarter"
            accent="violet"
          />
          <Card
            title="Recorded expenses"
            value={money(summary.spent, currency)}
            detail="Submitted amounts, including pending review"
            accent="blue"
          />
          <Card
            title="Fuel forecast"
            value={money(summary.fuelForecast, currency)}
            detail="Planning estimate only; expense entries drive balances"
            accent="amber"
          />
          <Card
            title="Unallocated balance"
            value={money(summary.remaining, currency)}
            detail="Category allocations less recorded expenses"
            accent={summary.remaining < 0 ? "amber" : "emerald"}
          />
        </section>

        {canManage && (
          <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
            <SectionHeading
              eyebrow={canEditCycle ? "Country planning" : "Imported quarter plan"}
              title={canEditCycle ? "Build nest allocations by category and month" : "Imported nest allocations"}
              description={canEditCycle
                ? "Set a separate amount for each month and budget category. The quarterly nest total is calculated from these lines. Fuel for vehicles and gensets stays separate."
                : "Review the consolidated workbook allocations by nest, category, and month. Closed quarter details stay collapsed until opened."}
            />

            {!selectedCycle ? (
              <EmptyState>
                Create or select a quarter before setting nest allocations.
              </EmptyState>
            ) : !canEditCycle ? (
              <div className="space-y-4">
                <div className="rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900">
                  <strong>This quarter is {statusLabel(selectedCycle.status)}.</strong>{" "}
                  Its imported allocations cannot be rebuilt or changed. Use the monthly allocation details below to filter budgets and spending by nest, month, or category.
                </div>
                {!data.allocationBuckets.length && (
                  <EmptyState>No imported category allocations are attached to this quarter.</EmptyState>
                )}
              </div>
            ) : (
              <div className="space-y-4">
                <div className="flex flex-wrap items-end justify-between gap-4 rounded-2xl border border-violet-100 bg-violet-50/60 p-4">
                  <Field label="Nest to allocate">
                    <select className={`${selectClass} min-w-64`} value={allocationNestId} onChange={(event) => { setAllocationNestChoice(event.target.value); setShowCustomAllocationForm(false); setCustomAllocationName(""); }}>
                      <option value="">Select a nest</option>
                      {data.nests.map((nest, index) => {
                        const nestId = getNestId(nest);
                        if (nestId === null) return null;
                        return <option key={`allocation-nest-option-${String(nestId)}-${index}`} value={String(nestId)}>{getNestLabel(nest)}</option>;
                      })}
                    </select>
                  </Field>
                  <p className="text-sm text-slate-600">Choose one nest to view and update its monthly budget categories.</p>
                </div>
                {selectedAllocationNest ? (() => {
                  const nest = selectedAllocationNest;
                  const nestId = getNestId(nest);
                  if (nestId === null) return null;
                  const buckets = data.allocationBuckets.filter((bucket) => String(bucket.nest_id) === String(nestId));
                  const activeCategory = buckets.some((bucket) => String(bucket.allocation_id) === allocationCategoryChoice)
                    ? allocationCategoryChoice
                    : "all";
                  const visibleBuckets = buckets.filter((bucket) => activeCategory === "all" || String(bucket.allocation_id) === activeCategory);
                  const visibleAllocationTotal = visibleBuckets.reduce((sum, bucket) => {
                    const amount = activeAllocationMonthView === "quarter"
                      ? quarterMonths.reduce((monthSum, month) => monthSum + numberValue(data.monthlyAllocations.find((row) => String(row.allocation_id) === String(bucket.allocation_id) && String(row.month_start).slice(0, 10) === month.value)?.allocated_amount), 0)
                      : numberValue(data.monthlyAllocations.find((row) => String(row.allocation_id) === String(bucket.allocation_id) && String(row.month_start).slice(0, 10) === activeAllocationMonthView)?.allocated_amount);
                    return sum + amount;
                  }, 0);
                  const viewMonthLabel = activeAllocationMonthView === "quarter"
                    ? "Full quarter"
                    : quarterMonths.find((month) => month.value === activeAllocationMonthView)?.label ?? "Selected month";
                  return (
                    <div key={`allocation-builder-${String(nestId)}`} className="rounded-2xl border border-slate-200 p-4">
                      <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
                        <div>
                          <h3 className="font-bold text-slate-950">{getNestLabel(nest)}</h3>
                          <p className="mt-1 text-xs text-slate-500">Quarter total: {money(currentAllocations.find((row) => String(row.nest_id) === String(nestId))?.allocation_amount, currency)}</p>
                        </div>
                        <button type="button" className={buttonSecondary} disabled={!canEditCycle} onClick={() => { setShowCustomAllocationForm(true); setCustomAllocationName(""); }}>Add budget category</button>
                      </div>
                      <div className="mb-4 grid gap-3 rounded-xl border border-violet-100 bg-violet-50/50 p-4 sm:grid-cols-2">
                        <Field label="View period">
                          <select className={selectClass} value={activeAllocationMonthView} onChange={(event) => setAllocationMonthView(event.target.value)}>
                            <option value="quarter">Entire quarter · all months</option>
                            {quarterMonths.map((month) => <option key={`allocation-view-${month.value}`} value={month.value}>{month.label}</option>)}
                          </select>
                        </Field>
                        <Field label="Budget category">
                          <select className={selectClass} value={activeCategory} onChange={(event) => setAllocationCategoryChoice(event.target.value)}>
                            <option value="all">All categories</option>
                            {buckets.map((bucket) => <option key={`allocation-category-${bucket.allocation_id}`} value={String(bucket.allocation_id)}>{text(bucket.allocation_name, "Budget category")}</option>)}
                          </select>
                        </Field>
                        <div className="sm:col-span-2 flex flex-wrap items-center justify-between gap-2 border-t border-violet-100 pt-3 text-sm">
                          <span className="font-semibold text-slate-600">{viewMonthLabel} total · {visibleBuckets.length} {visibleBuckets.length === 1 ? "category" : "categories"}</span>
                          <span className="text-lg font-bold text-violet-950">{money(visibleAllocationTotal, currency)}</span>
                        </div>
                      </div>
                      <div className="space-y-3">
                        {visibleBuckets.map((bucket, bucketIndex) => {
                          const isCustom = bucket.allocation_type === "custom";
                          const bucketMonths = quarterMonths.map((month) => ({
                            monthStart: month.value,
                            allocatedAmount: data.monthlyAllocations.find((row) => String(row.allocation_id) === String(bucket.allocation_id) && String(row.month_start).slice(0, 10) === month.value)?.allocated_amount ?? 0,
                          }));
                          const total = bucketMonths.reduce((sum, month) => sum + numberValue(month.allocatedAmount), 0);
                          return (
                            <form key={`allocation-bucket-${bucket.allocation_id}-${bucketIndex}`} className={cx("grid gap-3 rounded-xl border border-slate-200 bg-white p-3 shadow-sm lg:items-end", allocationVisibleMonths.length === 3 ? "lg:grid-cols-[minmax(10rem,1fr)_repeat(3,minmax(8rem,1fr))_auto]" : "lg:grid-cols-[minmax(10rem,1fr)_minmax(10rem,1fr)_auto]")} onSubmit={handleForm("save_allocation_bucket", (form) => {
                              const values = new FormData(form);
                              return {
                                allocationId: bucket.allocation_id,
                                nestId,
                                allocationKey: bucket.allocation_key,
                                allocationName: values.get("allocation_name"),
                                allocationType: bucket.allocation_type,
                                months: quarterMonths.map((month, index) => ({ monthStart: month.value, allocatedAmount: Number(values.get(`month_${index}`) || 0) })),
                              };
                            }, "Monthly category allocation saved.")}>
                              <div className="lg:pb-2">
                                <p className="text-sm font-bold text-slate-900">{bucket.allocation_name}</p>
                                <p className="mt-1 text-xs text-slate-500">Quarter total: {money(total, currency)}</p>
                              </div>
                              {quarterMonths.map((month, monthIndex) => allocationVisibleMonths.some((visibleMonth) => visibleMonth.value === month.value) ? (
                                <Field key={`${bucket.allocation_id}-${month.value}`} label={month.label}>
                                  <input className={inputClass} name={`month_${monthIndex}`} type="number" min="0" step="0.01" defaultValue={bucketMonths[monthIndex]?.allocatedAmount ?? 0} required disabled={!canEditCycle} />
                                </Field>
                              ) : (
                                <input key={`${bucket.allocation_id}-${month.value}-hidden`} type="hidden" name={`month_${monthIndex}`} value={numberValue(bucketMonths[monthIndex]?.allocatedAmount)} />
                              ))}
                              <div className="flex gap-2">
                                <button className={buttonPrimary} disabled={saving || !canEditCycle}>Save</button>
                                {isCustom && <button type="button" className="rounded-xl border border-rose-200 px-3 py-2 text-xs font-bold text-rose-700" disabled={saving || !canEditCycle} onClick={() => void submitAction("delete_allocation_bucket", { allocationId: bucket.allocation_id })}>Remove</button>}
                              </div>
                              <input type="hidden" name="allocation_name" value={bucket.allocation_name} />
                            </form>
                          );
                        })}
                        {!visibleBuckets.length && <EmptyState>No budget categories match this filter.</EmptyState>}
                      </div>
                      {showCustomAllocationForm && (
                        <form className="mt-4 flex flex-wrap items-end gap-3 rounded-xl border border-violet-200 bg-violet-50 p-3" onSubmit={handleForm("save_allocation_bucket", () => ({
                          nestId,
                          allocationKey: `custom_${Date.now().toString(36)}`,
                          allocationName: customAllocationName,
                          allocationType: "custom",
                          months: quarterMonths.map((month) => ({ monthStart: month.value, allocatedAmount: 0 })),
                        }), "Budget category added.")}>
                          <Field label="Category name" className="min-w-64 flex-1">
                            <input className={inputClass} value={customAllocationName} onChange={(event) => setCustomAllocationName(event.target.value)} placeholder="e.g. Generator maintenance" required />
                          </Field>
                          <button className={buttonPrimary} disabled={saving || !canEditCycle}>Add category</button>
                          <button type="button" className={buttonSecondary} onClick={() => setShowCustomAllocationForm(false)}>Cancel</button>
                        </form>
                      )}
                    </div>
                  );
                })() : <EmptyState>Select a nest to view its allocation categories.</EmptyState>}
              </div>
            )}
          </section>
        )}

        {canManage && selectedCycle && (
          <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
            <SectionHeading
              eyebrow="Quarter workflow"
              title="Quarter status"
              description="Entries are reviewed individually while the quarter stays open. Close the quarter when all pending entries are resolved."
            />

            <div className="flex flex-wrap items-center gap-3">
              <StatusPill status={selectedCycle.status} />
              {(
                [
                  ["draft", "open", "Open for planning"],
                  ["open", "closed", "Close quarter"],
                  ["in_review", "open", "Reopen for work"],
                  ["approved", "open", "Reopen for work"],
                  ["approved", "closed", "Close quarter"],
                ] as const
              )
                .filter(([current]) => current === selectedCycle.status)
                .map(([, nextStatus, label]) => (
                  <button
                    type="button"
                    key={`${selectedCycle.status}-${nextStatus}-${label}`}
                    className={buttonSecondary}
                    disabled={saving}
                    onClick={() =>
                      void submitAction("set_cycle_status", { status: nextStatus })
                    }
                  >
                    {label}
                  </button>
                ))}
            </div>
          </section>
        )}

        <section className="grid gap-6 xl:grid-cols-2">
          <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
            <SectionHeading
              eyebrow="Quarter activity"
              title="Spending by category"
              description="Recorded entries grouped by summary category."
            />

            {entriesByGroup.length ? (
              <div className="space-y-4">
                {entriesByGroup.map(([group, amount]) => {
                  const max = Math.max(
                    ...entriesByGroup.map((entry) => entry[1]),
                    1,
                  );
                  const percent = Math.max(3, (amount / max) * 100);

                  return (
                    <div key={group}>
                      <div className="mb-1.5 flex justify-between gap-3 text-sm">
                        <span className="font-semibold text-slate-700">
                          {group}
                        </span>
                        <span className="font-bold text-slate-900">
                          {money(amount, currency)}
                        </span>
                      </div>
                      <div className="h-2.5 overflow-hidden rounded-full bg-slate-100">
                        <div
                          className="h-full rounded-full bg-violet-600"
                          style={{ width: `${percent}%` }}
                        />
                      </div>
                    </div>
                  );
                })}
              </div>
            ) : (
              <EmptyState>
                No expense entries have been recorded for this quarter.
              </EmptyState>
            )}
          </div>

          <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
            <SectionHeading
              eyebrow="Nest allocations"
              title="Allocation and balance"
              description="Compare each nest’s allocation with its recorded activity."
            />

            {currentAllocations.length ? (
              <TableWrap>
                <table className="min-w-full border-collapse">
                  <thead>
                    <tr>
                      <Th>Nest</Th>
                      <Th>Allocated</Th>
                      <Th>Recorded</Th>
                      <Th>Available</Th>
                    </tr>
                  </thead>
                  <tbody>
                    {currentAllocations.map((allocation, index) => {
                      const spent = activityCostForNest(allocation.nest_id);
                      const allocated = numberValue(
                        allocation.allocation_amount,
                      );
                      const available = allocated - spent;

                      return (
                        <tr
                          key={`allocation-${String(
                            allocation.allocation_id ?? allocation.nest_id ?? "unknown",
                          )}-${index}`}
                        >
                          <Td className="font-semibold text-slate-900">
                            {nestName(allocation.nest_id)}
                          </Td>
                          <Td>{money(allocated, currency)}</Td>
                          <Td>{money(spent, currency)}</Td>
                          <Td
                            className={
                              available < 0
                                ? "font-bold text-rose-700"
                                : "font-bold text-emerald-700"
                            }
                          >
                            {money(available, currency)}
                          </Td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </TableWrap>
            ) : (
              <EmptyState>
                No nest allocations are set for this quarter.
              </EmptyState>
            )}
          </div>
        </section>

        {isFinance && selectedCycle && (
          <section className="rounded-2xl border border-violet-200 bg-white p-5 shadow-sm sm:p-6">
            <div className="flex flex-wrap items-start justify-between gap-4">
              <SectionHeading
                eyebrow={`Selected quarter · ${selectedCycle.fiscal_year} Q${selectedCycle.quarter}`}
                title="Quarterly spending by category"
                description="See the actual amount spent in each category. Expand a category to view the expenses behind its total."
              />
              <Field label="Category">
                <select
                  className={`${selectClass} min-w-56`}
                  value={activeFinanceSpendCategory}
                  onChange={(event) => setFinanceSpendCategoryFilter(event.target.value)}
                >
                  <option value="all">All categories</option>
                  {financeSpendCategories.map((category) => <option key={`finance-spend-category-${category}`} value={category}>{category}</option>)}
                </select>
              </Field>
            </div>

            <div className="mt-5 grid gap-3 sm:grid-cols-2">
              <Card
                title={activeFinanceSpendCategory === "all" ? "Total quarter spend" : "Category spend"}
                value={money(filteredQuarterSpendTotal, currency)}
                detail={`${filteredQuarterExpenseCount} expense ${filteredQuarterExpenseCount === 1 ? "entry" : "entries"}`}
                accent="amber"
              />
              <Card
                title="Categories with spending"
                value={String(filteredQuarterSpendingRows.length)}
                detail={activeFinanceSpendCategory === "all" ? "For the selected country and quarter" : "Matching the selected category"}
              />
            </div>

            {filteredQuarterSpendingRows.length ? (
              <div className="mt-5 space-y-2">
                {filteredQuarterSpendingRows.map((row) => (
                  <details key={`quarter-spend-${row.category}`} className="overflow-hidden rounded-xl border border-slate-200 bg-white">
                    <summary className="flex cursor-pointer list-none flex-wrap items-center justify-between gap-3 px-4 py-3 marker:hidden hover:bg-violet-50/50">
                      <span>
                        <span className="block font-semibold text-slate-900">{row.category}</span>
                        <span className="mt-0.5 block text-xs text-slate-500">{row.entries.length} {row.entries.length === 1 ? "expense" : "expenses"} · expand to see what it was spent on</span>
                      </span>
                      <span className="text-lg font-bold text-slate-950">{money(row.total, currency)}</span>
                    </summary>
                    <div className="border-t border-slate-100">
                      <TableWrap>
                        <table className="min-w-[720px] w-full border-collapse text-sm">
                          <thead className="bg-slate-50 text-left text-xs font-bold uppercase tracking-wide text-slate-600">
                            <tr>
                              <Th>Date</Th>
                              <Th>Nest</Th>
                              <Th>What it was spent on</Th>
                              <Th>Vendor</Th>
                              <Th>Amount</Th>
                              <Th>Evidence</Th>
                            </tr>
                          </thead>
                          <tbody>
                            {row.entries.map((entry, index) => (
                              <tr key={`quarter-spend-entry-${String(entry.expense_id ?? index)}`} className="border-t border-slate-100">
                                <Td>{text(entry.expense_date ?? String(entry.created_at ?? "").slice(0, 10))}</Td>
                                <Td className="font-semibold text-slate-900">{nestName(entry.nest_id)}</Td>
                                <Td>{text(entry.description || entry.item_name_snapshot || entry.item_code_snapshot, "Expense details not entered")}</Td>
                                <Td>{text(entry.vendor_name_snapshot, "—")}</Td>
                                <Td className="font-semibold text-slate-900">{money(entry.actual_amount ?? entry.amount ?? entry.total_cost, currency)}</Td>
                                <Td><ExpenseEvidence entry={entry} currency={currency} /></Td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </TableWrap>
                    </div>
                  </details>
                ))}
              </div>
            ) : (
              <div className="mt-5 rounded-xl border border-dashed border-slate-300 bg-slate-50 px-4 py-5">
                <EmptyState>
                  {financeSpendCategoryFilter !== "all"
                    ? "No actual expenses match this category in the selected quarter."
                    : "No expense entries have been recorded for this quarter. Applied workbook history is available in Finance."}
                </EmptyState>
              </div>
            )}
          </section>
        )}

        {monthlyAnalysis()}

        {isFinance && (
          <>
            <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
              <SectionHeading
                eyebrow="Country comparison"
                title="Compare country allocations"
                description="USD comparison uses each quarter’s stored FX rate. Check the source currency before making budget decisions."
              />

              {data.countryComparison.length ? (
                <TableWrap>
                  <table className="min-w-full border-collapse">
                    <thead>
                      <tr>
                        <Th>Country</Th>
                        <Th>Currency</Th>
                        <Th>Allocated</Th>
                        <Th>Recorded</Th>
                        <Th>Remaining</Th>
                        <Th>Allocated USD</Th>
                        <Th>Recorded USD</Th>
                      </tr>
                    </thead>
                    <tbody>
                      {data.countryComparison.map((row, index) => (
                        <tr key={`country-comparison-${String(row.country ?? "unknown")}-${index}`}>
                          <Td className="font-semibold text-slate-900">
                            {text(row.country_name || row.country)}
                          </Td>
                          <Td>{text(row.currencyCode || row.currency_code)}</Td>
                          <Td>{money(row.allocated, row.currencyCode)}</Td>
                          <Td>{money(row.committed, row.currencyCode)}</Td>
                          <Td>{money(row.remaining, row.currencyCode)}</Td>
                          <Td>{money(row.allocatedUsd, "USD")}</Td>
                          <Td>{money(row.committedUsd, "USD")}</Td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </TableWrap>
              ) : (
                <EmptyState>
                  No country comparison data is available.
                </EmptyState>
              )}
            </section>

            <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
              <SectionHeading
                eyebrow="History"
                title="Previous quarter activity"
                description="Review prior expense entries alongside the current plan."
              />

              {data.historyEntries.length ? (
                <TableWrap>
                  <table className="min-w-full border-collapse">
                    <thead>
                      <tr>
                        <Th>Quarter</Th>
                        <Th>Nest</Th>
                        <Th>Activity</Th>
                        <Th>Vendor</Th>
                        <Th>Category / GL</Th>
                        <Th>Amount</Th>
                        <Th>Status</Th>
                      </tr>
                    </thead>
                    <tbody>
                      {data.historyEntries.map((entry, index) => (
                        <tr key={`expense-entry-${String(entry.expense_id ?? "unknown")}-${index}`}>
                          <Td>{text(entry.quarter_label || entry.quarter)}</Td>
                          <Td>{nestName(entry.nest_id)}</Td>
                          <Td className="font-semibold text-slate-900">
                            {text(entry.description)}
                          </Td>
                          <Td>{text(entry.vendor_name_snapshot ?? entry.vendor_name)}</Td>
                          <Td>
                            {text(
                              entry.summary_group ||
                                entry.gl_code ||
                                entry.category,
                            )}
                          </Td>
                          <Td>
                            {money(
                              entry.actual_amount ??
                                entry.amount ??
                                entry.total_cost,
                              entry.currency_code || currency,
                            )}
                          </Td>
                          <Td>
                            {awaitsNestLead(entry) ? (
                              <span className="text-xs font-semibold text-amber-800">Awaiting nest lead</span>
                            ) : <StatusPill status={entry.status} />}
                          </Td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </TableWrap>
              ) : (
                <EmptyState>
                  No prior quarter entries are available for this country.
                </EmptyState>
              )}
            </section>
          </>
        )}
      </div>
    )}

    {activeTab === "plan" && (
      <div className="space-y-6">
        <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
          <SectionHeading
            eyebrow="Quarter plan"
            title={planLineDraft ? "Edit plan line" : "Add a plan line"}
            description="Capture the spreadsheet row before it becomes an expense activity. Vendor and cost may stay blank until the nest confirms them."
            action={planLineDraft ? (
              <button
                type="button"
                className={buttonSecondary}
                onClick={() => setPlanLineDraft(null)}
              >
                Cancel edit
              </button>
            ) : undefined}
          />

          {!selectedCycle ? (
            <EmptyState>Select a quarter to work with its plan.</EmptyState>
          ) : !canEditCycle ? (
            <EmptyState>This quarter is view-only. Select an open quarter to edit plan lines.</EmptyState>
          ) : (
            <form
              key={String(planLineDraft?.plan_line_id ?? "new-plan-line")}
              className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3"
              onSubmit={handleForm(
                "save_plan_line",
                (form) => {
                  const values = new FormData(form);
                  const nestId = String(values.get("nest_id") || "");
                  return {
                    plan_line_id: planLineDraft?.plan_line_id ?? null,
                    scope_type: values.get("scope_type"),
                    scope_label: values.get("scope_label"),
                    nest_id: nestId || null,
                    department: values.get("department"),
                    team: values.get("team"),
                    gl_code: values.get("gl_code"),
                    category: values.get("category"),
                    expense_type: values.get("expense_type"),
                    line_type: values.get("line_type"),
                    item_code: values.get("item_code"),
                    description: values.get("description"),
                    unit_measure: values.get("unit_measure"),
                    planned_quantity: values.get("planned_quantity"),
                    planned_unit_cost: values.get("planned_unit_cost"),
                    planned_amount: values.get("planned_amount"),
                    vendor_id: values.get("vendor_id") || null,
                    vendor_name_snapshot: values.get("vendor_name_snapshot"),
                    blanket_po: values.get("blanket_po"),
                    notes: values.get("notes"),
                  };
                },
                "Plan line saved.",
              )}
            >
              <Field label="Scope">
                <select
                  className={selectClass}
                  name="scope_type"
                  defaultValue={planLineDraft?.scope_type ?? "nest"}
                >
                  <option value="nest">Nest</option>
                  {canManage && <option value="country">Country-wide</option>}
                  {canManage && <option value="hq">HQ</option>}
                  {canManage && <option value="central">Central</option>}
                  {canManage && <option value="donor_program">Donor program</option>}
                  {canManage && <option value="other">Other</option>}
                </select>
              </Field>

              <Field label="Nest">
                <select
                  className={selectClass}
                  name="nest_id"
                  defaultValue={String(planLineDraft?.nest_id ?? "")}
                >
                  <option value="">Select nest for nest-scoped line</option>
                  {data.nests.map((nest, index) => {
                    const nestId = getNestId(nest);
                    if (nestId === null) return null;
                    if (!canManage && !canRecordNestIds.includes(String(nestId))) return null;
                    return (
                      <option key={`plan-nest-${String(nestId)}-${index}`} value={String(nestId)}>
                        {getNestLabel(nest)}
                      </option>
                    );
                  })}
                </select>
              </Field>

              <Field label="Scope label">
                <input className={inputClass} name="scope_label" defaultValue={planLineDraft?.scope_label ?? ""} placeholder="Optional country or program label" />
              </Field>
              <Field label="Department">
                <input className={inputClass} name="department" defaultValue={planLineDraft?.department ?? ""} />
              </Field>
              <Field label="Team">
                <input className={inputClass} name="team" defaultValue={planLineDraft?.team ?? ""} />
              </Field>
              <Field label="GL code">
                <select className={selectClass} name="gl_code" defaultValue={planLineDraft?.gl_code ?? ""}>
                  <option value="">Select GL code</option>
                  {data.glCodes.map((code, index) => (
                    <option key={`plan-gl-${String(code.gl_code ?? "unknown")}-${index}`} value={String(code.gl_code)}>
                      {code.gl_code} · {code.description}
                    </option>
                  ))}
                </select>
              </Field>
              <Field label="Category">
                <input className={inputClass} name="category" defaultValue={planLineDraft?.category ?? ""} />
              </Field>
              <Field label="Expense type">
                <select className={selectClass} name="expense_type" defaultValue={planLineDraft?.expense_type ?? ""}>
                  <option value="">Select type</option>
                  <option value="recurring">Recurring</option>
                  <option value="one_off">One-off</option>
                  <option value="service_utility">Service / utility</option>
                  <option value="fuel">Fuel</option>
                  <option value="travel">Travel</option>
                  <option value="other">Other</option>
                </select>
              </Field>
              <Field label="Plan line type">
                <input className={inputClass} name="line_type" defaultValue={planLineDraft?.line_type ?? ""} placeholder="Purchase, NTE Budget, Service…" />
              </Field>
              <Field label="Item code">
                <input className={inputClass} name="item_code" defaultValue={planLineDraft?.item_code ?? ""} />
              </Field>
              <Field label="Description">
                <input className={inputClass} name="description" defaultValue={planLineDraft?.description ?? ""} required />
              </Field>
              <Field label="Unit">
                <input className={inputClass} name="unit_measure" defaultValue={planLineDraft?.unit_measure ?? ""} placeholder="Each, litre, month…" />
              </Field>
              <Field label="Planned quantity">
                <input className={inputClass} name="planned_quantity" type="number" min="0" step="0.01" defaultValue={planLineDraft?.planned_quantity ?? ""} />
              </Field>
              <Field label="Planned unit cost">
                <input className={inputClass} name="planned_unit_cost" type="number" min="0" step="0.01" defaultValue={planLineDraft?.planned_unit_cost ?? ""} />
              </Field>
              <Field label="Planned total">
                <input className={inputClass} name="planned_amount" type="number" min="0" step="0.01" defaultValue={planLineDraft?.planned_amount ?? ""} />
              </Field>
              <Field label="Vendor">
                <select className={selectClass} name="vendor_id" defaultValue={String(planLineDraft?.vendor_id ?? "")}>
                  <option value="">Vendor not selected yet</option>
                  {data.vendors.map((vendor, index) => (
                    <option key={`plan-vendor-${String(vendor.vendor_id ?? "unknown")}-${index}`} value={String(vendor.vendor_id)}>
                      {vendor.vendor_name}
                    </option>
                  ))}
                </select>
              </Field>
              <Field label="Vendor name snapshot">
                <input className={inputClass} name="vendor_name_snapshot" defaultValue={planLineDraft?.vendor_name_snapshot ?? ""} placeholder="Use when vendor is not in catalog yet" />
              </Field>
              <Field label="Blanket PO">
                <input className={inputClass} name="blanket_po" defaultValue={planLineDraft?.blanket_po ?? ""} />
              </Field>
              <Field label="Notes" className="sm:col-span-2 xl:col-span-3">
                <textarea className={`${inputClass} min-h-20`} name="notes" defaultValue={planLineDraft?.notes ?? ""} />
              </Field>
              <div className="sm:col-span-2 xl:col-span-3">
                <button className={buttonPrimary} disabled={saving || !canEditCycle}>
                  {planLineDraft ? "Save plan line" : "Add plan line"}
                </button>
              </div>
            </form>
          )}
        </section>

        <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
          <SectionHeading
            eyebrow="Quarter worksheet"
            title="Plan lines"
            description="These country and nest planning rows are separate from recorded expense activities. Planned totals help organize the allocation; activities appear in the expense ledger."
          />
          {data.planLines.length ? (
            <TableWrap>
              <table className="min-w-full border-collapse">
                <thead><tr><Th>Scope</Th><Th>Department / GL</Th><Th>Category / type</Th><Th>Description</Th><Th>Qty / unit</Th><Th>Planned total</Th><Th>Vendor / quotes</Th><Th>Notes</Th><Th>Actions</Th></tr></thead>
                <tbody>
                  {data.planLines.map((line, index) => {
                    const lineQuotes = data.planLineQuotes.filter((quote) => String(quote.plan_line_id) === String(line.plan_line_id));
                    const vendorName = line.vendor_name_snapshot || data.vendors.find((vendor) => String(vendor.vendor_id) === String(line.vendor_id))?.vendor_name;
                    return (
                      <tr key={`plan-line-${String(line.plan_line_id ?? "unknown")}-${index}`}>
                        <Td>{line.nest_id ? nestName(line.nest_id) : text(line.scope_label, "Country-wide")}</Td>
                        <Td><p className="font-semibold text-slate-900">{text(line.department)}</p><p className="mt-1 text-xs text-slate-500">{text(line.gl_code)}</p></Td>
                        <Td><p>{text(line.category)}</p><p className="mt-1 text-xs text-slate-500">{text(line.line_type || line.expense_type)}</p></Td>
                        <Td><p className="font-semibold text-slate-900">{text(line.description)}</p>{line.item_code && <p className="mt-1 text-xs text-slate-500">{line.item_code}</p>}</Td>
                        <Td>{line.planned_quantity == null ? "—" : numberValue(line.planned_quantity)} {text(line.unit_measure, "")}</Td>
                        <Td className="font-bold">{line.planned_amount == null ? "Not entered" : money(line.planned_amount, currency)}</Td>
                        <Td><p>{text(vendorName, "Not selected")}</p>{lineQuotes.map((quote, quoteIndex) => <p key={`plan-quote-${String(quote.plan_line_quote_id ?? quoteIndex)}`} className="mt-1 text-xs text-slate-500">{quote.vendor_name_snapshot}: {quote.total_cost == null ? "cost pending" : money(quote.total_cost, currency)}</p>)}</Td>
                        <Td>{text(line.notes)}</Td>
                        <Td>
                          {canEditCycle && canEditPlanLine(line) ? (
                            <div className="flex flex-col gap-2">
                              <button type="button" className={buttonSecondary} onClick={() => setPlanLineDraft(line)}>Edit</button>
                              <button type="button" className="rounded-xl border border-rose-200 bg-rose-50 px-3 py-2 text-xs font-bold text-rose-800 hover:bg-rose-100" disabled={saving} onClick={() => void submitAction("delete_plan_line", { planLineId: line.plan_line_id })}>Remove</button>
                            </div>
                          ) : <span className="text-xs text-slate-400">View only</span>}
                        </Td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </TableWrap>
          ) : (
            <EmptyState>No plan lines are loaded for this quarter yet. Import the P1 plan or add rows above.</EmptyState>
          )}
        </section>
      </div>
    )}

    {activeTab === "entries" && (
      <div className="space-y-6">
        <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
          <SectionHeading
            eyebrow="Record an activity"
            title="Add an expense or planned activity"
            description="Choose the nest, item, vendor, and amount. The available balance is shown before you save."
          />

          {!selectedCycle ? (
            <EmptyState>
              Select or create a quarter before adding an activity.
            </EmptyState>
          ) : (
            <form
              className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3"
              onSubmit={handleForm(
                "add_expense",
                (form) => {
                  const values = new FormData(form);
                  const itemId = String(values.get("item_id") || "");
                  const item = data.items.find(
                    (row) => String(row.item_id) === itemId,
                  );
                  const vendorId = String(values.get("vendor_id") || "");
                  const vendor = data.vendors.find(
                    (row) => String(row.vendor_id) === vendorId,
                  );
                  const quantity = Number(values.get("quantity") || 1);
                  const unitCost = Number(values.get("unit_cost") || 0);
                  const amount = Number(
                    values.get("amount") || quantity * unitCost,
                  );

                  const quoteDrafts = [1, 2, 3]
                    .map((index) => {
                      const quoteVendorId = String(
                        values.get(`quote_vendor_${index}`) || "",
                      );
                      const quoteUnitCost = Number(
                        values.get(`quote_cost_${index}`) || 0,
                      );

                      return {
                        vendorId: quoteVendorId,
                        unitCost: quoteUnitCost,
                        totalCost: quoteUnitCost * quantity,
                        note: String(
                          values.get(`quote_note_${index}`) || "",
                        ),
                      };
                    })
                    .filter(
                      (quote) => quote.vendorId && quote.unitCost > 0,
                    );

                  return {
                    nest_id: values.get("nest_id"),
                    allocation_id: values.get("allocation_id"),
                    fuel_asset_id: values.get("fuel_asset_id"),
                    expense_date: values.get("expense_date"),
                    item_id: itemId || null,
                    item_code: item?.item_code || values.get("item_code"),
                    description:
                      values.get("description") || item?.item_name || "",
                    vendor_id: vendorId || null,
                    vendor_name:
                      vendor?.vendor_name || values.get("vendor_name") || "",
                    gl_code: values.get("gl_code") || item?.gl_code || "",
                    expense_type:
                      values.get("expense_type") || item?.expense_type || "",
                    unit: values.get("unit") || item?.unit_measure || "",
                    quantity,
                    unit_cost: unitCost,
                    actual_amount: amount,
                    amount,
                    blanket_po: values.get("blanket_po"),
                    comment: values.get("comment"),
                    quotes: quoteDrafts,
                    receiptPhoto: values.get("receipt_photo"),
                    pumpReadingPhoto: values.get("pump_reading_photo"),
                  };
                },
                "Expense submitted for review.",
              )}
            >
              <Field label="Nest">
                <select
                  className={selectClass}
                  name="nest_id"
                  required
                  defaultValue=""
                  onChange={(event) =>
                    setExpenseDraft((current) => ({
                      ...current,
                      nestId: event.target.value,
                      allocationId: "",
                      fuelAssetId: "",
                    }))
                  }
                >
                  <option value="" disabled>
                    Select a nest
                  </option>
                  {data.nests.map((nest, index) => {
                    const nestId = getNestId(nest);
                    if (nestId === null) return null;
                    if (
                      !canManage &&
                      !canRecordNestIds.includes(String(nestId))
                    ) {
                      return null;
                    }

                    return (
                      <option
                        key={`expense-nest-${String(nestId)}-${index}`}
                        value={String(nestId)}
                      >
                        {getNestLabel(nest)}
                      </option>
                    );
                  })}
                </select>
              </Field>

              <Field label="Budget allocation" hint="The selected category and month control the remaining balance.">
                <select className={selectClass} name="allocation_id" value={expenseDraft.allocationId} required onChange={(event) => setExpenseDraft((current) => ({ ...current, allocationId: event.target.value, fuelAssetId: "" }))}>
                  <option value="">Select a category</option>
                  {data.allocationBuckets.filter((bucket) => String(bucket.nest_id) === expenseDraft.nestId).map((bucket, index) => (
                    <option key={`expense-allocation-${bucket.allocation_id}-${index}`} value={bucket.allocation_id}>{bucket.allocation_name}</option>
                  ))}
                </select>
              </Field>

              <Field label="Expense date" hint="Select the actual date spent. The app uses its month for the matching allocation and balance.">
                <input className={inputClass} type="date" name="expense_date" value={expenseDraft.expenseDate} min={quarterMonths[0]?.value} max={quarterMonths[2]?.value ? new Date(Date.UTC(Number(selectedCycle?.fiscal_year), Number(selectedCycle?.quarter) * 3, 0)).toISOString().slice(0, 10) : undefined} onChange={(event) => setExpenseDraft((current) => ({ ...current, expenseDate: event.target.value }))} required />
              </Field>

              {previewBucket && ["fuel_generator", "fuel_vehicle"].includes(String(previewBucket.allocation_type)) && (
                <Field
                  label={previewBucket.allocation_type === "fuel_generator" ? "Genset" : "Specific vehicle"}
                  hint={previewBucket.allocation_type === "fuel_vehicle" ? "Choose the registered vehicle from this list; vehicle details cannot be typed in." : "Choose the registered generator for this fuel purchase."}
                >
                  <select className={selectClass} name="fuel_asset_id" value={expenseDraft.fuelAssetId} required onChange={(event) => setExpenseDraft((current) => ({ ...current, fuelAssetId: event.target.value }))}>
                    <option value="">{previewBucket.allocation_type === "fuel_generator" ? "Select the genset" : "Select the specific vehicle"}</option>
                    {!availableExpenseFuelAssets.length && <option value="" disabled>No registered {expenseFuelAssetType === "vehicle" ? "vehicles" : "generators"} available for this nest</option>}
                    {availableExpenseFuelAssets.map((asset, index) => (
                      <option key={`fuel-asset-expense-${asset.asset_id}-${index}`} value={asset.asset_id}>{asset.identifier}{asset.model ? ` · ${asset.model}` : ""}</option>
                    ))}
                  </select>
                </Field>
              )}

              {expenseFuelAssetType && <FuelReceiptFields />}

              <Field
                label="Catalog item"
                hint="Choose the country catalog item for this expense."
              >
                <select
                  className={selectClass}
                  name="item_id"
                  defaultValue=""
                  required
                >
                  <option value="">Choose an item</option>
                  {data.items.map((item, index) => (
                    <option
                      key={`item-${String(item.item_id ?? "unknown")}-${index}`}
                      value={item.item_id}
                    >
                      {item.item_code ? `${item.item_code} · ` : ""}
                      {item.item_name}
                    </option>
                  ))}
                </select>
              </Field>

              <Field label="Vendor">
                <select
                  className={selectClass}
                  name="vendor_id"
                  defaultValue=""
                  required
                >
                  <option value="">Select a vendor from this country</option>
                  {data.vendors.map((vendor, index) => (
                    <option
                      key={`vendor-${String(vendor.vendor_id ?? "unknown")}-${index}`}
                      value={vendor.vendor_id}
                    >
                      {vendor.vendor_name}
                    </option>
                  ))}
                </select>
              </Field>

              <Field label="Vendor not listed?">
                <div className="flex min-h-11 items-center rounded-xl border border-slate-200 bg-slate-50 px-3.5 py-2.5 text-sm leading-5 text-slate-600">
                  Add the vendor in Country catalogs, then select it here.
                </div>
              </Field>

              <Field label="Activity / description" className="sm:col-span-2 xl:col-span-3">
                <textarea
                  className={`${inputClass} min-h-24 resize-y`}
                  name="description"
                  placeholder="Describe what was purchased or the fuel use…"
                  required
                />
              </Field>

              <Field label="GL code">
                <select
                  className={selectClass}
                  name="gl_code"
                  defaultValue=""
                >
                  <option value="">Select GL code</option>
                  {data.glCodes.map((code, index) => (
                    <option
                      key={`gl-code-${String(code.gl_code ?? "unknown")}-${index}`}
                      value={code.gl_code}
                    >
                      {code.gl_code} · {code.description}
                    </option>
                  ))}
                </select>
              </Field>

              <Field label="Expense type">
                <select
                  className={selectClass}
                  name="expense_type"
                  defaultValue=""
                >
                  <option value="">Select type</option>
                  <option value="recurring">Recurring</option>
                  <option value="one_off">One-off</option>
                  <option value="discretionary">Discretionary</option>
                  <option value="non_discretionary">
                    Non-discretionary
                  </option>
                </select>
              </Field>

              <Field label="Unit">
                <input
                  className={inputClass}
                  name="unit"
                  placeholder="Each, litre, day…"
                />
              </Field>

              <Field label="Quantity">
                <input
                  className={inputClass}
                  name="quantity"
                  type="number"
                  min="0"
                  step="0.01"
                  defaultValue="1"
                  onChange={(event) =>
                    setExpenseDraft((current) => ({
                      ...current,
                      quantity: event.target.value,
                    }))
                  }
                />
              </Field>

              <Field label="Unit cost">
                <input
                  className={inputClass}
                  name="unit_cost"
                  type="number"
                  min="0"
                  step="0.01"
                  placeholder="0.00"
                  onChange={(event) =>
                    setExpenseDraft((current) => ({
                      ...current,
                      unitCost: event.target.value,
                    }))
                  }
                />
              </Field>

              <Field
                label="Total amount"
                hint={`Currency: ${currency || "quarter currency"}`}
              >
                <input
                  className={inputClass}
                  name="amount"
                  type="number"
                  min="0"
                  step="0.01"
                  placeholder="Enter total, or leave blank to use quantity × unit cost"
                  onChange={(event) =>
                    setExpenseDraft((current) => ({
                      ...current,
                      amount: event.target.value,
                    }))
                  }
                />
              </Field>

              <Field label="Blanket PO">
                <input
                  className={inputClass}
                  name="blanket_po"
                  placeholder="Optional PO reference"
                />
              </Field>

              <Field
                label="Comment"
                className="sm:col-span-2 xl:col-span-3"
              >
                <textarea
                  className={`${inputClass} min-h-24 resize-y`}
                  name="comment"
                  placeholder="Add context for Finance and reviewers"
                />
              </Field>

              <div className="sm:col-span-2 xl:col-span-3">
                <details className="rounded-xl border border-slate-200 bg-slate-50 p-4">
                  <summary className="cursor-pointer text-sm font-bold text-slate-800">
                    Add alternative vendor quotes
                  </summary>
                  <p className="mt-1 text-xs text-slate-500">
                    Enter up to three alternatives for comparison.
                  </p>

                  <div className="mt-4 grid gap-3 sm:grid-cols-3">
                    {[1, 2, 3].map((index) => (
                      <div
                        key={index}
                        className="space-y-2 rounded-xl border border-slate-200 bg-white p-3"
                      >
                        <p className="text-xs font-bold uppercase tracking-wide text-slate-500">
                          Quote {index}
                        </p>
                        <select
                          className={selectClass}
                          name={`quote_vendor_${index}`}
                          defaultValue=""
                        >
                          <option value="">Choose vendor</option>
                          {data.vendors.map((vendor, vendorIndex) => (
                            <option
                              key={`quote-vendor-${String(vendor.vendor_id ?? "unknown")}-${vendorIndex}`}
                              value={String(vendor.vendor_id ?? "")}
                            >
                              {vendor.vendor_name}
                            </option>
                          ))}
                        </select>
                        <input
                          className={inputClass}
                          name={`quote_cost_${index}`}
                          type="number"
                          min="0"
                          step="0.01"
                          placeholder="Unit cost"
                        />
                        <input
                          className={inputClass}
                          name={`quote_note_${index}`}
                          placeholder="Note"
                        />
                      </div>
                    ))}
                  </div>
                </details>
              </div>

              <div className="flex flex-wrap items-center justify-between gap-4 rounded-2xl bg-violet-50 p-4 sm:col-span-2 xl:col-span-3">
                <div>
                  <p className="text-sm font-bold text-violet-950">
                    {expenseDraft.nestId
                      ? `${nestName(expenseDraft.nestId)} · ${text(previewBucket?.allocation_name, "Select a budget")}`
                      : "Balance preview"}
                  </p>
                  <p className="mt-1 text-xs leading-5 text-violet-800">
                    {expenseDraft.nestId && expenseDraft.expenseDate
                      ? `For ${quarterMonths.find((month) => month.value.slice(0, 7) === previewMonth)?.label ?? "this month"}: ${money(previewAllocated, currency)} allocated, ${money(previewCommitted, currency)} committed, ${money(previewRemaining, currency)} remaining. This request: ${money(previewAmount, currency)}; ${expenseFuelAssetType ? "balance after approval" : "balance after submission"}: ${money(previewAfterRequest, currency)}.`
                      : "Select a nest, budget category, and actual expense date to see the matching monthly balance."}
                  </p>
                </div>
                <button className={buttonPrimary} disabled={saving}>
                  {saving ? (expenseFuelAssetType ? "Scanning and submitting…" : "Submitting…") : expenseFuelAssetType ? "Send to nest lead" : "Submit for review"}
                </button>
              </div>
            </form>
          )}
        </section>

        <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
          <SectionHeading
            eyebrow="Quarter ledger"
            title="Recorded activities"
            description="Assigned nest leads review fuel from their dashboard. Finance and country managers review other entries."
          />

          {cycleEntries.length ? (
            <TableWrap>
              <table className="min-w-full border-collapse">
                <thead>
                  <tr>
                    <Th>Nest</Th>
                    <Th>Expense date</Th>
                    <Th>Budget allocation</Th>
                    <Th>Activity</Th>
                    <Th>Vendor</Th>
                    <Th>GL / Category</Th>
                    <Th>Amount</Th>
                    <Th>Evidence</Th>
                    <Th>Status</Th>
                    <Th>Review</Th>
                  </tr>
                </thead>
                <tbody>
                  {cycleEntries.map((entry, index) => (
                    <tr key={`expense-entry-${String(entry.expense_id ?? "unknown")}-${index}`}>
                      <Td className="font-semibold text-slate-900">
                        {nestName(entry.nest_id)}
                      </Td>
                      <Td>{text(entry.expense_date ?? String(entry.created_at ?? "").slice(0, 10))}</Td>
                      <Td>
                        <p>{text(data.allocationBuckets.find((bucket) => String(bucket.allocation_id) === String(entry.allocation_id))?.allocation_name, "Legacy / unassigned")}</p>
                        {entry.fuel_asset_id && <p className="mt-1 text-xs text-slate-500">{text(data.fuelAssets.find((asset) => String(asset.asset_id) === String(entry.fuel_asset_id))?.identifier)}</p>}
                      </Td>
                      <Td>
                        <p className="font-semibold text-slate-900">
                          {text(entry.description)}
                        </p>
                        {entry.comment && (
                          <p className="mt-1 max-w-xs text-xs text-slate-500">
                            {entry.comment}
                          </p>
                        )}
                      </Td>
                      <Td>{text(entry.vendor_name_snapshot ?? entry.vendor_name)}</Td>
                      <Td>
                        <p>{text(entry.gl_code)}</p>
                        <p className="text-xs text-slate-500">
                          {text(entry.summary_group || entry.category)}
                        </p>
                      </Td>
                      <Td className="font-bold text-slate-900">
                        {money(
                          entry.actual_amount ??
                            entry.amount ??
                            entry.total_cost,
                          currency,
                        )}
                      </Td>
                      <Td><ExpenseEvidence entry={entry} currency={currency} /></Td>
                      <Td>
                        {awaitsNestLead(entry) ? (
                          <span className="text-xs font-semibold text-amber-800">Awaiting nest lead</span>
                        ) : <StatusPill status={entry.status} />}
                      </Td>
                      <Td>
                        {canManage && !awaitsNestLead(entry) &&
                        ["open", "in_review"].includes(String(selectedCycle?.status)) &&
                        ["planned", "in_review"].includes(String(entry.status)) ? (
                          <div className="flex min-w-52 flex-col gap-2">
                            <input
                              className={inputClass}
                              type="number"
                              min="0"
                              step="0.01"
                              placeholder="Actual amount"
                              defaultValue={entry.actual_amount ?? entry.amount ?? ""}
                              id={`actual-${entry.expense_id}`}
                            />
                            <input
                              className={inputClass}
                              placeholder="Review note"
                              defaultValue={entry.review_note ?? ""}
                              id={`review-note-${entry.expense_id}`}
                            />
                            <p className="text-xs leading-5 text-slate-500">
                              If the actual cost exceeds available allocation,
                              explain the overrun in the review note.
                            </p>
                            <div className="flex gap-2">
                              <button
                                type="button"
                                className="rounded-lg bg-emerald-700 px-3 py-2 text-xs font-bold text-white hover:bg-emerald-800"
                                disabled={saving}
                                onClick={() =>
                                  void submitAction("review_expense", {
                                    expenseId: entry.expense_id,
                                    status: "approved",
                                    actualAmount:
                                      (
                                        document.getElementById(
                                          `actual-${entry.expense_id}`,
                                        ) as HTMLInputElement
                                      )?.value || null,
                                    reviewNote: (
                                      document.getElementById(
                                        `review-note-${entry.expense_id}`,
                                      ) as HTMLInputElement
                                    )?.value,
                                  })
                                }
                              >
                                Approve
                              </button>
                              <button
                                type="button"
                                className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs font-bold text-rose-800 hover:bg-rose-100"
                                disabled={saving}
                                onClick={() =>
                                  void submitAction("review_expense", {
                                    expenseId: entry.expense_id,
                                    status: "rejected",
                                    reviewNote: (
                                      document.getElementById(
                                        `review-note-${entry.expense_id}`,
                                      ) as HTMLInputElement
                                    )?.value,
                                  })
                                }
                              >
                                Return
                              </button>
                            </div>
                          </div>
                        ) : (
                          <span className="text-xs font-semibold text-slate-500">
                            {entry.status === "approved" || entry.status === "actual"
                              ? "Reviewed"
                              : entry.status === "rejected"
                                ? "Returned"
                                : "No action"}
                            {entry.review_note && <span className="mt-1 block max-w-xs font-normal">{text(entry.review_note)}</span>}
                          </span>
                        )}
                      </Td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </TableWrap>
          ) : (
            <EmptyState>
              No activities have been entered for this quarter yet.
            </EmptyState>
          )}
        </section>
      </div>
    )}

    {activeTab === "budgets" && (
      <div className="space-y-6">
        {canManage && (
          <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
            <SectionHeading
              eyebrow="Detailed plan"
              title="Add a budget line"
              description="Capture the sheet’s planning details by scope, department, GL code, category, quantity, and blanket PO."
            />

            <form
              className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3"
              onSubmit={handleForm(
                "save_budget_line",
                (form) => {
                  const values = new FormData(form);

                  return {
                    scope_type: values.get("scope_type"),
                    scope_label: values.get("scope_label"),
                    nest_id: values.get("nest_id") || null,
                    department: values.get("department"),
                    team: values.get("team"),
                    gl_code: values.get("gl_code"),
                    category: values.get("category"),
                    summary_group: values.get("summary_group"),
                    budget_amount: Number(
                      values.get("budget_amount") || 0,
                    ),
                    blanket_po: values.get("blanket_po"),
                    quantity: Number(values.get("qty") || 0),
                    unit_measure: values.get("unit"),
                    unit_cost: Number(values.get("cost") || 0),
                    notes: values.get("notes"),
                  };
                },
                "Budget line saved.",
              )}
            >
              <Field label="Scope">
                <select
                  className={selectClass}
                  name="scope_type"
                  defaultValue="nest"
                >
                  <option value="nest">Nest</option>
                  <option value="country">Country</option>
                </select>
              </Field>

              <Field label="Scope label">
                <input
                  className={inputClass}
                  name="scope_label"
                  placeholder="e.g. Nairobi Nest"
                />
              </Field>

              <Field label="Nest">
                <select
                  className={selectClass}
                  name="nest_id"
                  defaultValue=""
                >
                  <option value="">No specific nest</option>
                  {data.nests.map((nest, index) => {
                    const nestId = getNestId(nest);
                    if (nestId === null) return null;

                    return (
                      <option
                        key={`budget-nest-${String(nestId)}-${index}`}
                        value={String(nestId)}
                      >
                        {getNestLabel(nest)}
                      </option>
                    );
                  })}
                </select>
              </Field>

              <Field label="Department">
                <input
                  className={inputClass}
                  name="department"
                  placeholder="Facilities, Operations…"
                />
              </Field>

              <Field label="Team">
                <input
                  className={inputClass}
                  name="team"
                  placeholder="Team or cost centre"
                />
              </Field>

              <Field label="GL code">
                <select
                  className={selectClass}
                  name="gl_code"
                  required
                  defaultValue=""
                >
                  <option value="">Select GL code</option>
                  {data.glCodes.map((code, index) => (
                    <option
                      key={`gl-code-${String(code.gl_code ?? "unknown")}-${index}`}
                      value={code.gl_code}
                    >
                      {code.gl_code} · {code.description}
                    </option>
                  ))}
                </select>
              </Field>

              <Field label="Category">
                <input
                  className={inputClass}
                  name="category"
                  placeholder="Category"
                  required
                />
              </Field>

              <Field label="Summary group">
                <input
                  className={inputClass}
                  name="summary_group"
                  placeholder="COGS, OPEX, Capex…"
                />
              </Field>

              <Field label="Budget amount">
                <input
                  className={inputClass}
                  name="budget_amount"
                  type="number"
                  min="0"
                  step="0.01"
                  required
                />
              </Field>

              <Field label="Blanket PO">
                <input
                  className={inputClass}
                  name="blanket_po"
                  placeholder="Optional PO reference"
                />
              </Field>

              <Field label="Quantity">
                <input
                  className={inputClass}
                  name="qty"
                  type="number"
                  min="0"
                  step="0.01"
                />
              </Field>

              <Field label="Unit">
                <input
                  className={inputClass}
                  name="unit"
                  placeholder="Each, litre, month…"
                />
              </Field>

              <Field label="Unit cost">
                <input
                  className={inputClass}
                  name="cost"
                  type="number"
                  min="0"
                  step="0.01"
                />
              </Field>

              <Field label="Notes" className="sm:col-span-2 xl:col-span-3">
                <textarea
                  className={`${inputClass} min-h-20`}
                  name="notes"
                  placeholder="Planning notes"
                />
              </Field>

              <div className="sm:col-span-2 xl:col-span-3">
                <button
                  className={buttonPrimary}
                  disabled={saving || !selectedCycle}
                >
                  Save budget line
                </button>
              </div>
            </form>
          </section>
        )}

        <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
          <SectionHeading
            eyebrow="Budget tracking"
            title="Budget versus recorded expenses"
            description="Variance is budget amount minus matching expense entries, grouped by GL code or summary group."
          />

          {budgetVarianceRows.length ? (
            <TableWrap>
              <table className="min-w-full border-collapse">
                <thead>
                  <tr>
                    <Th>Scope</Th>
                    <Th>Department / Team</Th>
                    <Th>GL / Category</Th>
                    <Th>Budget</Th>
                    <Th>Recorded</Th>
                    <Th>Variance</Th>
                    <Th>Blanket PO</Th>
                  </tr>
                </thead>
                <tbody>
                  {budgetVarianceRows.map((line, index) => (
                    <tr key={`budget-line-${String(line.budget_id ?? "unknown")}-${index}`}>
                      <Td className="font-semibold text-slate-900">
                        {text(
                          line.scope_label ||
                            (line.nest_id
                              ? nestName(line.nest_id)
                              : line.scope_type),
                        )}
                      </Td>
                      <Td>
                        {text(line.department)}
                        <p className="text-xs text-slate-500">
                          {text(line.team)}
                        </p>
                      </Td>
                      <Td>
                        {text(line.gl_code)}
                        <p className="text-xs text-slate-500">
                          {text(line.summary_group || line.category)}
                        </p>
                      </Td>
                      <Td>{money(line.budget_amount, currency)}</Td>
                      <Td>{money(line.spent, currency)}</Td>
                      <Td
                        className={
                          line.variance < 0
                            ? "font-bold text-rose-700"
                            : "font-bold text-emerald-700"
                        }
                      >
                        {money(line.variance, currency)}
                      </Td>
                      <Td>{text(line.blanket_po)}</Td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </TableWrap>
          ) : (
            <EmptyState>
              No detailed budget lines have been entered for this quarter.
            </EmptyState>
          )}
        </section>
      </div>
    )}

    {activeTab === "fuel" && (
      <div className="space-y-6">
        {canManage && (
          <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
            <SectionHeading
              eyebrow="Fuel register"
              title="Add a vehicle or generator"
              description="Maintain country fuel assets for vehicle, generator, and fuel card planning."
            />

            <form
              className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3"
              onSubmit={handleForm(
                "add_fuel_asset",
                (form) => {
                  const values = new FormData(form);

                  return {
                    identifier: values.get("identifier"),
                    asset_type: values.get("asset_type"),
                    nest_id: values.get("nest_id") || null,
                    model: values.get("model"),
                    purpose: values.get("purpose"),
                    fuel_type: values.get("fuel_type"),
                    vendor_name: values.get("vendor_name"),
                    consumption_rate: Number(values.get("consumption_rate") || 0),
                    consumption_basis: values.get("consumption_basis"),
                    notes: values.get("notes"),
                  };
                },
                "Fuel asset added.",
              )}
            >
              <Field label="Vehicle plate / asset identifier">
                <input
                  className={inputClass}
                  name="identifier"
                  placeholder="Registration or generator ID"
                  required
                />
              </Field>

              <Field label="Asset type">
                <select
                  className={selectClass}
                  name="asset_type"
                  defaultValue="vehicle"
                >
                  <option value="vehicle">Vehicle</option>
                  <option value="generator">Generator</option>
                  <option value="fuel_card">Fuel card</option>
                </select>
              </Field>

              <Field label="Nest">
                <select
                  className={selectClass}
                  name="nest_id"
                  defaultValue=""
                >
                  <option value="">Country-wide / unassigned</option>
                  {data.nests.map((nest, index) => {
                    const nestId = getNestId(nest);
                    if (nestId === null) return null;

                    return (
                      <option
                        key={`fuel-nest-${String(nestId)}-${index}`}
                        value={String(nestId)}
                      >
                        {getNestLabel(nest)}
                      </option>
                    );
                  })}
                </select>
              </Field>

              <Field label="Make and model">
                <input
                  className={inputClass}
                  name="model"
                  placeholder="Toyota Hiace, 150 kVA generator…"
                />
              </Field>

              <Field label="Purpose">
                <input
                  className={inputClass}
                  name="purpose"
                  placeholder="Operational purpose"
                />
              </Field>

              <Field label="Fuel type">
                <input className={inputClass} name="fuel_type" placeholder="Diesel, petrol, electric…" />
              </Field>

              <Field label="Default vendor">
                <select className={selectClass} name="vendor_name" defaultValue="">
                  <option value="">Select vendor</option>
                  {data.vendors.map((vendor, index) => (
                    <option key={`asset-vendor-${String(vendor.vendor_id)}-${index}`} value={String(vendor.vendor_name)}>{vendor.vendor_name}</option>
                  ))}
                </select>
              </Field>

              <Field label="Consumption rate">
                <input className={inputClass} name="consumption_rate" type="number" min="0" step="0.01" defaultValue="0" />
              </Field>

              <Field label="Rate basis">
                <select className={selectClass} name="consumption_basis" defaultValue="per_100km">
                  <option value="per_100km">Litres per 100 km</option>
                  <option value="per_hour">Litres per generator hour</option>
                </select>
              </Field>

              <Field label="Notes">
                <input className={inputClass} name="notes" placeholder="Fuel card, operational notes…" />
              </Field>

              <div className="sm:col-span-2 xl:col-span-3">
                <button
                  className={buttonPrimary}
                  disabled={saving || !selectedCycle}
                >
                  Add fuel asset
                </button>
              </div>
            </form>
          </section>
        )}

        {selectedCycle && canEditCycle && (
          <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
            <SectionHeading
              eyebrow="Quarter fuel plan"
              title="Submit or update the quarter fuel request"
              description="Choose a vehicle or generator, its nest, the country vendor, usage, consumption rate and price. The application calculates the quarter estimate and saves it for everyone with access to this quarter."
            />

            <form
              className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3"
              onSubmit={handleForm(
                "save_fuel_plan",
                (form) => {
                  const values = new FormData(form);

                  return {
                    asset_id: values.get("asset_id"),
                    nest_id: values.get("nest_id"),
                    vendor_id: values.get("vendor_id") || null,
                    projected_monthly_activity: Number(values.get("monthly_activity") || 0),
                    cost_per_litre: Number(
                      values.get("cost_per_litre") || 0,
                    ),
                    consumption_rate: Number(values.get("consumption_rate") || 0),
                    consumption_basis: values.get("consumption_basis"),
                    notes: values.get("notes"),
                  };
                },
                "Fuel plan saved.",
              )}
            >
              <Field label="Vehicle / generator / fuel card">
                <select
                  className={selectClass}
                  name="asset_id"
                  required
                  defaultValue=""
                >
                  <option value="" disabled>
                    Select an asset
                  </option>
                  {data.fuelAssets.map((asset, index) => (
                    <option
                      key={`fuel-asset-${String(asset.asset_id ?? "unknown")}-${index}`}
                      value={asset.asset_id}
                    >
                      {asset.identifier || "Fuel asset"}
                      {asset.model ? ` · ${asset.model}` : ""}
                    </option>
                  ))}
                </select>
              </Field>

              <Field label="Nest">
                <select className={selectClass} name="nest_id" required defaultValue="">
                  <option value="">Select the nest for this request</option>
                  {data.nests.map((nest, index) => {
                    const nestId = getNestId(nest);
                    if (nestId === null) return null;
                    if (!canManage && !canRecordNestIds.includes(String(nestId))) return null;
                    return <option key={`fuel-plan-nest-${String(nestId)}-${index}`} value={String(nestId)}>{getNestLabel(nest)}</option>;
                  })}
                </select>
              </Field>

              <Field label="Country fuel vendor">
                <select
                  className={selectClass}
                  name="vendor_id"
                  required
                  defaultValue=""
                >
                  <option value="">Select vendor</option>
                  {data.vendors.map((vendor, index) => (
                    <option
                      key={`vendor-${String(vendor.vendor_id ?? "unknown")}-${index}`}
                      value={vendor.vendor_id}
                    >
                      {vendor.vendor_name}
                    </option>
                  ))}
                </select>
              </Field>

              <Field label="Fuel type / usage basis">
                <select className={selectClass} name="consumption_basis" defaultValue="per_100km">
                  <option value="per_100km">Vehicle · litres per 100 km</option>
                  <option value="per_hour">Generator · litres per hour</option>
                </select>
              </Field>

              <Field label="Consumption rate">
                <input
                  className={inputClass}
                  name="consumption_rate"
                  type="number"
                  min="0"
                  step="0.01"
                  required
                />
              </Field>

              <Field label="Monthly km or generator hours">
                <input
                  className={inputClass}
                  name="monthly_activity"
                  type="number"
                  min="0"
                  step="0.01"
                  required
                  placeholder="Enter monthly kilometres or hours"
                />
              </Field>

              <Field label="Cost per litre">
                <input
                  className={inputClass}
                  name="cost_per_litre"
                  type="number"
                  min="0"
                  step="0.01"
                  required
                />
              </Field>

              <Field label="Request notes">
                <input
                  className={inputClass}
                  name="notes"
                  placeholder="Purpose, route, operational context…"
                />
              </Field>

              <div className="sm:col-span-2 xl:col-span-3">
                <button
                  className={buttonPrimary}
                  disabled={saving || !selectedCycle}
                >
                  Save fuel plan
                </button>
              </div>
            </form>
          </section>
        )}

        {data.fuelPlans.length > 0 && (
          <section className="rounded-2xl border border-amber-200 bg-amber-50 p-5">
            <SectionHeading
              eyebrow="Fuel forecast"
              title="Quarterly plans are estimates"
              description="Record each vehicle or genset fuel purchase as an expense in Activities & expenses. That entry is assigned to its monthly fuel allocation and updates the remaining balance. Fuel plans remain forecasts and do not deduct from the allocation."
            />
          </section>
        )}

        <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
          <SectionHeading
            eyebrow="Country assets"
            title="Fuel assets"
            description="Vehicles, generators, and fuel cards configured for this country."
          />

          {data.fuelAssets.length ? (
            <TableWrap>
              <table className="min-w-full border-collapse">
                <thead>
                  <tr>
                    <Th>Asset</Th>
                    <Th>Type</Th>
                    <Th>Nest</Th>
                    <Th>Identifier</Th>
                    <Th>Purpose</Th>
                    <Th>Status</Th>
                  </tr>
                </thead>
                <tbody>
                  {data.fuelAssets.map((asset, index) => (
                    <tr key={`fuel-asset-${String(asset.asset_id ?? "unknown")}-${index}`}>
                      <Td className="font-semibold text-slate-900">
                        {text(asset.model || asset.identifier)}
                      </Td>
                      <Td>{text(asset.asset_type)}</Td>
                      <Td>
                        {asset.nest_id
                          ? nestName(asset.nest_id)
                          : "Country-wide"}
                      </Td>
                      <Td>{text(asset.identifier)}</Td>
                      <Td>{text(asset.purpose)}</Td>
                      <Td>
                        <StatusPill status={asset.is_active ? "active" : "inactive"} />
                      </Td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </TableWrap>
          ) : (
            <EmptyState>
              No fuel assets have been added for this country.
            </EmptyState>
          )}
        </section>
      </div>
    )}

    {activeTab === "catalog" && (
      <div className="grid gap-6 xl:grid-cols-3">
        {canManage && (
          <>
            <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
              <SectionHeading
                eyebrow="Country catalog"
                title="Add vendor"
                description="Vendors are selectable by users working in this country."
              />

              <form
                className="space-y-3"
                onSubmit={handleForm(
                  "add_vendor",
                  (form) => {
                    const values = new FormData(form);

                    return {
                      vendor_name: values.get("vendor_name"),
                      vendor_code: values.get("vendor_code"),
                      contact_name: values.get("contact_name"),
                      phone: values.get("phone"),
                      email: values.get("email"),
                      notes: values.get("notes"),
                    };
                  },
                  "Vendor added to the country list.",
                )}
              >
                <Field label="Vendor name">
                  <input
                    className={inputClass}
                    name="vendor_name"
                    required
                  />
                </Field>

                <Field label="Vendor code">
                  <input className={inputClass} name="vendor_code" />
                </Field>

                <Field label="Contact name">
                  <input className={inputClass} name="contact_name" />
                </Field>

                <Field label="Phone">
                  <input className={inputClass} name="phone" />
                </Field>

                <Field label="Email">
                  <input
                    className={inputClass}
                    name="email"
                    type="email"
                  />
                </Field>

                <Field label="Notes">
                  <textarea
                    className={`${inputClass} min-h-20`}
                    name="notes"
                  />
                </Field>

                <button className={buttonPrimary} disabled={saving}>
                  Add vendor
                </button>
              </form>
            </section>

            <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
              <SectionHeading
                eyebrow="Country catalog"
                title="Add item"
                description="Store country-specific items, codes, units, and summary group."
              />

              <form
                className="space-y-3"
                onSubmit={handleForm(
                  "add_item",
                  (form) => {
                    const values = new FormData(form);

                    return {
                      item_code: values.get("item_code"),
                      item_name: values.get("item_name"),
                      category: values.get("category"),
                      department: values.get("department"),
                      gl_code: values.get("gl_code"),
                      expense_type: values.get("expense_type"),
                      unit_measure: values.get("unit_measure"),
                      summary_group: values.get("summary_group"),
                    };
                  },
                  "Item added to the country catalog.",
                )}
              >
                <Field label="Item code">
                  <input className={inputClass} name="item_code" />
                </Field>

                <Field label="Item name">
                  <input
                    className={inputClass}
                    name="item_name"
                    required
                  />
                </Field>

                <Field label="Category">
                  <input className={inputClass} name="category" />
                </Field>

                <Field label="Department">
                  <input className={inputClass} name="department" />
                </Field>

                <Field label="GL code">
                  <select
                    className={selectClass}
                    name="gl_code"
                    defaultValue=""
                  >
                    <option value="">Select GL code</option>
                    {data.glCodes.map((code, index) => (
                      <option
                        key={`gl-code-${String(code.gl_code ?? "unknown")}-${index}`}
                        value={code.gl_code}
                      >
                        {code.gl_code} · {code.description}
                      </option>
                    ))}
                  </select>
                </Field>

                <Field label="Expense type">
                  <select
                    className={selectClass}
                    name="expense_type"
                    defaultValue=""
                  >
                    <option value="">Select type</option>
                    <option value="recurring">Recurring</option>
                    <option value="one_off">One-off</option>
                    <option value="discretionary">Discretionary</option>
                    <option value="non_discretionary">
                      Non-discretionary
                    </option>
                  </select>
                </Field>

                <Field label="Unit of measure">
                  <input
                    className={inputClass}
                    name="unit_measure"
                    placeholder="Each, litre, day…"
                  />
                </Field>

                <Field label="Summary group">
                  <input
                    className={inputClass}
                    name="summary_group"
                    placeholder="COGS, OPEX, Capex…"
                  />
                </Field>

                <button className={buttonPrimary} disabled={saving}>
                  Add item
                </button>
              </form>
            </section>

            <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
              <SectionHeading
                eyebrow="Country catalog"
                title="Add GL code"
                description="Finance can use GL codes to organise budget and expense analysis."
              />

              <form
                className="space-y-3"
                onSubmit={handleForm(
                  "add_gl_code",
                  (form) => {
                    const values = new FormData(form);

                    return {
                      gl_code: values.get("gl_code"),
                      description: values.get("description"),
                      category: values.get("category"),
                      summary_group: values.get("summary_group"),
                    };
                  },
                  "GL code added.",
                )}
              >
                <Field label="GL code">
                  <input
                    className={inputClass}
                    name="gl_code"
                    required
                  />
                </Field>

                <Field label="Description">
                  <input
                    className={inputClass}
                    name="description"
                    required
                  />
                </Field>

                <Field label="Category">
                  <input className={inputClass} name="category" />
                </Field>

                <Field label="Summary group">
                  <input
                    className={inputClass}
                    name="summary_group"
                  />
                </Field>

                <button className={buttonPrimary} disabled={saving}>
                  Add GL code
                </button>
              </form>
            </section>
          </>
        )}

        <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm xl:col-span-3">
          <SectionHeading
            eyebrow="Available choices"
            title="Country vendors, items, and GL codes"
            description="These lists are available in the expense entry forms for the selected country."
          />

          <div className="grid gap-5 lg:grid-cols-3">
            <div>
              <h3 className="mb-3 text-sm font-bold text-slate-900">
                Vendors
              </h3>

              {data.vendors.length ? (
                <ul className="space-y-2">
                  {data.vendors.map((vendor, index) => (
                    <li
                      key={`vendor-${String(vendor.vendor_id ?? "unknown")}-${index}`}
                      className="rounded-xl border border-slate-200 px-3 py-2.5"
                    >
                      <p className="text-sm font-semibold text-slate-900">
                        {vendor.vendor_name}
                      </p>
                      <p className="mt-0.5 text-xs text-slate-500">
                        {text(vendor.vendor_code, "No vendor code")}
                      </p>
                    </li>
                  ))}
                </ul>
              ) : (
                <EmptyState>No vendors have been added.</EmptyState>
              )}
            </div>

            <div>
              <h3 className="mb-3 text-sm font-bold text-slate-900">
                Items
              </h3>

              {data.items.length ? (
                <ul className="space-y-2">
                  {data.items.map((item, index) => (
                    <li
                      key={`item-${String(item.item_id ?? "unknown")}-${index}`}
                      className="rounded-xl border border-slate-200 px-3 py-2.5"
                    >
                      <p className="text-sm font-semibold text-slate-900">
                        {item.item_code ? `${item.item_code} · ` : ""}
                        {item.item_name}
                      </p>
                      <p className="mt-0.5 text-xs text-slate-500">
                        {[
                          item.category,
                          item.gl_code,
                          item.unit_measure,
                        ]
                          .filter(Boolean)
                          .join(" · ") || "No category details"}
                      </p>
                    </li>
                  ))}
                </ul>
              ) : (
                <EmptyState>No items have been added.</EmptyState>
              )}
            </div>

            <div>
              <h3 className="mb-3 text-sm font-bold text-slate-900">
                GL codes
              </h3>

              {data.glCodes.length ? (
                <ul className="space-y-2">
                  {data.glCodes.map((code, index) => (
                    <li
                      key={`gl-code-${String(code.gl_code ?? "unknown")}-${index}`}
                      className="rounded-xl border border-slate-200 px-3 py-2.5"
                    >
                      <p className="text-sm font-semibold text-slate-900">
                        {code.gl_code}
                      </p>
                      <p className="mt-0.5 text-xs text-slate-500">
                        {text(code.description)}
                      </p>
                    </li>
                  ))}
                </ul>
              ) : (
                <EmptyState>No GL codes have been added.</EmptyState>
              )}
            </div>
          </div>
        </section>
      </div>
    )}

    {isFinance && activeTab !== "overview" && (
      <p className="mt-6 rounded-xl border border-blue-100 bg-blue-50 px-4 py-3 text-xs leading-5 text-blue-900">
        Finance view: use the country and quarter selectors to review data.
        Updates to allocations, catalogs, and fuel plans are available to
        users whose account has country management permission.
      </p>
    )}

    <footer className="mt-8 border-t border-slate-200 pt-4 text-xs leading-5 text-slate-500">
      Amounts are shown in the selected quarter’s currency. USD comparisons use
      the stored exchange rate. Confirm the exchange rate and source values
      before using the comparisons for financial reporting.
    </footer>
  </main>
);
}
