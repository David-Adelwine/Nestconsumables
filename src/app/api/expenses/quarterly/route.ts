import { createHash } from "node:crypto";
import { NextResponse } from "next/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { createClient } from "@/lib/supabase/server";
import { EXPENSE_EVIDENCE_BUCKET, isMissingReceiptColumn, signExpenseEvidence } from "@/lib/expenses/evidence";
import { awaitsNestLead, countsTowardSpend } from "@/lib/expenses/expense-status";
import { scanFuelReceipt } from "@/lib/expenses/scan-fuel-receipt";
import type { WorkbookCost } from "@/lib/expenses/workbook-costs";
import { isWorkbookStockLine } from "@/lib/expenses/workbook-normalizer";
import { canAccessFinanceDashboard, getUserContext, hasRole } from "@/lib/auth/get-user-context";

type AppUser = NonNullable<Awaited<ReturnType<typeof getUserContext>>>;
type Supabase = Awaited<ReturnType<typeof createClient>>;

type NestRow = {
  nest_id: number;
  nest_key: string | null;
  nest_name: string;
  country: string | null;
};

type CycleRow = {
  cycle_id: string;
  country: string;
  fiscal_year: number;
  quarter: number;
  currency_code: string;
  fx_rate_to_usd: number | string | null;
  status: string;
};

const ENTRY_EXPENSE_TYPES = new Set([
  "recurring",
  "one_off",
  "discretionary",
  "non_discretionary",
]);

const MAX_EVIDENCE_FILE_BYTES = 2 * 1024 * 1024;
const MAX_EVIDENCE_TOTAL_BYTES = 4 * 1024 * 1024;
const ALLOWED_EVIDENCE_TYPES = new Set(["image/jpeg", "image/png", "image/webp"]);

const DUPLICATE_RECEIPT_NUMBER = "This receipt number is already on a fuel expense for the selected vendor.";
const CONFLICTING_RECEIPT_TOTAL = "This vendor’s receipt number has already been used with a different total. Check the receipt photo and selected vendor.";
const DUPLICATE_RECEIPT_PHOTO = "This receipt photo is already on a fuel expense. Choose the photo for this purchase.";

function receiptValidationUnavailable() {
  return NextResponse.json(
    { error: "Fuel receipt scanning requires Supabase migrations 202612260001 and 202612260002." },
    { status: 503 },
  );
}

function uploadedFile(value: FormDataEntryValue | null): File | null {
  return value && typeof value !== "string" && value.size > 0 ? value : null;
}

function isMissingEvidenceColumnsError(error: { code?: string; message?: string } | null | undefined) {
  if (!error) return false;
  const message = String(error.message ?? "");
  const mentionsEvidenceColumn = /receipt_photo_path|pump_reading_photo_path/i.test(message);
  return mentionsEvidenceColumn && (
    error.code === "42703" || error.code === "PGRST204" ||
    /(does not exist|could not find|not found|schema cache)/i.test(message)
  );
}

async function validateEvidencePhoto(file: File, label: string): Promise<string | null> {
  if (file.size > MAX_EVIDENCE_FILE_BYTES) {
    return `${label} must be 2 MB or smaller.`;
  }
  if (!ALLOWED_EVIDENCE_TYPES.has(file.type.toLowerCase())) {
    return `${label} must be a JPEG, PNG, or WebP image.`;
  }

  const bytes = new Uint8Array(await file.slice(0, 12).arrayBuffer());
  const isJpeg = bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff;
  const isPng = bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47;
  const isWebp = String.fromCharCode(...bytes.slice(0, 4)) === "RIFF" && String.fromCharCode(...bytes.slice(8, 12)) === "WEBP";

  if (!isJpeg && !isPng && !isWebp) {
    return `${label} is not a valid JPEG, PNG, or WebP image.`;
  }

  return null;
}

function evidenceExtension(contentType: string) {
  if (contentType === "image/png") return "png";
  if (contentType === "image/webp") return "webp";
  return "jpg";
}

function resolveEntryExpenseType(...values: unknown[]) {
  for (const value of values) {
    const normalized = String(value ?? "").trim().toLowerCase();
    if (ENTRY_EXPENSE_TYPES.has(normalized)) return normalized;
  }

  // The entry table constraint accepts these four workflow classifications.
  // Catalog values such as "fuel" belong in category, not expense_type.
  return "one_off";
}

function hasAccess(user: AppUser) {
  return (
    hasRole(user, "it_admin") ||
    hasRole(user, "business_ops_manager") ||
    hasRole(user, "procurement") ||
    hasRole(user, "finance") ||
    hasRole(user, "quartermaster") ||
    hasRole(user, "nest_lead")
  );
}

function canManageCountry(user: AppUser, country: string) {
  if (hasRole(user, "it_admin")) return true;

  return (
    (hasRole(user, "business_ops_manager") ||
      hasRole(user, "procurement") ||
      hasRole(user, "finance")) &&
    user.countryAccess.some(
      (value) => value.toLowerCase() === country.toLowerCase(),
    )
  );
}

function canRecordNest(user: AppUser, nestId: number) {
  if (hasRole(user, "it_admin")) return true;

  return (
    (hasRole(user, "quartermaster") || hasRole(user, "nest_lead")) &&
    user.nestAccess.some((access) => Number(access.nestId) === nestId)
  );
}

function currencyFor(country: string): string | null {
  const value = country.trim().toUpperCase();

  if (value === "GH" || value.includes("GHANA")) return "GHS";
  if (value === "RW" || value.includes("RWANDA")) return "RWF";
  if (value === "NG" || value.includes("NIGERIA")) return "NGN";
  if (
    value === "CI" ||
    value.includes("COTE") ||
    value.includes("IVORY")
  ) {
    return "XOF";
  }
  if (value === "KE" || value.includes("KENYA")) return "KES";
  if (value === "US" || value.includes("UNITED STATES")) return "USD";

  return null;
}

function nestCode(nest: NestRow) {
  const match = nest.nest_key?.trim().match(/^([a-z]+)[- _]?(\d+)$/i);
  return match
    ? `${match[1]}-${match[2]}`.toUpperCase()
    : `NEST-${nest.nest_id}`;
}

function unauthorized() {
  return NextResponse.json(
    { error: "Please sign in with an active application account." },
    { status: 401 },
  );
}

function fail(error: unknown, fallback: string) {
  console.error(fallback, error);
  return NextResponse.json(
    { error: error instanceof Error ? error.message : fallback },
    { status: 500 },
  );
}

function camelizeRequestKeys(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(camelizeRequestKeys);

  if (value && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value as Record<string, unknown>).map(([key, entry]) => [
        key.replace(/_([a-z])/g, (_, letter: string) => letter.toUpperCase()),
        camelizeRequestKeys(entry),
      ]),
    );
  }

  return value;
}

function normalizeRequestBody(value: unknown): Record<string, unknown> {
  const normalized = camelizeRequestKeys(value);
  if (!normalized || typeof normalized !== "object" || Array.isArray(normalized)) {
    return {};
  }

  const body = normalized as Record<string, unknown>;
  const quarter = String(body.quarter ?? "").trim();
  const quarterMatch = quarter.match(/^Q([1-4])$/i);

  if (quarterMatch) body.quarter = Number(quarterMatch[1]);

  return body;
}

async function accessibleNests(
  supabase: Supabase,
  user: AppUser,
  financeScope = false,
): Promise<NestRow[]> {
  const found = new Map<number, NestRow>();
  const baseQuery = () =>
    supabase
      .from("company_nests")
      .select("nest_id, nest_key, nest_name, country")
      .eq("is_production_nest", true);

  const addRows = (rows: unknown[] | null) => {
    for (const value of rows ?? []) {
      const row = value as NestRow;
      found.set(Number(row.nest_id), {
        ...row,
        nest_id: Number(row.nest_id),
      });
    }
  };

  if (hasRole(user, "it_admin")) {
    const { data, error } = await baseQuery();
    if (error) throw new Error(error.message);
    addRows(data as unknown[] | null);
    return [...found.values()];
  }

  const countries = [
    ...new Set(user.countryAccess.map((value) => value.trim()).filter(Boolean)),
  ];

  const assignedIds = [
    ...new Set(
      user.nestAccess
        .map((access) => Number(access.nestId))
        .filter((id) => Number.isSafeInteger(id) && id > 0),
    ),
  ];

  // A nest or region grant narrows Finance analytics when the account also has country access.
  const hasSpecificScope = assignedIds.length > 0 || user.regionAccess.length > 0;
  if (countries.length && (!financeScope || !hasSpecificScope)) {
    const { data, error } = await baseQuery().in("country", countries);
    if (error) throw new Error(error.message);
    addRows(data as unknown[] | null);
  }

  if (assignedIds.length) {
    const { data, error } = await baseQuery().in("nest_id", assignedIds);
    if (error) throw new Error(error.message);
    addRows(data as unknown[] | null);
  }

  if (user.regionAccess.length) {
    const { data, error } = await supabase
      .from("app_nest_regions")
      .select("nest_id")
      .in("region_id", user.regionAccess);

    if (error) throw new Error(error.message);

    const ids = [
      ...new Set((data ?? []).map((row) => Number(row.nest_id))),
    ].filter((id) => Number.isSafeInteger(id) && id > 0);

    if (ids.length) {
      const { data: regionalNests, error: regionalError } = await baseQuery().in(
        "nest_id",
        ids,
      );
      if (regionalError) throw new Error(regionalError.message);
      addRows(regionalNests as unknown[] | null);
    }
  }

  const nests = [...found.values()];
  if (!financeScope || !countries.length) return nests;

  const allowedCountries = new Set(countries.map((country) => country.toUpperCase()));
  return nests.filter((nest) => nest.country && allowedCountries.has(nest.country.toUpperCase()));
}

async function readCycle(supabase: Supabase, cycleId: string) {
  const { data, error } = await supabase
    .from("app_expense_cycles")
    .select(
      "cycle_id, country, fiscal_year, quarter, currency_code, fx_rate_to_usd, status",
    )
    .eq("cycle_id", cycleId)
    .maybeSingle();

  if (error) throw new Error(error.message);
  return (data ?? null) as CycleRow | null;
}

async function readAnalysisPages<T>(
  query: (from: number, to: number) => PromiseLike<{ data: T[] | null; error: { message: string } | null }>,
) {
  const pageSize = 500;
  const rows: T[] = [];
  for (let from = 0; ; from += pageSize) {
    const { data, error } = await query(from, from + pageSize - 1);
    if (error) throw new Error(error.message);
    const page = data ?? [];
    rows.push(...page);
    if (page.length < pageSize) return rows;
  }
}

export async function GET(request: Request) {
  try {
    const user = await getUserContext();
    if (!user?.isActive || !user.hasApplicationAccess) return unauthorized();

    if (!hasAccess(user)) {
      return NextResponse.json(
        { error: "You do not have access to expense planning." },
        { status: 403 },
      );
    }

    const params = new URL(request.url).searchParams;
    const isAnalytics = params.get("analytics") === "1";
    if (isAnalytics && !canAccessFinanceDashboard(user)) {
      return NextResponse.json({ error: "You do not have Finance dashboard access." }, { status: 403 });
    }

    const supabase = await createClient();
    const allNests = await accessibleNests(supabase, user, isAnalytics);
    const countries = [
      ...new Set(
        allNests
          .map((nest) => nest.country)
          .filter((value): value is string => Boolean(value)),
      ),
    ].sort();

    const requestedCycleId = params.get("cycleId");
    const requestedCountry = params.get("country");
    let cycleCountry: string | null = null;

    if (requestedCycleId) {
      const { data: cycleScope, error: scopeError } = await supabase
        .from("app_expense_cycles")
        .select("country")
        .eq("cycle_id", requestedCycleId)
        .maybeSingle();
      if (scopeError) throw new Error(scopeError.message);
      if (!cycleScope?.country) {
        return NextResponse.json({ error: "Quarter not found." }, { status: 404 });
      }
      cycleCountry = cycleScope?.country ?? null;
    }

    // A quarter ID is authoritative. Without a filter, Finance opens the latest accessible quarter.
    let defaultCountry = countries.length === 1 || isAnalytics ? countries[0] ?? "" : "";
    if (isAnalytics && !cycleCountry && !requestedCountry && countries.length > 1) {
      const { data: latestQuarter, error } = await supabase
        .from("app_expense_cycles")
        .select("country")
        .in("country", countries)
        .order("fiscal_year", { ascending: false })
        .order("quarter", { ascending: false })
        .order("country")
        .limit(1)
        .maybeSingle();
      if (error) throw new Error(error.message);
      defaultCountry = latestQuarter?.country ?? defaultCountry;
    }
    const country = cycleCountry ?? requestedCountry ?? defaultCountry;

    if (
      country &&
      !countries.some((value) => value.toLowerCase() === country.toLowerCase())
    ) {
      return NextResponse.json(
        { error: "You do not have access to this country." },
        { status: 403 },
      );
    }

    const nests = allNests
      .filter((nest) => nest.country?.toLowerCase() === country.toLowerCase())
      .sort((a, b) => a.nest_name.localeCompare(b.nest_name));

    const { data: cycleRows, error: cycleError } = await supabase
      .from("app_expense_cycles")
      .select(
        "cycle_id, country, fiscal_year, quarter, currency_code, fx_rate_to_usd, status, owner_user_id, source_cycle_id, created_at, updated_at, submitted_at, approved_at, approval_note",
      )
      .ilike("country", country)
      .order("fiscal_year", { ascending: false })
      .order("quarter", { ascending: false });

    if (cycleError) throw new Error(cycleError.message);

    const cycles = (cycleRows ?? []) as CycleRow[];
    const selectedCycle = requestedCycleId
      ? cycles.find((cycle) => cycle.cycle_id === requestedCycleId) ?? null
      : cycles[0] ?? null;
    if (requestedCycleId && !selectedCycle) {
      return NextResponse.json({ error: "Quarter not found." }, { status: 404 });
    }

    // The planning index only needs country access and quarter summaries.
    // Skip expense, plan, fuel, and vendor quote reads until a quarter is opened.
    if (params.get("directory") === "1") {
      return NextResponse.json(
        {
          countries,
          country,
          currencyCode:
            selectedCycle?.currency_code ?? currencyFor(country) ?? "USD",
          nests: nests.map((nest) => ({
            id: String(nest.nest_id),
            code: nestCode(nest),
            name: nest.nest_name,
          })),
          cycles: cycleRows ?? [],
          selectedCycle: null,
          permissions: {
            canManageCountry: Boolean(country) && canManageCountry(user, country),
            canRecordNestIds: nests
              .filter((nest) => canRecordNest(user, nest.nest_id))
              .map((nest) => String(nest.nest_id)),
          },
          allocationBuckets: [],
          monthlyAllocations: [],
        },
        { headers: { "Cache-Control": "no-store" } },
      );
    }

    if (isAnalytics) {
      const scope = {
        countries,
        country,
        currencyCode: selectedCycle?.currency_code ?? currencyFor(country) ?? "USD",
        nests: nests.map((nest) => ({
          id: String(nest.nest_id),
          code: nestCode(nest),
          name: nest.nest_name,
        })),
        cycles,
        selectedCycle,
      };
      const headers = { "Cache-Control": "no-store" };
      if (!selectedCycle || !nests.length) return NextResponse.json(scope, { headers });

      const nestIds = nests.map((nest) => nest.nest_id);
      const admin = createAdminClient();
      const [workbookReport, entries, allocationBuckets, allocations, plannedCosts] = await Promise.all([
        admin.rpc("app_workbook_finance", {
          p_cycle_id: selectedCycle.cycle_id,
          p_nest_ids: nestIds,
        }),
        readAnalysisPages((from, to) => supabase
          .from("app_expense_entries")
          .select("expense_id, nest_id, allocation_id, expense_date, created_at, actual_amount, amount, status, fuel_asset_id, summary_group, category, expense_type, gl_code")
          .eq("cycle_id", selectedCycle.cycle_id)
          .in("nest_id", nestIds)
          .order("expense_id")
          .range(from, to)),
        readAnalysisPages((from, to) => supabase
          .from("app_expense_allocation_buckets")
          .select("allocation_id, nest_id, allocation_name")
          .eq("cycle_id", selectedCycle.cycle_id)
          .in("nest_id", nestIds)
          .order("allocation_id")
          .range(from, to)),
        readAnalysisPages((from, to) => supabase
          .from("app_expense_nest_allocations")
          .select("nest_id, allocation_amount")
          .eq("cycle_id", selectedCycle.cycle_id)
          .in("nest_id", nestIds)
          .order("allocation_id")
          .range(from, to)),
        readAnalysisPages(async (from, to) => {
          const result = await admin
            .from("app_expense_plan_lines")
            .select("plan_line_id, nest_id, category, expense_type, gl_code, planned_amount, workbook_expense_date, workbook_stock_candidate, line_type, description")
            .eq("cycle_id", selectedCycle.cycle_id)
            .in("nest_id", nestIds)
            .not("source_import_id", "is", null)
            .not("planned_amount", "is", null)
            .order("plan_line_id")
            .range(from, to);
          if (result.error && ["42703", "42P01", "PGRST204", "PGRST205"].includes(result.error.code)) {
            return { data: [], error: null };
          }
          return result;
        }),
      ]);

      if (workbookReport.error && workbookReport.error.code !== "PGRST202") {
        throw new Error(workbookReport.error.message);
      }
      const allocationIds = allocationBuckets.map((bucket) => bucket.allocation_id);
      const monthlyAllocations = [];
      // Bound the allocation ID list in each query to keep request URLs short.
      for (let offset = 0; offset < allocationIds.length; offset += 100) {
        const ids = allocationIds.slice(offset, offset + 100);
        const rows = await readAnalysisPages((from, to) => supabase
          .from("app_expense_allocation_months")
          .select("allocation_id, month_start, allocated_amount")
          .in("allocation_id", ids)
          .order("monthly_allocation_id")
          .range(from, to));
        monthlyAllocations.push(...rows);
      }
      const allocationIdsByNestAndName = new Map(allocationBuckets.map((bucket) =>
        [JSON.stringify([String(bucket.nest_id), bucket.allocation_name]), String(bucket.allocation_id)],
      ));
      const workbookPlannedCosts: WorkbookCost[] = plannedCosts.map((row) => {
        const category = row.category || row.expense_type || "Unclassified";
        const allocationKey = JSON.stringify([String(row.nest_id), `${row.gl_code || "Unmapped GL"} · ${category}`]);
        const isStock = row.workbook_stock_candidate ?? isWorkbookStockLine(row.line_type ?? "", row.description ?? "");
        return {
          nest_id: Number(row.nest_id),
          allocation_id: allocationIdsByNestAndName.get(allocationKey) ?? null,
          category,
          kind: isStock ? "stock" : "non_stock",
          basis: "planned",
          expense_date: row.workbook_expense_date,
          amount: Number(row.planned_amount),
        };
      });
      return NextResponse.json({
        ...scope, entries: entries.filter(countsTowardSpend), allocationBuckets, monthlyAllocations, allocations,
        workbookFinance: workbookReport.data, workbookPlannedCosts,
        workbookReportingAvailable: workbookReport.error === null,
      }, { headers });
    }

    const cycleIds = cycles.map((cycle) => cycle.cycle_id);

    let historyEntries: Record<string, unknown>[] = [];
    let historyAllocations: Record<string, unknown>[] = [];
    let historyFuelPlans: Record<string, unknown>[] = [];
    let evidenceStorageReady = true;

    if (cycleIds.length) {
      const entryColumns = "expense_id, cycle_id, nest_id, allocation_id, fuel_asset_id, expense_date, item_code_snapshot, item_name_snapshot, vendor_name_snapshot, amount, actual_amount, status, department, gl_code, category, expense_type, description, unit_measure, quantity, unit_cost, comment, summary_group, team, blanket_po, created_by, created_at, review_note";
      const evidenceColumns = ", receipt_photo_path, pump_reading_photo_path";
      const readEntries = (columns: string) => supabase
        .from("app_expense_entries")
        .select(columns)
        .in("cycle_id", cycleIds)
        .order("created_at", { ascending: false });

      const [entriesResult, allocationsResult, fuelResult] = await Promise.all([
        readEntries(entryColumns + evidenceColumns + ", receipt_number, receipt_total"),

        supabase
          .from("app_expense_nest_allocations")
          .select("allocation_id, cycle_id, nest_id, allocation_amount, notes")
          .in("cycle_id", cycleIds),

        supabase
          .from("app_expense_fuel_plans")
          .select(
            "fuel_plan_id, cycle_id, asset_id, nest_id, projected_monthly_activity, consumption_rate, consumption_basis, cost_per_litre, estimated_quarterly_litres, estimated_quarterly_cost, vendor_id, vendor_name_snapshot, actual_monthly_activity, actual_quarterly_litres, actual_quarterly_cost, actual_notes",
          )
          .in("cycle_id", cycleIds),
      ]);

      let entriesRead = entriesResult;
      if (isMissingReceiptColumn(entriesRead.error)) {
        entriesRead = await readEntries(entryColumns + evidenceColumns + ", receipt_number");
      }
      if (isMissingReceiptColumn(entriesRead.error)) {
        entriesRead = await readEntries(entryColumns + evidenceColumns);
      }
      if (isMissingEvidenceColumnsError(entriesRead.error)) {
        evidenceStorageReady = false;
        entriesRead = await readEntries(entryColumns);
      }
      if (entriesRead.error) throw new Error(entriesRead.error.message);
      if (allocationsResult.error) throw new Error(allocationsResult.error.message);
      if (fuelResult.error) throw new Error(fuelResult.error.message);

      historyEntries = (entriesRead.data ?? []) as unknown as Record<string, unknown>[];
      historyAllocations = (allocationsResult.data ?? []) as Record<string, unknown>[];
      historyFuelPlans = (fuelResult.data ?? []) as Record<string, unknown>[];
    }

    const entries = selectedCycle
      ? historyEntries.filter((row) => row.cycle_id === selectedCycle.cycle_id)
      : [];
    const allocations = selectedCycle
      ? historyAllocations.filter((row) => row.cycle_id === selectedCycle.cycle_id)
      : [];
    const fuelPlans = selectedCycle
      ? historyFuelPlans.filter((row) => row.cycle_id === selectedCycle.cycle_id)
      : [];

    const { data: allocationBucketRows, error: allocationBucketError } = selectedCycle
      ? await supabase
          .from("app_expense_allocation_buckets")
          .select("allocation_id, cycle_id, nest_id, allocation_key, allocation_name, allocation_type, source_import_id, notes")
          .eq("cycle_id", selectedCycle.cycle_id)
          .order("nest_id")
          .order("allocation_name")
      : { data: [], error: null };
    if (allocationBucketError) throw new Error(allocationBucketError.message);

    const allocationIds = (allocationBucketRows ?? []).map((row) => row.allocation_id);
    const { data: monthlyAllocationRows, error: monthlyAllocationError } = allocationIds.length
      ? await supabase
          .from("app_expense_allocation_months")
          .select("monthly_allocation_id, allocation_id, month_start, allocated_amount")
          .in("allocation_id", allocationIds)
          .order("month_start")
      : { data: [], error: null };
    if (monthlyAllocationError) throw new Error(monthlyAllocationError.message);

    const [
      itemResult,
      vendorResult,
      glResult,
      assetResult,
      budgetResult,
      planLineResult,
    ] = await Promise.all([
        supabase
          .from("app_expense_catalog_items")
          .select(
            "item_id, item_code, item_name, category, department, gl_code, expense_type, unit_measure, summary_group",
          )
          .ilike("country", country)
          .eq("is_active", true)
          .order("item_name"),

        supabase
          .from("app_expense_catalog_vendors")
          .select("vendor_id, vendor_name, vendor_code, notes")
          .ilike("country", country)
          .eq("is_active", true)
          .order("vendor_name"),

        supabase
          .from("app_expense_gl_codes")
          .select("gl_code_id, gl_code, description, category, summary_group")
          .ilike("country", country)
          .eq("is_active", true)
          .order("gl_code"),

        supabase
          .from("app_expense_fuel_assets")
          .select(
            "asset_id, country, nest_id, asset_type, identifier, model, purpose, fuel_type, vendor_name, consumption_rate, consumption_basis, is_active, notes",
          )
          .ilike("country", country)
          .eq("is_active", true)
          .order("identifier"),

        selectedCycle
          ? supabase
              .from("app_expense_budgets")
              .select(
                "budget_id, cycle_id, nest_id, scope_type, scope_label, department, team, gl_code, category, summary_group, budget_amount, blanket_po, quantity, unit_measure, unit_cost, notes",
              )
              .eq("cycle_id", selectedCycle.cycle_id)
          : Promise.resolve({ data: [], error: null }),

        selectedCycle
          ? supabase
              .from("app_expense_plan_lines")
              .select(
                "plan_line_id, cycle_id, nest_id, scope_type, scope_label, department, team, gl_code, category, expense_type, line_type, item_code, description, unit_measure, planned_quantity, planned_unit_cost, planned_amount, vendor_id, vendor_name_snapshot, blanket_po, notes, source_sheet, source_row, source_line_key, source_import_id, sort_order, copied_from_plan_line_id, created_by, updated_by, created_at, updated_at",
              )
              .eq("cycle_id", selectedCycle.cycle_id)
              .order("sort_order")
          : Promise.resolve({ data: [], error: null }),
      ]);

    for (const result of [
      itemResult,
      vendorResult,
      glResult,
      assetResult,
      budgetResult,
      planLineResult,
    ]) {
      if (result.error) throw new Error(result.error.message);
    }

    let quotes: Record<string, unknown>[] = [];
    const entryIds = entries.map((entry) => String(entry.expense_id));

    if (entryIds.length) {
      const { data, error } = await supabase
        .from("app_expense_vendor_quotes")
        .select(
          "quote_id, expense_id, vendor_id, vendor_name_snapshot, unit_cost, total_cost, note, is_selected",
        )
        .in("expense_id", entryIds);

      if (error) throw new Error(error.message);
      quotes = (data ?? []) as Record<string, unknown>[];
    }

    const evidencePaths = [...new Set(entries.flatMap((entry) =>
      [entry.receipt_photo_path, entry.pump_reading_photo_path]
        .filter((path): path is string => typeof path === "string" && Boolean(path)),
    ))];
    const evidenceUrlByPath = await signExpenseEvidence(evidencePaths);
    const entriesWithEvidence = entries.map((entry) => ({
      ...entry,
      receipt_photo_url: typeof entry.receipt_photo_path === "string"
        ? evidenceUrlByPath.get(entry.receipt_photo_path) ?? null
        : null,
      pump_reading_photo_url: typeof entry.pump_reading_photo_path === "string"
        ? evidenceUrlByPath.get(entry.pump_reading_photo_path) ?? null
        : null,
    }));

    let planLineQuotes: Record<string, unknown>[] = [];
    const planLineIds = (planLineResult.data ?? []).map((line) =>
      String(line.plan_line_id),
    );

    if (planLineIds.length) {
      const quoteBatchSize = 100;
      for (let offset = 0; offset < planLineIds.length; offset += quoteBatchSize) {
        const { data, error } = await supabase
          .from("app_expense_plan_line_quotes")
          .select(
            "plan_line_quote_id, plan_line_id, vendor_id, vendor_name_snapshot, unit_cost, total_cost, note, is_selected",
          )
          .in("plan_line_id", planLineIds.slice(offset, offset + quoteBatchSize));
        if (error) throw new Error(error.message);
        planLineQuotes.push(...((data ?? []) as Record<string, unknown>[]));
      }
    }

    let countryComparison: Record<string, unknown>[] = [];
    if (selectedCycle && countries.length) {
      const { data: comparisonCycles, error } = await supabase
        .from("app_expense_cycles")
        .select("cycle_id, country, currency_code, fx_rate_to_usd, fiscal_year, quarter")
        .in("country", countries)
        .eq("fiscal_year", selectedCycle.fiscal_year)
        .eq("quarter", selectedCycle.quarter);

      if (error) throw new Error(error.message);

      const comparisonIds = (comparisonCycles ?? []).map((row) => row.cycle_id);
      if (comparisonIds.length) {
        const [comparisonAllocationResult, comparisonEntryResult] =
          await Promise.all([
            supabase
              .from("app_expense_nest_allocations")
              .select("cycle_id, allocation_amount")
              .in("cycle_id", comparisonIds),
            supabase
              .from("app_expense_entries")
              .select("cycle_id, amount, actual_amount, status, fuel_asset_id, category")
              .in("cycle_id", comparisonIds),
          ]);

        if (comparisonAllocationResult.error) {
          throw new Error(comparisonAllocationResult.error.message);
        }
        if (comparisonEntryResult.error) {
          throw new Error(comparisonEntryResult.error.message);
        }

        countryComparison = (comparisonCycles ?? []).map((row) => {
          const allocated = (comparisonAllocationResult.data ?? [])
            .filter((item) => item.cycle_id === row.cycle_id)
            .reduce((sum, item) => sum + Number(item.allocation_amount ?? 0), 0);

          const committed = (comparisonEntryResult.data ?? [])
            .filter(
              (item) =>
                item.cycle_id === row.cycle_id && item.status !== "rejected" && !awaitsNestLead(item),
            )
            .reduce((sum, item) => {
              const value = Number(item.actual_amount ?? item.amount ?? 0);
              return sum + value;
            }, 0);

          const rate = Number(row.fx_rate_to_usd ?? 0);

          return {
            country: row.country,
            currencyCode: row.currency_code,
            allocated,
            committed,
            remaining: allocated - committed,
            allocatedUsd: rate > 0 ? allocated * rate : null,
            committedUsd: rate > 0 ? committed * rate : null,
            remainingUsd: rate > 0 ? (allocated - committed) * rate : null,
          };
        });
      }
    }

    return NextResponse.json(
      {
        countries,
        country,
        currencyCode:
          selectedCycle?.currency_code ?? currencyFor(country) ?? "USD",
        nests: nests.map((nest) => ({
          id: String(nest.nest_id),
          code: nestCode(nest),
          name: nest.nest_name,
        })),
        cycles: cycleRows ?? [],
        selectedCycle,
        allocations,
        allocationBuckets: allocationBucketRows ?? [],
        monthlyAllocations: monthlyAllocationRows ?? [],
        budgetLines: budgetResult.data ?? [],
        planLines: planLineResult.data ?? [],
        planLineQuotes,
        entries: entriesWithEvidence,
        evidenceStorageReady,
        historyEntries,
        historyAllocations,
        historyFuelPlans,
        fuelPlans,
        items: itemResult.data ?? [],
        vendors: vendorResult.data ?? [],
        glCodes: glResult.data ?? [],
        fuelAssets: assetResult.data ?? [],
        quotes,
        countryComparison,
        permissions: {
          canManageCountry: canManageCountry(user, country),
          canRecordNestIds: nests
            .filter((nest) => canRecordNest(user, nest.nest_id))
            .map((nest) => String(nest.nest_id)),
        },
      },
      { headers: { "Cache-Control": "no-store" } },
    );
  } catch (error) {
    return fail(error, "Unable to load quarterly expense data.");
  }
}

export async function POST(request: Request) {
  try {
    const user = await getUserContext();
    if (!user?.isActive || !user.hasApplicationAccess) return unauthorized();

    if (!hasAccess(user)) {
      return NextResponse.json(
        { error: "You do not have access to expense planning." },
        { status: 403 },
      );
    }

    const contentType = request.headers.get("content-type") ?? "";
    let expenseFormData: FormData | null = null;
    let rawBody: unknown;
    if (contentType.toLowerCase().includes("multipart/form-data")) {
      expenseFormData = await request.formData();
      rawBody = Object.fromEntries(
        [...expenseFormData.entries()].filter(([, value]) => typeof value === "string"),
      );
    } else {
      rawBody = await request.json();
    }

    const body = normalizeRequestBody(rawBody);
    if (typeof body.quotes === "string") {
      try {
        body.quotes = JSON.parse(body.quotes);
      } catch {
        return NextResponse.json({ error: "The vendor quote data is invalid." }, { status: 400 });
      }
    }
    const receiptPhoto = uploadedFile(expenseFormData?.get("receiptPhoto") ?? null);
    const pumpReadingPhoto = uploadedFile(expenseFormData?.get("pumpReadingPhoto") ?? null);
    const action = String(body.action ?? "");
    if (expenseFormData && action !== "add_expense") {
      return NextResponse.json({ error: "Photo uploads are only accepted with an expense submission." }, { status: 400 });
    }
    const supabase = await createClient();
    const now = new Date().toISOString();

    if (["add_vendor", "add_item", "add_gl_code"].includes(action)) {
      const country = String(body.country ?? "").trim();
      if (!canManageCountry(user, country)) {
        return NextResponse.json(
          { error: "You cannot manage this country’s catalog." },
          { status: 403 },
        );
      }

      if (action === "add_vendor") {
        const vendorName = String(body.vendorName ?? "").trim();
        if (!vendorName) {
          return NextResponse.json(
            { error: "Enter a vendor name." },
            { status: 400 },
          );
        }

        const { data, error } = await supabase
          .from("app_expense_catalog_vendors")
          .insert({
            country,
            vendor_name: vendorName,
            vendor_code: String(body.vendorCode ?? "").trim() || null,
            notes: String(body.notes ?? "").trim() || null,
            is_active: true,
          })
          .select("vendor_id, vendor_name")
          .single();

        if (error) throw new Error(error.message);
        return NextResponse.json({ vendor: data }, { status: 201 });
      }

      if (action === "add_item") {
        const itemCode = String(body.itemCode ?? "").trim();
        const itemName = String(body.itemName ?? "").trim();

        if (!itemCode || !itemName) {
          return NextResponse.json(
            { error: "Enter an item code and item name." },
            { status: 400 },
          );
        }

        const { data, error } = await supabase
          .from("app_expense_catalog_items")
          .insert({
            country,
            item_code: itemCode,
            item_name: itemName,
            category: String(body.category ?? "").trim() || null,
            department: String(body.department ?? "").trim() || null,
            gl_code: String(body.glCode ?? "").trim() || null,
            expense_type: String(body.expenseType ?? "").trim() || null,
            unit_measure: String(body.unitMeasure ?? "").trim() || null,
            summary_group: String(body.summaryGroup ?? "").trim() || null,
            is_active: true,
          })
          .select("item_id, item_code, item_name, category")
          .single();

        if (error) throw new Error(error.message);
        return NextResponse.json({ item: data }, { status: 201 });
      }

      const glCode = String(body.glCode ?? "").trim();
      const description = String(body.description ?? "").trim();

      if (!glCode || !description) {
        return NextResponse.json(
          { error: "Enter a GL code and description." },
          { status: 400 },
        );
      }

      const { data, error } = await supabase
        .from("app_expense_gl_codes")
        .upsert(
          {
            country,
            gl_code: glCode,
            description,
            category: String(body.category ?? "").trim() || null,
            summary_group: String(body.summaryGroup ?? "").trim() || null,
            is_active: true,
            updated_at: now,
            created_by: user.userId,
          },
          { onConflict: "country,gl_code" },
        )
        .select("gl_code_id, gl_code, description, category, summary_group")
        .single();

      if (error) throw new Error(error.message);
      return NextResponse.json({ glCode: data }, { status: 201 });
    }

    if (action === "create_cycle") {
      const country = String(body.country ?? "").trim();
      const fiscalYear = Number(body.fiscalYear);
      const quarter = Number(body.quarter);
      const currencyCode = currencyFor(country);
      const sourceCycleId = String(body.sourceCycleId ?? "").trim() || null;

      if (!canManageCountry(user, country)) {
        return NextResponse.json(
          { error: "You cannot manage this country." },
          { status: 403 },
        );
      }
      if (
        !currencyCode ||
        !Number.isInteger(fiscalYear) ||
        fiscalYear < 2020 ||
        fiscalYear > 2100 ||
        !Number.isInteger(quarter) ||
        quarter < 1 ||
        quarter > 4
      ) {
        return NextResponse.json(
          { error: "Enter a valid country, year, and quarter." },
          { status: 400 },
        );
      }

      const { data, error } = await supabase.rpc(
        "app_create_expense_cycle_from_source",
        {
          p_country: country,
          p_fiscal_year: fiscalYear,
          p_quarter: quarter,
          p_currency_code: currencyCode,
          p_source_cycle_id: sourceCycleId,
        },
      );

      if (error?.code === "23505") {
        return NextResponse.json(
          { error: "A quarter already exists for that country and period." },
          { status: 409 },
        );
      }
      if (error) throw new Error(error.message);

      const createdCycle = data as Record<string, any>;
      const createdCycleId = String(createdCycle.cycle_id ?? "");
      if (!createdCycleId) throw new Error("The quarter was created but its ID was not returned.");

      const allNests = await accessibleNests(supabase, user);
      const countryNests = allNests.filter(
        (nest) => nest.country?.toLowerCase() === country.toLowerCase(),
      );
      const starterCounts = {
        allocations: 0,
        plan_lines: 0,
        budget_lines: 0,
        fuel_plans: 0,
      };

      if (countryNests.length) {
        const { data: allocationRows, error: allocationError } = await supabase
          .from("app_expense_nest_allocations")
          .upsert(
            countryNests.map((nest) => ({
              cycle_id: createdCycleId,
              nest_id: nest.nest_id,
              allocation_amount: 0,
              created_by: user.userId,
              updated_by: user.userId,
              updated_at: now,
            })),
            { onConflict: "cycle_id,nest_id", ignoreDuplicates: true },
          )
          .select("allocation_id");
        if (allocationError) throw new Error(allocationError.message);
        starterCounts.allocations = allocationRows?.length ?? 0;

        const defaultBuckets = countryNests.flatMap((nest) => [
          {
            cycle_id: createdCycleId,
            nest_id: nest.nest_id,
            allocation_key: "general",
            allocation_name: "General / unassigned",
            allocation_type: "general",
            created_by: user.userId,
            updated_by: user.userId,
            updated_at: now,
          },
          {
            cycle_id: createdCycleId,
            nest_id: nest.nest_id,
            allocation_key: "fuel_generator",
            allocation_name: "Fuel · Genset",
            allocation_type: "fuel_generator",
            created_by: user.userId,
            updated_by: user.userId,
            updated_at: now,
          },
          {
            cycle_id: createdCycleId,
            nest_id: nest.nest_id,
            allocation_key: "fuel_vehicle",
            allocation_name: "Fuel · Vehicle",
            allocation_type: "fuel_vehicle",
            created_by: user.userId,
            updated_by: user.userId,
            updated_at: now,
          },
        ]);
        const { error: allocationBucketSeedError } = await supabase
          .from("app_expense_allocation_buckets")
          .upsert(defaultBuckets, {
            onConflict: "cycle_id,nest_id,allocation_key",
            ignoreDuplicates: true,
          });
        if (allocationBucketSeedError) throw new Error(allocationBucketSeedError.message);

        const { data: seededBuckets, error: seededBucketReadError } = await supabase
          .from("app_expense_allocation_buckets")
          .select("allocation_id, nest_id")
          .eq("cycle_id", createdCycleId);
        if (seededBucketReadError) throw new Error(seededBucketReadError.message);

        const firstMonthNumber = (quarter - 1) * 3 + 1;
        const monthStarts = [0, 1, 2].map((offset) =>
          new Date(Date.UTC(fiscalYear, firstMonthNumber - 1 + offset, 1))
            .toISOString()
            .slice(0, 10),
        );
        const monthlyRows = (seededBuckets ?? []).flatMap((bucket) =>
          monthStarts.map((monthStart) => ({
            allocation_id: bucket.allocation_id,
            month_start: monthStart,
            allocated_amount: 0,
            updated_at: now,
          })),
        );
        if (monthlyRows.length) {
          const { error: monthlySeedError } = await supabase
            .from("app_expense_allocation_months")
            .upsert(monthlyRows, {
              onConflict: "allocation_id,month_start",
              ignoreDuplicates: true,
            });
          if (monthlySeedError) throw new Error(monthlySeedError.message);
        }
      }

      const { data: existingPlanLines, error: existingPlansError } = await supabase
        .from("app_expense_plan_lines")
        .select("plan_line_id")
        .eq("cycle_id", createdCycleId)
        .limit(1);
      if (existingPlansError) throw new Error(existingPlansError.message);

      if (!existingPlanLines?.length) {
        const { data: sheetTemplates, error: templateError } = await supabase
          .from("app_expense_plan_templates")
          .select("template_line_id, country, nest_key, scope_type, scope_label, department, gl_code, category, expense_type, line_type, item_code, description, unit_measure, planned_quantity, planned_unit_cost, planned_amount, vendor_id, vendor_name_snapshot, blanket_po, notes, source_sheet, source_row, source_line_key, sort_order")
          .ilike("country", country)
          .order("sort_order");
        if (templateError) throw new Error(templateError.message);

        if (sheetTemplates?.length) {
          const { data: countryVendors, error: countryVendorsError } = await supabase
            .from("app_expense_catalog_vendors")
            .select("vendor_id, vendor_name")
            .ilike("country", country)
            .eq("is_active", true);
          if (countryVendorsError) throw new Error(countryVendorsError.message);
          const vendorIds = new Map<string, string>(
            (countryVendors ?? []).map((vendor) => [vendor.vendor_name.trim().toLowerCase(), vendor.vendor_id] as const),
          );
          const nestKey = (value: unknown) => String(value ?? "").replace(/[^a-z0-9]/gi, "").toUpperCase();
          const nestByKey = new Map<string, NestRow>();
          for (const nest of countryNests) {
            nestByKey.set(nestKey(nest.nest_key), nest);
            nestByKey.set(nestKey(nestCode(nest)), nest);
          }

          const mappedTemplates = sheetTemplates.flatMap((template) => {
            const nest = template.scope_type === "nest"
              ? nestByKey.get(nestKey(template.nest_key))
              : null;
            if (template.scope_type === "nest" && !nest) return [];
            return [{ template, nest }];
          });
          const planRows = mappedTemplates.map(({ template, nest }) => ({
            cycle_id: createdCycleId,
            nest_id: nest?.nest_id ?? null,
            scope_type: template.scope_type,
            scope_label: template.scope_label || nest?.nest_name || country,
            department: template.department || "",
            team: null,
            gl_code: template.gl_code,
            category: template.category,
            expense_type: template.expense_type,
            line_type: template.line_type,
            item_code: template.item_code,
            description: template.description || "",
            unit_measure: template.unit_measure,
            planned_quantity: template.planned_quantity,
            planned_unit_cost: template.planned_unit_cost,
            planned_amount: template.planned_amount,
            vendor_id: template.vendor_id ?? vendorIds.get(String(template.vendor_name_snapshot ?? "").trim().toLowerCase()) ?? null,
            vendor_name_snapshot: template.vendor_name_snapshot,
            blanket_po: template.blanket_po,
            notes: template.notes,
            source_sheet: template.source_sheet,
            source_row: template.source_row,
            source_line_key: template.source_line_key,
            sort_order: template.sort_order,
            created_by: user.userId,
            updated_by: user.userId,
          }));
          const planLineByTemplateId = new Map<string, string>();
          const templateBySourceLineKey = new Map<string, (typeof mappedTemplates)[number]["template"]>(
            mappedTemplates.map(({ template }) => [String(template.source_line_key), template] as const),
          );

          for (let offset = 0; offset < planRows.length; offset += 300) {
            const { data: inserted, error: insertError } = await supabase
              .from("app_expense_plan_lines")
              .insert(planRows.slice(offset, offset + 300))
              .select("plan_line_id, source_line_key");
            if (insertError) throw new Error(insertError.message);
            starterCounts.plan_lines += inserted?.length ?? 0;
            for (const row of inserted ?? []) {
              const template = templateBySourceLineKey.get(row.source_line_key);
              if (template) planLineByTemplateId.set(template.template_line_id, row.plan_line_id);
            }
          }

          const templateIds = mappedTemplates.map(({ template }) => template.template_line_id);
          for (let offset = 0; offset < templateIds.length; offset += 400) {
            const { data: templateQuotes, error: templateQuotesError } = await supabase
              .from("app_expense_plan_template_quotes")
              .select("template_line_id, vendor_id, vendor_name_snapshot, unit_cost, total_cost, note, is_selected")
              .in("template_line_id", templateIds.slice(offset, offset + 400));
            if (templateQuotesError) throw new Error(templateQuotesError.message);
            const quoteRows = (templateQuotes ?? []).flatMap((quote) => {
              const planLineId = planLineByTemplateId.get(quote.template_line_id);
              if (!planLineId) return [];
              return [{
                plan_line_id: planLineId,
                vendor_id: quote.vendor_id ?? vendorIds.get(quote.vendor_name_snapshot.trim().toLowerCase()) ?? null,
                vendor_name_snapshot: quote.vendor_name_snapshot,
                unit_cost: quote.unit_cost,
                total_cost: quote.total_cost,
                note: quote.note,
                is_selected: quote.is_selected,
                created_by: user.userId,
              }];
            });
            for (let quoteOffset = 0; quoteOffset < quoteRows.length; quoteOffset += 300) {
              const { error: insertQuoteError } = await supabase
                .from("app_expense_plan_line_quotes")
                .insert(quoteRows.slice(quoteOffset, quoteOffset + 300));
              if (insertQuoteError) throw new Error(insertQuoteError.message);
            }
          }
        } else {
          const { data: catalogItems, error: catalogError } = await supabase
            .from("app_expense_catalog_items")
            .select("item_id, item_code, item_name, category, department, gl_code, expense_type, unit_measure")
            .ilike("country", country)
            .eq("is_active", true)
            .order("item_name");
          if (catalogError) throw new Error(catalogError.message);
          const { data: glRows, error: glError } = catalogItems?.length
            ? { data: [], error: null }
            : await supabase
                .from("app_expense_gl_codes")
                .select("gl_code, description, category")
                .ilike("country", country)
                .eq("is_active", true)
                .order("gl_code");
          if (glError) throw new Error(glError.message);
          const templates = catalogItems?.length
            ? catalogItems.map((item, index) => ({
                itemCode: item.item_code,
                description: item.item_name,
                department: item.department ?? "",
                glCode: item.gl_code,
                category: item.category,
                expenseType: item.expense_type,
                unitMeasure: item.unit_measure,
                itemId: item.item_id,
                sortOrder: index,
                source: "Expense catalog",
              }))
            : (glRows ?? []).map((item, index) => ({
                itemCode: item.gl_code,
                description: item.description,
                department: "Country Ops",
                glCode: item.gl_code,
                category: item.category,
                expenseType: null,
                unitMeasure: null,
                itemId: item.gl_code,
                sortOrder: index,
                source: "GL code catalog",
              }));
          const rows = countryNests.flatMap((nest) => templates.map((template) => ({
            cycle_id: createdCycleId,
            nest_id: nest.nest_id,
            scope_type: "nest",
            scope_label: nest.nest_name,
            department: template.department || "",
            team: null,
            gl_code: template.glCode || null,
            category: template.category || null,
            expense_type: template.expenseType,
            line_type: template.expenseType,
            item_code: template.itemCode || null,
            description: template.description || template.itemCode || "Planned expense",
            unit_measure: template.unitMeasure,
            planned_quantity: null,
            planned_unit_cost: null,
            planned_amount: null,
            vendor_id: null,
            vendor_name_snapshot: null,
            blanket_po: null,
            notes: null,
            source_sheet: template.source,
            source_line_key: `${nest.nest_id}:${template.itemId}`,
            sort_order: template.sortOrder,
            created_by: user.userId,
            updated_by: user.userId,
          })));
          for (let offset = 0; offset < rows.length; offset += 300) {
            const { data: inserted, error: insertError } = await supabase
              .from("app_expense_plan_lines")
              .insert(rows.slice(offset, offset + 300))
              .select("plan_line_id");
            if (insertError) throw new Error(insertError.message);
            starterCounts.plan_lines += inserted?.length ?? 0;
          }
        }
      }

      const { data: existingBudgets, error: budgetReadError } = await supabase
        .from("app_expense_budgets")
        .select("budget_id")
        .eq("cycle_id", createdCycleId)
        .limit(1);
      if (budgetReadError) throw new Error(budgetReadError.message);
      if (!existingBudgets?.length) {
        const { data: quarterPlanRows, error: quarterPlanError } = await supabase
          .from("app_expense_plan_lines")
          .select("nest_id, scope_type, scope_label, department, team, gl_code, category, planned_amount")
          .eq("cycle_id", createdCycleId);
        if (quarterPlanError) throw new Error(quarterPlanError.message);
        const budgetGroups = new Map<string, Record<string, any>>();
        for (const line of quarterPlanRows ?? []) {
          if (!line.gl_code) continue;
          const key = [line.scope_type, line.nest_id ?? "country", line.department ?? "", line.team ?? "", line.gl_code, line.category ?? ""].join("|");
          const existing = budgetGroups.get(key);
          if (existing) {
            existing.budget_amount += Number(line.planned_amount ?? 0);
          } else {
            budgetGroups.set(key, {
              cycle_id: createdCycleId,
              nest_id: line.nest_id,
              scope_type: line.scope_type === "nest" ? "nest" : "country",
              scope_label: line.scope_label ?? country,
              department: line.department ?? "",
              team: line.team,
              gl_code: line.gl_code,
              category: line.category ?? "Uncategorized",
              summary_group: line.category,
              budget_amount: Number(line.planned_amount ?? 0),
              created_by: user.userId,
            });
          }
        }
        let budgetRows = [...budgetGroups.values()];
        if (!budgetRows.length) {
          const { data: glCodes, error: glCodeError } = await supabase
            .from("app_expense_gl_codes")
            .select("gl_code, description, category, summary_group")
            .ilike("country", country)
            .eq("is_active", true)
            .order("gl_code");
          if (glCodeError) throw new Error(glCodeError.message);
          budgetRows = (glCodes ?? []).map((item) => ({
            cycle_id: createdCycleId,
            nest_id: null,
            scope_type: "country",
            scope_label: country,
            department: "Country Ops",
            team: null,
            gl_code: item.gl_code,
            category: item.category ?? "Uncategorized",
            summary_group: item.summary_group,
            budget_amount: 0,
            created_by: user.userId,
          }));
        }
        for (let offset = 0; offset < budgetRows.length; offset += 300) {
          const { data: inserted, error: insertError } = await supabase
            .from("app_expense_budgets")
            .insert(budgetRows.slice(offset, offset + 300))
            .select("budget_id");
          if (insertError) throw new Error(insertError.message);
          starterCounts.budget_lines += inserted?.length ?? 0;
        }
      }

      const { data: fuelAssets, error: fuelAssetsError } = await supabase
        .from("app_expense_fuel_assets")
        .select("asset_id, nest_id, asset_type, vendor_name, consumption_rate, consumption_basis")
        .ilike("country", country)
        .eq("is_active", true);
      if (fuelAssetsError) throw new Error(fuelAssetsError.message);
      if (fuelAssets?.length && countryNests.length) {
        const fuelRows = fuelAssets.map((asset) => ({
          cycle_id: createdCycleId,
          asset_id: asset.asset_id,
          nest_id: asset.nest_id ?? countryNests[0].nest_id,
          projected_monthly_activity: 0,
          consumption_rate: Number(asset.consumption_rate ?? 0),
          consumption_basis: ["per_hour", "per_100km"].includes(String(asset.consumption_basis))
            ? asset.consumption_basis
            : asset.asset_type === "generator" ? "per_hour" : "per_100km",
          cost_per_litre: 0,
          vendor_id: null,
          vendor_name_snapshot: asset.vendor_name ?? null,
          created_by: user.userId,
          updated_at: now,
        }));
        const { data: insertedFuelPlans, error: fuelPlanError } = await supabase
          .from("app_expense_fuel_plans")
          .upsert(fuelRows, {
            onConflict: "cycle_id,asset_id",
            ignoreDuplicates: true,
          })
          .select("fuel_plan_id");
        if (fuelPlanError) throw new Error(fuelPlanError.message);
        starterCounts.fuel_plans = insertedFuelPlans?.length ?? 0;
      }

      return NextResponse.json(
        {
          cycle: {
            ...createdCycle,
            seeded: {
              ...(createdCycle.seeded ?? {}),
              ...Object.fromEntries(
                Object.entries(starterCounts).map(([key, count]) => [
                  key,
                  Number((createdCycle.seeded as Record<string, unknown> | undefined)?.[key] ?? 0) + count,
                ]),
              ),
            },
          },
        },
        { status: 201 },
      );
    }

    const cycleId = String(body.cycleId ?? "");
    if (!cycleId) {
      return NextResponse.json(
        { error: "Select a quarter." },
        { status: 400 },
      );
    }

    const cycle = await readCycle(supabase, cycleId);
    if (!cycle) {
      return NextResponse.json(
        { error: "Quarter not found." },
        { status: 404 },
      );
    }

    const manager = canManageCountry(user, cycle.country);
    const editableActions = new Set([
      "save_fx_rate",
      "save_allocation",
      "save_allocations",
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

    if (editableActions.has(action) && cycle.status !== "open") {
      return NextResponse.json(
        { error: "This quarter is read-only. Open quarters can be edited." },
        { status: 409 },
      );
    }

    if (action === "set_cycle_status") {
      const nextStatus = String(body.status ?? "");
      const valid =
        (cycle.status === "draft" && nextStatus === "open") ||
        (cycle.status === "open" && nextStatus === "closed") ||
        (cycle.status === "in_review" && nextStatus === "open") ||
        (cycle.status === "approved" &&
          ["open", "closed"].includes(nextStatus));

      if (!manager || !valid) {
        return NextResponse.json(
          { error: "That quarter status change is not allowed." },
          { status: 403 },
        );
      }

      if (nextStatus === "closed") {
        const { count, error: pendingError } = await supabase
          .from("app_expense_entries")
          .select("expense_id", { count: "exact", head: true })
          .eq("cycle_id", cycleId)
          .in("status", ["planned", "in_review"]);

        if (pendingError) throw new Error(pendingError.message);

        if ((count ?? 0) > 0) {
          return NextResponse.json(
            {
              error: `Resolve the ${count} pending expense(s) before closing this quarter.`,
            },
            { status: 409 },
          );
        }
      }

      const updates: Record<string, unknown> = {
        status: nextStatus,
        updated_at: now,
      };
      if (nextStatus === "in_review") {
        updates.submitted_by = user.userId;
        updates.submitted_at = now;
      }
      if (nextStatus === "approved") {
        updates.approved_by = user.userId;
        updates.approved_at = now;
        updates.approval_note = String(body.approvalNote ?? "").trim() || null;
      }

      const { error } = await supabase
        .from("app_expense_cycles")
        .update(updates)
        .eq("cycle_id", cycleId);

      if (error?.code === "PT409") {
        return NextResponse.json({ error: error.message }, { status: 409 });
      }
      if (error) throw new Error(error.message);
      return NextResponse.json({ cycleId, status: nextStatus });
    }

    if (action === "save_fx_rate") {
      const rate = Number(body.fxRateToUsd);
      if (!manager || cycle.status !== "open" || !Number.isFinite(rate) || rate <= 0) {
        return NextResponse.json(
          { error: "Enter a valid USD rate." },
          { status: 400 },
        );
      }

      const { error } = await supabase
        .from("app_expense_cycles")
        .update({
          fx_rate_to_usd: rate,
          fx_rate_source: "manual",
          updated_at: now,
        })
        .eq("cycle_id", cycleId);

      if (error) throw new Error(error.message);
      return NextResponse.json({ cycleId, fxRateToUsd: rate });
    }

    if (action === "save_allocation_bucket") {
      if (!manager || cycle.status !== "open") {
        return NextResponse.json(
          { error: "Only a country planner can edit allocation buckets in an open quarter." },
          { status: 403 },
        );
      }

      const nestId = Number(body.nestId);
      const allocationId = String(body.allocationId ?? "").trim() || null;
      const allocationName = String(body.allocationName ?? "").trim();
      const allocationType = String(body.allocationType ?? "custom");
      const allocationKey = String(body.allocationKey ?? "").trim().toLowerCase();
      const allowedTypes = new Set(["general", "fuel_vehicle", "fuel_generator", "custom"]);
      const months = Array.isArray(body.months)
        ? body.months as Array<Record<string, unknown>>
        : [];

      if (
        !Number.isSafeInteger(nestId) ||
        nestId <= 0 ||
        !allocationName ||
        !allowedTypes.has(allocationType) ||
        !/^[a-z][a-z0-9_]{1,59}$/.test(allocationKey) ||
        months.length !== 3
      ) {
        return NextResponse.json({ error: "Enter a name and valid monthly allocations for this category." }, { status: 400 });
      }
      if (
        (allocationType === "general" && allocationKey !== "general") ||
        (allocationType === "fuel_vehicle" && allocationKey !== "fuel_vehicle") ||
        (allocationType === "fuel_generator" && allocationKey !== "fuel_generator")
      ) {
        return NextResponse.json({ error: "The allocation key does not match its category." }, { status: 400 });
      }

      const { data: nest, error: nestError } = await supabase
        .from("company_nests")
        .select("nest_id, country, is_production_nest")
        .eq("nest_id", nestId)
        .maybeSingle();
      if (nestError) throw new Error(nestError.message);
      if (!nest?.is_production_nest || nest.country?.toLowerCase() !== cycle.country.toLowerCase()) {
        return NextResponse.json({ error: "Choose a production nest in this quarter’s country." }, { status: 400 });
      }

      if (allocationId) {
        const { data: existingBucket, error: existingBucketError } = await supabase
          .from("app_expense_allocation_buckets")
          .select("allocation_id, nest_id, allocation_key, allocation_type")
          .eq("allocation_id", allocationId)
          .eq("cycle_id", cycleId)
          .maybeSingle();
        if (existingBucketError) throw new Error(existingBucketError.message);
        if (!existingBucket || Number(existingBucket.nest_id) !== nestId) {
          return NextResponse.json({ error: "Allocation category not found for this nest." }, { status: 404 });
        }
        if (existingBucket.allocation_type !== "custom" && existingBucket.allocation_key !== allocationKey) {
          return NextResponse.json({ error: "Default allocation categories cannot be renamed to another category." }, { status: 400 });
        }
      }

      const firstMonth = (Number(cycle.quarter) - 1) * 3 + 1;
      const allowedMonthStarts = [0, 1, 2].map((offset) =>
        new Date(Date.UTC(Number(cycle.fiscal_year), firstMonth - 1 + offset, 1))
          .toISOString()
          .slice(0, 10),
      );
      const validatedMonths = months.map((month) => ({
        month_start: String(month.monthStart ?? ""),
        allocated_amount: Number(month.allocatedAmount),
      }));
      if (
        validatedMonths.some((month) =>
          !allowedMonthStarts.includes(month.month_start) ||
          !Number.isFinite(month.allocated_amount) ||
          month.allocated_amount < 0 ||
          Math.round(month.allocated_amount * 100) !== month.allocated_amount * 100
        ) || new Set(validatedMonths.map((month) => month.month_start)).size !== 3
      ) {
        return NextResponse.json({ error: "Enter a non-negative amount for each of the quarter’s three months." }, { status: 400 });
      }

      const bucketPayload = {
        ...(allocationId ? { allocation_id: allocationId } : {}),
        cycle_id: cycleId,
        nest_id: nestId,
        allocation_key: allocationKey,
        allocation_name: allocationName,
        allocation_type: allocationType,
        updated_by: user.userId,
        updated_at: now,
        ...(!allocationId ? { created_by: user.userId } : {}),
      };
      const { data: savedBucket, error: saveBucketError } = await supabase
        .from("app_expense_allocation_buckets")
        .upsert(bucketPayload, { onConflict: "cycle_id,nest_id,allocation_key" })
        .select("allocation_id, cycle_id, nest_id, allocation_key, allocation_name, allocation_type, notes")
        .single();
      if (saveBucketError) throw new Error(saveBucketError.message);

      const { error: saveMonthsError } = await supabase
        .from("app_expense_allocation_months")
        .upsert(
          validatedMonths.map((month) => ({
            allocation_id: savedBucket.allocation_id,
            ...month,
            updated_at: now,
          })),
          { onConflict: "allocation_id,month_start" },
        );
      if (saveMonthsError) throw new Error(saveMonthsError.message);

      const { data: totalAllocation, error: totalAllocationError } = await supabase.rpc(
        "app_refresh_nest_quarter_allocation",
        { p_cycle_id: cycleId, p_nest_id: nestId },
      );
      if (totalAllocationError) throw new Error(totalAllocationError.message);

      return NextResponse.json({ allocationBucket: savedBucket, totalAllocation });
    }

    if (action === "delete_allocation_bucket") {
      if (!manager || cycle.status !== "open") {
        return NextResponse.json(
          { error: "Only a country planner can remove allocation categories in an open quarter." },
          { status: 403 },
        );
      }
      const allocationId = String(body.allocationId ?? "").trim();
      if (!allocationId) return NextResponse.json({ error: "Select an allocation category." }, { status: 400 });

      const { data: bucket, error: bucketError } = await supabase
        .from("app_expense_allocation_buckets")
        .select("allocation_id, nest_id, allocation_type")
        .eq("allocation_id", allocationId)
        .eq("cycle_id", cycleId)
        .maybeSingle();
      if (bucketError) throw new Error(bucketError.message);
      if (!bucket) return NextResponse.json({ error: "Allocation category not found." }, { status: 404 });
      if (bucket.allocation_type !== "custom") {
        return NextResponse.json({ error: "Default categories cannot be removed." }, { status: 400 });
      }

      const { count, error: usageError } = await supabase
        .from("app_expense_entries")
        .select("expense_id", { count: "exact", head: true })
        .eq("allocation_id", allocationId);
      if (usageError) throw new Error(usageError.message);
      if ((count ?? 0) > 0) {
        return NextResponse.json({ error: "This category has expense entries and cannot be removed." }, { status: 409 });
      }

      const { error: deleteError } = await supabase
        .from("app_expense_allocation_buckets")
        .delete()
        .eq("allocation_id", allocationId);
      if (deleteError) throw new Error(deleteError.message);

      const { data: totalAllocation, error: totalAllocationError } = await supabase.rpc(
        "app_refresh_nest_quarter_allocation",
        { p_cycle_id: cycleId, p_nest_id: Number(bucket.nest_id) },
      );
      if (totalAllocationError) throw new Error(totalAllocationError.message);
      return NextResponse.json({ deleted: true, totalAllocation });
    }

    if (action === "save_plan_line") {
      const planLineId = String(body.planLineId ?? "").trim();
      const scopeType = String(body.scopeType ?? "nest");
      const nestId = body.nestId === null || body.nestId === "" || body.nestId === undefined
        ? null
        : Number(body.nestId);
      const allowedScopes = ["nest", "country", "hq", "central", "donor_program", "other"];
      const optionalAmount = (value: unknown): number | null => {
        if (value === null || value === undefined || String(value).trim() === "") return null;
        const parsed = Number(value);
        return Number.isFinite(parsed) && parsed >= 0 ? parsed : Number.NaN;
      };
      const plannedQuantity = optionalAmount(body.plannedQuantity);
      const plannedUnitCost = optionalAmount(body.plannedUnitCost);
      const plannedAmount = optionalAmount(body.plannedAmount);

      if (
        !allowedScopes.includes(scopeType) ||
        (scopeType === "nest" && (!nestId || !Number.isSafeInteger(nestId))) ||
        (nestId !== null && (!Number.isSafeInteger(nestId) || nestId <= 0)) ||
        [plannedQuantity, plannedUnitCost, plannedAmount].some((value) => Number.isNaN(value))
      ) {
        return NextResponse.json(
          { error: "Enter valid plan-line scope, quantity, and costs." },
          { status: 400 },
        );
      }

      if (!manager && (nestId === null || !canRecordNest(user, nestId))) {
        return NextResponse.json(
          { error: "You can only edit plan lines for your assigned nest." },
          { status: 403 },
        );
      }
      if (scopeType !== "nest" && !manager) {
        return NextResponse.json(
          { error: "Only country planners can edit country-level plan lines." },
          { status: 403 },
        );
      }

      if (nestId !== null) {
        const { data: nest, error: nestError } = await supabase
          .from("company_nests")
          .select("nest_id, country, is_production_nest")
          .eq("nest_id", nestId)
          .maybeSingle();
        if (nestError) throw new Error(nestError.message);
        if (
          !nest ||
          !nest.is_production_nest ||
          nest.country?.toLowerCase() !== cycle.country.toLowerCase()
        ) {
          return NextResponse.json(
            { error: "Choose a production nest in this country." },
            { status: 400 },
          );
        }
      }

      let vendorNameSnapshot = String(body.vendorNameSnapshot ?? "").trim() || null;
      const vendorId = String(body.vendorId ?? "").trim() || null;
      if (vendorId) {
        const { data: vendor, error: vendorError } = await supabase
          .from("app_expense_catalog_vendors")
          .select("vendor_id, vendor_name")
          .eq("vendor_id", vendorId)
          .ilike("country", cycle.country)
          .eq("is_active", true)
          .maybeSingle();
        if (vendorError) throw new Error(vendorError.message);
        if (!vendor) {
          return NextResponse.json(
            { error: "Choose an active vendor from this country." },
            { status: 400 },
          );
        }
        vendorNameSnapshot = vendor.vendor_name;
      }

      const lineValues = {
        cycle_id: cycleId,
        nest_id: nestId,
        scope_type: scopeType,
        scope_label: String(body.scopeLabel ?? "").trim() || null,
        department: String(body.department ?? "").trim(),
        team: String(body.team ?? "").trim() || null,
        gl_code: String(body.glCode ?? "").trim() || null,
        category: String(body.category ?? "").trim() || null,
        expense_type: String(body.expenseType ?? "").trim() || null,
        line_type: String(body.lineType ?? "").trim() || null,
        item_code: String(body.itemCode ?? "").trim() || null,
        description: String(body.description ?? "").trim(),
        unit_measure: String(body.unitMeasure ?? "").trim() || null,
        planned_quantity: plannedQuantity,
        planned_unit_cost: plannedUnitCost,
        planned_amount: plannedAmount,
        vendor_id: vendorId,
        vendor_name_snapshot: vendorNameSnapshot,
        blanket_po: String(body.blanketPo ?? "").trim() || null,
        notes: String(body.notes ?? "").trim() || null,
        updated_by: user.userId,
        updated_at: now,
      };

      let savedLine;
      if (planLineId) {
        const { data: existing, error: existingError } = await supabase
          .from("app_expense_plan_lines")
          .select("plan_line_id, nest_id")
          .eq("plan_line_id", planLineId)
          .eq("cycle_id", cycleId)
          .maybeSingle();
        if (existingError) throw new Error(existingError.message);
        if (!existing) {
          return NextResponse.json({ error: "Plan line not found." }, { status: 404 });
        }
        if (!manager && (!existing.nest_id || !canRecordNest(user, Number(existing.nest_id)))) {
          return NextResponse.json({ error: "You cannot edit this plan line." }, { status: 403 });
        }
        const { data, error } = await supabase
          .from("app_expense_plan_lines")
          .update(lineValues)
          .eq("plan_line_id", planLineId)
          .select("*")
          .single();
        if (error) throw new Error(error.message);
        savedLine = data;
      } else {
        const { data, error } = await supabase
          .from("app_expense_plan_lines")
          .insert({ ...lineValues, created_by: user.userId })
          .select("*")
          .single();
        if (error) throw new Error(error.message);
        savedLine = data;
      }

      return NextResponse.json({ planLine: savedLine }, { status: planLineId ? 200 : 201 });
    }

    if (action === "delete_plan_line") {
      const planLineId = String(body.planLineId ?? "").trim();
      if (!planLineId) {
        return NextResponse.json({ error: "Select a plan line to remove." }, { status: 400 });
      }
      const { data: line, error: lineError } = await supabase
        .from("app_expense_plan_lines")
        .select("plan_line_id, nest_id")
        .eq("plan_line_id", planLineId)
        .eq("cycle_id", cycleId)
        .maybeSingle();
      if (lineError) throw new Error(lineError.message);
      if (!line) return NextResponse.json({ error: "Plan line not found." }, { status: 404 });
      if (!manager && (!line.nest_id || !canRecordNest(user, Number(line.nest_id)))) {
        return NextResponse.json({ error: "You cannot remove this plan line." }, { status: 403 });
      }
      const { error } = await supabase
        .from("app_expense_plan_lines")
        .delete()
        .eq("plan_line_id", planLineId);
      if (error) throw new Error(error.message);
      return NextResponse.json({ planLineId, deleted: true });
    }

    if (action === "save_budget_line") {
      if (!manager || cycle.status !== "open") {
        return NextResponse.json(
          { error: "Only country planners can edit this quarter’s budget." },
          { status: 403 },
        );
      }

      const nestId = body.nestId ? Number(body.nestId) : null;
      const budgetAmount = Number(body.budgetAmount);
      const glCode = String(body.glCode ?? "").trim();
      const category = String(body.category ?? "").trim();
      const scopeType = String(body.scopeType ?? "nest");
      const allowedScopes = [
        "nest",
        "country",
        "hq",
        "central",
        "donor_program",
        "other",
      ];

      if (
        (nestId !== null && (!Number.isSafeInteger(nestId) || nestId <= 0)) ||
        !Number.isFinite(budgetAmount) ||
        budgetAmount < 0 ||
        !glCode ||
        !category ||
        !allowedScopes.includes(scopeType)
      ) {
        return NextResponse.json(
          { error: "Enter valid budget line details." },
          { status: 400 },
        );
      }

      const { data, error } = await supabase
        .from("app_expense_budgets")
        .insert({
          cycle_id: cycleId,
          nest_id: nestId,
          scope_type: scopeType,
          scope_label: String(body.scopeLabel ?? "").trim() || null,
          department: String(body.department ?? "").trim(),
          team: String(body.team ?? "").trim() || null,
          gl_code: glCode,
          category,
          summary_group: String(body.summaryGroup ?? "").trim() || null,
          budget_amount: budgetAmount,
          blanket_po: String(body.blanketPo ?? "").trim() || null,
          unit_measure: String(body.unitMeasure ?? "").trim() || null,
          quantity: body.quantity ? Number(body.quantity) : null,
          unit_cost: body.unitCost ? Number(body.unitCost) : null,
          notes: String(body.notes ?? "").trim() || null,
          created_by: user.userId,
        })
        .select(
          "budget_id, cycle_id, nest_id, scope_type, scope_label, department, team, gl_code, category, summary_group, budget_amount, blanket_po, quantity, unit_measure, unit_cost, notes",
        )
        .single();

      if (error) throw new Error(error.message);
      return NextResponse.json({ budgetLine: data }, { status: 201 });
    }

    if (action === "add_expense") {
      const nestId = Number(body.nestId);
      const itemId = String(body.itemId ?? "");
      const vendorId = String(body.vendorId ?? "");
      const allocationId = String(body.allocationId ?? "");
      const fuelAssetId = String(body.fuelAssetId ?? "").trim() || null;
      const expenseDate = String(body.expenseDate ?? "").slice(0, 10);
      const quantity = Number(body.quantity);
      const unitCost = Number(body.unitCost);
      const amount = Number(body.amount);
      const status = String(body.status ?? "in_review");

      if (
        cycle.status !== "open" ||
        !canRecordNest(user, nestId) ||
        !itemId ||
        !vendorId ||
        !allocationId ||
        !/^\d{4}-\d{2}-\d{2}$/.test(expenseDate) ||
        !Number.isFinite(quantity) ||
        quantity <= 0 ||
        !Number.isFinite(unitCost) ||
        unitCost < 0 ||
        !Number.isFinite(amount) ||
        amount <= 0 ||
        !["planned", "in_review", "actual"].includes(status)
      ) {
        return NextResponse.json(
          { error: "Complete the expense fields and confirm the quarter is open." },
          { status: 400 },
        );
      }

      const { data: nest, error: nestError } = await supabase
        .from("company_nests")
        .select("nest_id, country")
        .eq("nest_id", nestId)
        .eq("is_production_nest", true)
        .maybeSingle();

      if (nestError) throw new Error(nestError.message);
      if (!nest || nest.country?.toLowerCase() !== cycle.country.toLowerCase()) {
        return NextResponse.json(
          { error: "The selected nest is not in this quarter’s country." },
          { status: 400 },
        );
      }

      const quarterStartMonth = (Number(cycle.quarter) - 1) * 3 + 1;
      const firstDay = new Date(Date.UTC(Number(cycle.fiscal_year), quarterStartMonth - 1, 1));
      const endDay = new Date(Date.UTC(Number(cycle.fiscal_year), quarterStartMonth + 2, 0));
      const dateObj = new Date(`${expenseDate}T00:00:00.000Z`);
      if (Number.isNaN(dateObj.getTime()) || dateObj < firstDay || dateObj > endDay) {
        return NextResponse.json({ error: "Choose an expense date within this quarter." }, { status: 400 });
      }

      const { data: allocationBucket, error: allocationBucketError } = await supabase
        .from("app_expense_allocation_buckets")
        .select("allocation_id, nest_id, allocation_type, allocation_name")
        .eq("allocation_id", allocationId)
        .eq("cycle_id", cycleId)
        .maybeSingle();
      if (allocationBucketError) throw new Error(allocationBucketError.message);
      if (!allocationBucket || Number(allocationBucket.nest_id) !== nestId) {
        return NextResponse.json({ error: "Choose a budget allocation belonging to this nest." }, { status: 400 });
      }

      const isFuelAllocation = ["fuel_generator", "fuel_vehicle"].includes(String(allocationBucket.allocation_type));
      if (isFuelAllocation && (!receiptPhoto || !pumpReadingPhoto)) {
        return NextResponse.json(
          { error: "Fuel expenses require both a receipt photo and a fuel pump reading photo." },
          { status: 400 },
        );
      }
      if (!isFuelAllocation && (receiptPhoto || pumpReadingPhoto)) {
        return NextResponse.json(
          { error: "Receipt and pump reading photos are accepted only for fuel expenses." },
          { status: 400 },
        );
      }
      if (receiptPhoto && pumpReadingPhoto && receiptPhoto.size + pumpReadingPhoto.size > MAX_EVIDENCE_TOTAL_BYTES) {
        return NextResponse.json(
          { error: "The two photos must total 4 MB or less. Choose smaller images and try again." },
          { status: 400 },
        );
      }
      if (receiptPhoto) {
        const validationError = await validateEvidencePhoto(receiptPhoto, "Receipt photo");
        if (validationError) return NextResponse.json({ error: validationError }, { status: 400 });
      }
      if (pumpReadingPhoto) {
        const validationError = await validateEvidencePhoto(pumpReadingPhoto, "Fuel pump reading photo");
        if (validationError) return NextResponse.json({ error: validationError }, { status: 400 });
      }

      let fuelAsset: Record<string, unknown> | null = null;
      if (["fuel_vehicle", "fuel_generator"].includes(String(allocationBucket.allocation_type))) {
        const expectedAssetType = allocationBucket.allocation_type === "fuel_generator" ? "generator" : "vehicle";
        if (!fuelAssetId) {
          return NextResponse.json({ error: "Select the vehicle or genset that used the fuel." }, { status: 400 });
        }
        const { data, error: assetError } = await supabase
          .from("app_expense_fuel_assets")
          .select("asset_id, country, nest_id, asset_type, is_active")
          .eq("asset_id", fuelAssetId)
          .eq("is_active", true)
          .maybeSingle();
        if (assetError) throw new Error(assetError.message);
        if (!data || data.country?.toLowerCase() !== cycle.country.toLowerCase() ||
          ![null, nestId].includes(data.nest_id == null ? null : Number(data.nest_id)) ||
          data.asset_type !== expectedAssetType) {
          return NextResponse.json({ error: "Select an active fuel asset of the matching type assigned to this nest or country." }, { status: 400 });
        }
        fuelAsset = data as Record<string, unknown>;
      } else if (fuelAssetId) {
        return NextResponse.json({ error: "Fuel assets can only be attached to a fuel allocation." }, { status: 400 });
      }

      const [itemResult, vendorResult, allocationResult, monthlyAllocationResult] = await Promise.all([
        supabase
          .from("app_expense_catalog_items")
          .select(
            "item_id, item_code, item_name, category, department, gl_code, expense_type, unit_measure, summary_group",
          )
          .eq("item_id", itemId)
          .ilike("country", cycle.country)
          .eq("is_active", true)
          .maybeSingle(),
        supabase
          .from("app_expense_catalog_vendors")
          .select("vendor_id, vendor_name")
          .eq("vendor_id", vendorId)
          .ilike("country", cycle.country)
          .eq("is_active", true)
          .maybeSingle(),
        supabase
          .from("app_expense_nest_allocations")
          .select("allocation_id")
          .eq("cycle_id", cycleId)
          .eq("nest_id", nestId)
          .maybeSingle(),
        supabase
          .from("app_expense_allocation_months")
          .select("monthly_allocation_id")
          .eq("allocation_id", allocationId)
          .eq("month_start", `${expenseDate.slice(0, 7)}-01`)
          .maybeSingle(),
      ]);

      if (itemResult.error) throw new Error(itemResult.error.message);
      if (vendorResult.error) throw new Error(vendorResult.error.message);
      if (allocationResult.error) throw new Error(allocationResult.error.message);
      if (monthlyAllocationResult.error) throw new Error(monthlyAllocationResult.error.message);

      if (!itemResult.data || !vendorResult.data || !allocationResult.data || !monthlyAllocationResult.data) {
        return NextResponse.json(
          { error: "The item, vendor, and nest allocation must be valid for this country." },
          { status: 400 },
        );
      }

      if (!isFuelAllocation && [body.category, itemResult.data.category].some(
        (value) => String(value ?? "").trim().toLowerCase() === "fuel",
      )) {
        return NextResponse.json(
          { error: "Choose the generator or vehicle fuel allocation for this item." },
          { status: 400 },
        );
      }

      const admin = isFuelAllocation ? createAdminClient() : null;
      let receiptDetails: { receipt_number: string; receipt_total: number; receipt_file_sha256: string } | null = null;
      if (admin && receiptPhoto) {
        const photoBytes = Buffer.from(await receiptPhoto.arrayBuffer());
        const receiptHash = createHash("sha256").update(photoBytes).digest("hex");
        const activeExpenses = () => admin.from("app_expense_entries")
          .select("receipt_total")
          .in("status", ["planned", "in_review", "approved", "actual"])
          .limit(1);
        const matchingFile = await activeExpenses().eq("receipt_file_sha256", receiptHash);
        if (isMissingReceiptColumn(matchingFile.error)) return receiptValidationUnavailable();
        if (matchingFile.error) throw new Error(matchingFile.error.message);
        if (matchingFile.data?.length) {
          return NextResponse.json({ error: DUPLICATE_RECEIPT_PHOTO }, { status: 409 });
        }

        let scan;
        try {
          scan = await scanFuelReceipt(photoBytes, cycle.currency_code);
        } catch (error) {
          console.error("Could not scan the fuel receipt.", error);
          return NextResponse.json(
            { error: "The receipt scanner is temporarily unavailable. Try again shortly." },
            { status: 503 },
          );
        }
        if (!scan.ok) return NextResponse.json({ error: scan.error }, { status: 422 });

        const matchingNumber = await activeExpenses()
          .eq("vendor_id", vendorId)
          .eq("receipt_number_key", scan.receiptNumberKey)
          .maybeSingle();
        if (isMissingReceiptColumn(matchingNumber.error)) return receiptValidationUnavailable();
        if (matchingNumber.error) throw new Error(matchingNumber.error.message);
        if (matchingNumber.data) {
          const previousTotal = matchingNumber.data.receipt_total;
          const conflict = previousTotal != null && Math.round(Number(previousTotal) * 100) !== scan.totalCents;
          return NextResponse.json({ error: conflict ? CONFLICTING_RECEIPT_TOTAL : DUPLICATE_RECEIPT_NUMBER }, { status: 409 });
        }

        if (Math.round(amount * 100) !== scan.totalCents) {
          return NextResponse.json({
            error: `The scan read ${cycle.currency_code} ${(scan.totalCents / 100).toFixed(2)} as the receipt total. Correct the expense amount or retake the photo if the scan is wrong.`,
          }, { status: 422 });
        }
        receiptDetails = {
          receipt_number: scan.receiptNumber,
          receipt_total: scan.totalCents / 100,
          receipt_file_sha256: receiptHash,
        };
      }

      const cleanupEvidence = async (paths: string[]) => {
        if (!admin || !paths.length) return;
        const { error } = await admin.storage.from(EXPENSE_EVIDENCE_BUCKET).remove(paths);
        if (error) console.error("Could not remove evidence for an unsaved fuel expense.", error);
      };
      const uploadedEvidencePaths: string[] = [];
      const evidenceFolder = `${cycle.cycle_id}/${nestId}/${crypto.randomUUID()}`;
      const uploadEvidence = async (file: File | null, filename: string) => {
        if (!admin || !file) return null;
        const contentType = file.type.toLowerCase();
        const path = `${evidenceFolder}/${filename}.${evidenceExtension(contentType)}`;
        const { error: uploadError } = await admin.storage
          .from(EXPENSE_EVIDENCE_BUCKET)
          .upload(path, file, {
            cacheControl: "3600",
            contentType,
            upsert: false,
          });
        if (uploadError) throw new Error(`Unable to store ${filename === "receipt" ? "receipt" : "pump reading"} photo: ${uploadError.message}`);
        uploadedEvidencePaths.push(path);
        return path;
      };

      let receiptPhotoPath: string | null = null;
      let pumpReadingPhotoPath: string | null = null;
      try {
        receiptPhotoPath = await uploadEvidence(receiptPhoto, "receipt");
        pumpReadingPhotoPath = await uploadEvidence(pumpReadingPhoto, "pump-reading");
      } catch (uploadError) {
        await cleanupEvidence(uploadedEvidencePaths);
        throw uploadError;
      }

      // The fuel insert uses the service role only after the caller’s scope,
      // catalog choices and receipt have all been validated above.
      const { data: expense, error } = await (admin ?? supabase)
        .from("app_expense_entries")
        .insert({
          cycle_id: cycleId,
          nest_id: nestId,
          allocation_id: allocationId,
          fuel_asset_id: fuelAsset ? fuelAsset.asset_id : null,
          expense_date: expenseDate,
          ...(isFuelAllocation ? {
            fuel_lead_review: true,
            ...receiptDetails,
            receipt_photo_path: receiptPhotoPath,
            pump_reading_photo_path: pumpReadingPhotoPath,
          } : {}),
          item_id: itemId,
          vendor_id: vendorId,
          item_code_snapshot: itemResult.data.item_code,
          item_name_snapshot: itemResult.data.item_name,
          vendor_name_snapshot: vendorResult.data.vendor_name,
          amount,
          actual_amount: !isFuelAllocation && status === "actual" ? amount : null,
          status: isFuelAllocation ? "in_review" : status,
          department:
            String(body.department ?? "").trim() ||
            itemResult.data.department ||
            null,
          team: String(body.team ?? "").trim() || null,
          gl_code:
            String(body.glCode ?? "").trim() || itemResult.data.gl_code || null,
          category:
            fuelAsset
              ? "Fuel"
              : String(body.category ?? "").trim() ||
                itemResult.data.category ||
                null,
          expense_type: resolveEntryExpenseType(
            body.expenseType,
            itemResult.data.expense_type,
          ),
          summary_group:
            String(body.summaryGroup ?? "").trim() ||
            itemResult.data.summary_group ||
            null,
          description: String(body.description ?? "").trim(),
          unit_measure:
            String(body.unitMeasure ?? "").trim() ||
            itemResult.data.unit_measure ||
            null,
          quantity,
          unit_cost: unitCost,
          blanket_po: String(body.blanketPo ?? "").trim() || null,
          comment: String(body.comment ?? "").trim(),
          created_by: user.userId,
        })
        .select(
          "expense_id, cycle_id, nest_id, allocation_id, fuel_asset_id, expense_date, item_code_snapshot, item_name_snapshot, vendor_name_snapshot, amount, actual_amount, status, department, team, gl_code, category, expense_type, summary_group, description, unit_measure, quantity, unit_cost, blanket_po, comment, created_by, created_at",
        )
        .single();

      if (error) {
        await cleanupEvidence(uploadedEvidencePaths);
        if (isMissingReceiptColumn(error)) return receiptValidationUnavailable();
        if (error.code === "23505") {
          if (error.message.includes("app_fuel_receipt_vendor_number_uidx")) {
            return NextResponse.json({ error: DUPLICATE_RECEIPT_NUMBER }, { status: 409 });
          }
          if (error.message.includes("app_fuel_receipt_file_uidx")) {
            return NextResponse.json({ error: DUPLICATE_RECEIPT_PHOTO }, { status: 409 });
          }
        }
        if (isFuelAllocation && isMissingEvidenceColumnsError(error)) {
          return NextResponse.json(
            { error: "Fuel photo evidence cannot be saved until migration 202612140001_generator_fuel_evidence.sql is run in the Supabase database." },
            { status: 503 },
          );
        }
        if (isFuelAllocation && /fuel_lead_review/i.test(error.message) &&
          ["42703", "PGRST204"].includes(error.code)) {
          return NextResponse.json(
            { error: "Fuel approval requires migration 202612250001_nest_lead_fuel_approval.sql." },
            { status: 503 },
          );
        }
        throw new Error(error.message);
      }

      const quoteInputs = Array.isArray(body.quotes)
        ? (body.quotes as Array<Record<string, unknown>>)
        : [];
      const quoteIds = [
        vendorId,
        ...quoteInputs.map((quote) => String(quote.vendorId ?? "")),
      ].filter(Boolean);

      if (quoteIds.length) {
        const { data: quoteVendors, error: quoteVendorError } = await supabase
          .from("app_expense_catalog_vendors")
          .select("vendor_id, vendor_name")
          .in("vendor_id", quoteIds)
          .ilike("country", cycle.country)
          .eq("is_active", true);

        if (quoteVendorError) {
          if (!isFuelAllocation) throw new Error(quoteVendorError.message);
          console.error("Could not load vendors for fuel submission quotes.", quoteVendorError);
          return NextResponse.json({ expense, awaitsNestLead: true, quoteWarning: true }, { status: 201 });
        }

        const vendorNames = new Map(
          (quoteVendors ?? []).map((row) => [row.vendor_id, row.vendor_name]),
        );

        const quoteRows = [
          {
            vendorId,
            unitCost,
            totalCost: amount,
            note: "Selected vendor",
            selected: true,
          },
          ...quoteInputs.map((quote) => ({
            vendorId: String(quote.vendorId ?? ""),
            unitCost: Number(quote.unitCost),
            totalCost: Number(quote.totalCost),
            note: String(quote.note ?? ""),
            selected: false,
          })),
        ]
          .filter(
            (quote) =>
              vendorNames.has(quote.vendorId) &&
              Number.isFinite(quote.unitCost) &&
              quote.unitCost >= 0 &&
              Number.isFinite(quote.totalCost) &&
              quote.totalCost >= 0,
          )
          .map((quote) => ({
            expense_id: expense.expense_id,
            vendor_id: quote.vendorId,
            vendor_name_snapshot: vendorNames.get(quote.vendorId),
            unit_cost: quote.unitCost,
            total_cost: quote.totalCost,
            note: quote.note || null,
            is_selected: quote.selected,
            created_by: user.userId,
            updated_at: now,
          }));

        if (quoteRows.length) {
          const { error: quoteError } = await supabase
            .from("app_expense_vendor_quotes")
            .upsert(quoteRows, {
              onConflict: "expense_id,vendor_name_snapshot",
            });
          if (quoteError) {
            if (!isFuelAllocation) throw new Error(quoteError.message);
            console.error("Could not save fuel submission quotes.", quoteError);
            return NextResponse.json({ expense, awaitsNestLead: true, quoteWarning: true }, { status: 201 });
          }
        }
      }

      return NextResponse.json({ expense, awaitsNestLead: isFuelAllocation }, { status: 201 });
    }

    if (action === "review_expense") {
      const expenseId = String(body.expenseId ?? "");
      const status = String(body.status ?? "");
      const reviewNote = String(body.reviewNote ?? "").trim();

      if (
        !manager ||
        !["open", "in_review"].includes(cycle.status) ||
        !expenseId ||
        !["approved", "rejected", "actual"].includes(status)
      ) {
        return NextResponse.json(
          { error: "You cannot review this expense." },
          { status: 403 },
        );
      }

      const { data: current, error: currentError } = await supabase
        .from("app_expense_entries")
        .select("expense_id, created_by, amount, actual_amount, status, nest_id, allocation_id, expense_date, fuel_asset_id, category")
        .eq("expense_id", expenseId)
        .eq("cycle_id", cycleId)
        .maybeSingle();

      if (currentError) throw new Error(currentError.message);
      if (!current) {
        return NextResponse.json(
          { error: "Expense line not found." },
          { status: 404 },
        );
      }
      if (awaitsNestLead(current)) {
        return NextResponse.json(
          { error: "The assigned nest lead must review this fuel submission from the Nest Lead dashboard." },
          { status: 403 },
        );
      }
      if (current.created_by === user.userId) {
        return NextResponse.json(
          { error: "You cannot review a line you created." },
          { status: 403 },
        );
      }
      if (!["planned", "in_review"].includes(String(current.status))) {
        return NextResponse.json(
          { error: "This expense has already been reviewed." },
          { status: 409 },
        );
      }

      const rawActualAmount = body.actualAmount;
      const hasActualAmount =
        rawActualAmount !== null &&
        rawActualAmount !== undefined &&
        String(rawActualAmount).trim() !== "";
      const parsedActualAmount = hasActualAmount
        ? Number(rawActualAmount)
        : Number(current.actual_amount ?? current.amount);

      if (
        status !== "rejected" &&
        (!Number.isFinite(parsedActualAmount) || parsedActualAmount < 0)
      ) {
        return NextResponse.json(
          { error: "Enter a valid actual amount." },
          { status: 400 },
        );
      }

      const actualAmount = status === "rejected" ? null : parsedActualAmount;

      if (status !== "rejected") {
        const nestId = Number(current.nest_id);
        const [allocationResult, entriesResult] = await Promise.all([
          supabase
            .from("app_expense_nest_allocations")
            .select("allocation_amount")
            .eq("cycle_id", cycleId)
            .eq("nest_id", nestId)
            .maybeSingle(),
          supabase
            .from("app_expense_entries")
            .select("expense_id, amount, actual_amount, status, allocation_id, expense_date, fuel_asset_id, category")
            .eq("cycle_id", cycleId)
            .eq("nest_id", nestId),
        ]);

        if (allocationResult.error) {
          throw new Error(allocationResult.error.message);
        }
        if (entriesResult.error) throw new Error(entriesResult.error.message);
        const thisMonth = String(current.expense_date ?? "").slice(0, 7);
        let allocated = Number(allocationResult.data?.allocation_amount ?? 0);
        let otherExpenses = (entriesResult.data ?? [])
          .filter((entry) => entry.expense_id !== expenseId &&
            countsTowardSpend(entry))
          .reduce((sum, entry) => sum + Number(entry.actual_amount ?? entry.amount ?? 0), 0);
        if (current.allocation_id && thisMonth) {
          const [monthlyResult, bucketEntriesResult] = await Promise.all([
            supabase.from("app_expense_allocation_months")
              .select("allocated_amount")
              .eq("allocation_id", current.allocation_id)
              .eq("month_start", `${thisMonth}-01`)
              .maybeSingle(),
            supabase.from("app_expense_entries")
              .select("expense_id, amount, actual_amount, status, fuel_asset_id, category")
              .eq("cycle_id", cycleId)
              .eq("nest_id", nestId)
              .eq("allocation_id", current.allocation_id)
              .eq("expense_date", current.expense_date),
          ]);
          if (monthlyResult.error) throw new Error(monthlyResult.error.message);
          if (bucketEntriesResult.error) throw new Error(bucketEntriesResult.error.message);
          allocated = Number(monthlyResult.data?.allocated_amount ?? 0);
          otherExpenses = (bucketEntriesResult.data ?? [])
            .filter((entry) => entry.expense_id !== expenseId &&
              countsTowardSpend(entry))
            .reduce((sum, entry) => sum + Number(entry.actual_amount ?? entry.amount ?? 0), 0);
        }
        const remainingBeforeThisExpense = allocated - otherExpenses;

        if (
          parsedActualAmount > remainingBeforeThisExpense &&
          !reviewNote
        ) {
          return NextResponse.json(
            {
              error:
                "This actual cost exceeds the nest’s remaining allocation. Add a review note to approve the overrun.",
            },
            { status: 409 },
          );
        }
      }

      const { error } = await supabase
        .from("app_expense_entries")
        .update({
          status,
          actual_amount: actualAmount,
          reviewed_by: user.userId,
          reviewed_at: now,
          review_note: reviewNote || null,
        })
        .eq("expense_id", expenseId)
        .eq("cycle_id", cycleId);

      if (error) throw new Error(error.message);
      return NextResponse.json({ expenseId, status, actualAmount });
    }

    if (action === "add_fuel_asset") {
      const assetType = String(body.assetType ?? "");
      const identifier = String(body.identifier ?? "").trim();
      const requestedNestId = body.nestId ? Number(body.nestId) : null;

      if (
        !manager ||
        cycle.status !== "open" ||
        !["vehicle", "generator", "fuel_card", "other"].includes(assetType) ||
        !identifier
      ) {
        return NextResponse.json(
          { error: "Enter a valid asset identifier and type." },
          { status: 400 },
        );
      }

      if (requestedNestId !== null) {
        if (!Number.isSafeInteger(requestedNestId) || requestedNestId <= 0) {
          return NextResponse.json({ error: "Choose a valid production nest." }, { status: 400 });
        }
        const { data: assetNest, error: assetNestError } = await supabase
          .from("company_nests")
          .select("nest_id, country, is_production_nest")
          .eq("nest_id", requestedNestId)
          .maybeSingle();
        if (assetNestError) throw new Error(assetNestError.message);
        if (!assetNest || !assetNest.is_production_nest || assetNest.country?.toLowerCase() !== cycle.country.toLowerCase()) {
          return NextResponse.json({ error: "Choose a production nest in this country." }, { status: 400 });
        }
      }

      const { data, error } = await supabase
        .from("app_expense_fuel_assets")
        .insert({
          country: cycle.country,
          nest_id: requestedNestId,
          asset_type: assetType,
          identifier,
          model: String(body.model ?? "").trim() || null,
          purpose: String(body.purpose ?? "").trim() || null,
          fuel_type: String(body.fuelType ?? "").trim() || null,
          vendor_name: String(body.vendorName ?? "").trim() || null,
          consumption_rate: body.consumptionRate
            ? Number(body.consumptionRate)
            : null,
          consumption_basis: body.consumptionBasis || null,
          notes: String(body.notes ?? "").trim() || null,
          created_by: user.userId,
          updated_at: now,
        })
        .select(
          "asset_id, country, nest_id, asset_type, identifier, model, purpose, fuel_type, vendor_name, consumption_rate, consumption_basis, is_active, notes",
        )
        .single();

      if (error) throw new Error(error.message);
      return NextResponse.json({ asset: data }, { status: 201 });
    }

    if (action === "save_fuel_plan") {
      const assetId = String(body.assetId ?? "");
      const requestedNestId = Number(body.nestId);
      const nestId = Number.isSafeInteger(requestedNestId) && requestedNestId > 0
        ? requestedNestId
        : 0;
      const monthly = Number(body.projectedMonthlyActivity);
      const consumption = Number(body.consumptionRate);
      const basis = String(body.consumptionBasis ?? "");
      const costPerLitre = Number(body.costPerLitre);

      if (
        cycle.status !== "open" ||
        (!manager && !canRecordNest(user, nestId)) ||
        !assetId ||
        !nestId ||
        !Number.isFinite(monthly) ||
        monthly < 0 ||
        !Number.isFinite(consumption) ||
        consumption < 0 ||
        !Number.isFinite(costPerLitre) ||
        costPerLitre < 0 ||
        !["per_100km", "per_hour"].includes(basis)
      ) {
        return NextResponse.json(
          { error: "Enter valid fuel planning details." },
          { status: 400 },
        );
      }

      const { data: asset, error: assetError } = await supabase
        .from("app_expense_fuel_assets")
        .select("asset_id, country, nest_id, asset_type")
        .eq("asset_id", assetId)
        .eq("is_active", true)
        .maybeSingle();

      if (assetError) throw new Error(assetError.message);
      if (
        !asset ||
        asset.country.toLowerCase() !== cycle.country.toLowerCase() ||
        (asset.nest_id !== null && Number(asset.nest_id) !== nestId)
      ) {
        return NextResponse.json(
          { error: "Choose an active asset from this country." },
          { status: 400 },
        );
      }

      const { data: nest, error: nestError } = await supabase
        .from("company_nests")
        .select("nest_id, country, is_production_nest")
        .eq("nest_id", nestId)
        .maybeSingle();
      if (nestError) throw new Error(nestError.message);
      if (!nest || !nest.is_production_nest || nest.country?.toLowerCase() !== cycle.country.toLowerCase()) {
        return NextResponse.json({ error: "Choose a production nest in this country." }, { status: 400 });
      }

      const vendorId = String(body.vendorId ?? "").trim() || null;
      let vendorNameSnapshot = String(body.vendorNameSnapshot ?? "").trim() || null;
      if (!vendorId) {
        return NextResponse.json({ error: "Select a fuel vendor from this country." }, { status: 400 });
      }
      if (vendorId) {
        const { data: vendor, error: vendorError } = await supabase
          .from("app_expense_catalog_vendors")
          .select("vendor_id, vendor_name")
          .eq("vendor_id", vendorId)
          .ilike("country", cycle.country)
          .eq("is_active", true)
          .maybeSingle();
        if (vendorError) throw new Error(vendorError.message);
        if (!vendor) {
          return NextResponse.json({ error: "Choose a vendor from this country." }, { status: 400 });
        }
        vendorNameSnapshot = vendor.vendor_name;
      }

      const { data, error } = await supabase
        .from("app_expense_fuel_plans")
        .upsert(
          {
            cycle_id: cycleId,
            asset_id: assetId,
            nest_id: nestId,
            projected_monthly_activity: monthly,
            consumption_rate: consumption,
            consumption_basis: basis,
            cost_per_litre: costPerLitre,
            vendor_id: vendorId,
            vendor_name_snapshot: vendorNameSnapshot,
            notes: String(body.notes ?? "").trim() || null,
            created_by: user.userId,
            updated_at: now,
          },
          { onConflict: "cycle_id,asset_id" },
        )
        .select(
          "fuel_plan_id, cycle_id, asset_id, nest_id, projected_monthly_activity, consumption_rate, consumption_basis, cost_per_litre, estimated_quarterly_litres, estimated_quarterly_cost, vendor_id, vendor_name_snapshot, actual_monthly_activity, actual_quarterly_litres, actual_quarterly_cost, actual_notes",
        )
        .single();

      if (error) throw new Error(error.message);
      return NextResponse.json({ fuelPlan: data });
    }

    if (action === "record_fuel_actual") {
      const planId = String(body.fuelPlanId ?? "");
      const actualMonthly = Number(body.actualMonthlyActivity);
      const actualLitres = Number(body.actualQuarterlyLitres);
      const actualCost = Number(body.actualQuarterlyCost);

      if (
        !manager ||
        cycle.status !== "open" ||
        !planId ||
        !Number.isFinite(actualMonthly) ||
        actualMonthly < 0 ||
        !Number.isFinite(actualLitres) ||
        actualLitres < 0 ||
        !Number.isFinite(actualCost) ||
        actualCost < 0
      ) {
        return NextResponse.json(
          { error: "Enter valid actual fuel results." },
          { status: 400 },
        );
      }

      const { error } = await supabase
        .from("app_expense_fuel_plans")
        .update({
          actual_monthly_activity: actualMonthly,
          actual_quarterly_litres: actualLitres,
          actual_quarterly_cost: actualCost,
          actual_notes: String(body.actualNotes ?? "").trim() || null,
          actual_recorded_by: user.userId,
          actual_recorded_at: now,
        })
        .eq("fuel_plan_id", planId)
        .eq("cycle_id", cycleId);

      if (error) throw new Error(error.message);
      return NextResponse.json({ fuelPlanId: planId, actualRecorded: true });
    }

    return NextResponse.json(
      { error: "Unsupported expense action." },
      { status: 400 },
    );
  } catch (error) {
    return fail(error, "Unable to save quarterly expense data.");
  }
}
