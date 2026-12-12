import { NextResponse } from "next/server";
import { randomUUID } from "node:crypto";
import { createAdminClient } from "@/lib/supabase/admin";
import { createClient } from "@/lib/supabase/server";
import { getUserContext, hasRole } from "@/lib/auth/get-user-context";
import {
  findNestSheet,
  normalizeWorkbookText,
  parseNestDetailRows,
  parseWorkbookPeriod,
  readSummaryTotals,
} from "@/lib/expenses/workbook-normalizer";
import { parseXlsxWorkbook, workbookSha256, type XlsxSheet } from "@/lib/expenses/xlsx-reader";

export const runtime = "nodejs";

type AppUser = NonNullable<Awaited<ReturnType<typeof getUserContext>>>;
type WorkbookCatalogItem = {
  item_id: string;
  item_code: string | null;
  product_name: string;
  team: string;
  unit: string;
  unit_cost: number | string | null;
  currency_code: string | null;
  is_active: boolean;
};
type NestRow = {
  nest_id: number;
  nest_key: string | null;
  nest_name: string;
  country: string;
  is_production_nest: boolean;
};
type CycleRow = {
  cycle_id: string;
  country: string;
  fiscal_year: number;
  quarter: number;
  currency_code: string;
  status: string;
};
type ImportAllocation = {
  key: string;
  name: string;
  quarterlyAmount: number;
  monthlyAmounts: number[];
  spendType: string;
  glCode: string;
};
type ImportRow = {
  sourceRow: number;
  sourceSheet: string;
  department: string;
  spendType: string;
  glCode: string;
  lineType: string;
  description: string;
  unit: string;
  quantity: number | null;
  unitCost: number | null;
  amount: number | null;
  vendorName: string;
  itemCode: string;
  itemId: string | null;
  itemName: string | null;
  team: string | null;
  itemUnit: string | null;
  itemUnitCost: number | null;
  isPurchase: boolean;
  isOrderable: boolean;
  warnings: string[];
};
type NestPreview = {
  nestId: number;
  nestCode: string;
  nestName: string;
  country: string;
  cycleId: string;
  cycleLabel: string;
  currencyCode: string;
  sourceSheet: string;
  rows: ImportRow[];
  items: WorkbookCatalogItem[];
  allocations: ImportAllocation[];
  reconciliation: Array<{
    spendType: string;
    detailTotal: number;
    summaryTotal: number | null;
    variance: number | null;
    status: string;
    sourceSheet: string | null;
  }>;
  warnings: string[];
  missingMappings: number[];
  canImport: boolean;
};

function jsonError(message: string, status = 400, details?: Record<string, unknown>) {
  return NextResponse.json({ error: message, ...details }, { status });
}

function countryCode(country: string | null) {
  const value = (country ?? "").trim().toUpperCase();
  if (value === "GH" || value.includes("GHANA")) return "GH";
  if (value === "RW" || value.includes("RWANDA")) return "RW";
  if (value === "NG" || value.includes("NIGERIA")) return "NG";
  if (value === "CI" || value.includes("COTE") || value.includes("IVORY")) return "CI";
  if (value === "KE" || value.includes("KENYA")) return "KE";
  return value;
}

function currencyFor(country: string | null) {
  const code = countryCode(country);
  if (code === "GH") return "GHS";
  if (code === "RW") return "RWF";
  if (code === "NG") return "NGN";
  if (code === "CI") return "XOF";
  if (code === "KE") return "KES";
  return null;
}

function canManageCountry(user: AppUser, country: string) {
  if (hasRole(user, "it_admin")) return true;
  if (!hasRole(user, "procurement") && !hasRole(user, "business_ops_manager")) return false;
  const expected = countryCode(country);
  return user.countryAccess.some((value) => countryCode(value) === expected);
}

function rounded(value: number) {
  return Math.round((value + Number.EPSILON) * 100) / 100;
}

function sourceTabKey(value: string) {
  return normalizeWorkbookText(value).replace(/[^a-z0-9]+/g, "-");
}

function monthOverrideKey(nestId: number, allocationKey: string) {
  return `${nestId}::${allocationKey}`;
}

function lineMappingKey(nestId: number, sourceRow: number) {
  return `${nestId}:${sourceRow}`;
}

function buildNestPreview(
  sheets: XlsxSheet[],
  sheet: XlsxSheet,
  nest: NestRow,
  cycle: CycleRow,
  sourcePeriod: string,
  currency: string,
  items: WorkbookCatalogItem[],
  lineMappings: Record<string, string>,
  monthOverrides: Record<string, number[]>,
): NestPreview {
  const sourceRows = parseNestDetailRows(sheet);
  const itemByName = new Map<string, WorkbookCatalogItem>();
  for (const item of items) {
    if (item.product_name) itemByName.set(normalizeWorkbookText(item.product_name), item);
    if (item.item_code) itemByName.set(normalizeWorkbookText(item.item_code), item);
  }

  const rows = sourceRows.map((line): ImportRow => {
    const mappedId = lineMappings[lineMappingKey(nest.nest_id, line.sourceRow)];
    const exactMatch = line.itemCode
      ? itemByName.get(normalizeWorkbookText(line.itemCode))
      : itemByName.get(normalizeWorkbookText(line.description));
    const item = items.find((candidate) => candidate.item_id === mappedId) ?? exactMatch ?? null;
    const inferredAmount = line.amount ?? (
      line.quantity !== null && line.unitCost !== null
        ? rounded(line.quantity * line.unitCost)
        : null
    );
    const isOrderable = line.isPurchase && Number(line.quantity ?? 0) > 0;
    return {
      sourceRow: line.sourceRow,
      sourceSheet: sheet.name,
      department: line.department,
      spendType: line.spendType || "Unclassified",
      glCode: line.glCode,
      lineType: line.lineType,
      description: line.description,
      unit: line.unit,
      quantity: line.quantity,
      unitCost: line.unitCost,
      amount: inferredAmount,
      vendorName: line.vendorName,
      itemCode: line.itemCode || item?.item_code || "",
      itemId: item?.item_id ?? null,
      itemName: item?.product_name ?? null,
      team: item?.team ?? null,
      itemUnit: item?.unit ?? null,
      itemUnitCost: item?.unit_cost == null ? null : Number(item.unit_cost),
      isPurchase: line.isPurchase,
      isOrderable,
      warnings: [
        ...(line.isPurchase && !isOrderable ? ["Quantity is zero; this source row will not be sent as a purchase line."] : []),
        ...(isOrderable && !item ? ["Map this purchase line to an active stock item."] : []),
        ...(inferredAmount === null ? ["No planned amount or usable unit cost was found."] : []),
        ...(!line.glCode ? ["GL/category mapping is missing."] : []),
        ...(!line.spendType ? ["Spend type is missing."] : []),
      ],
    };
  });

  const allocationGroups = new Map<string, Omit<ImportAllocation, "monthlyAmounts">>();
  for (const row of rows) {
    const spendType = row.spendType || "Unclassified";
    const glCode = row.glCode || "Unmapped GL";
    const groupKey = `${glCode}|${spendType}`;
    const current = allocationGroups.get(groupKey) ?? {
      key: `workbook:${sourceTabKey(glCode)}:${sourceTabKey(spendType)}`,
      name: `${glCode} · ${spendType}`,
      quarterlyAmount: 0,
      spendType,
      glCode,
    };
    current.quarterlyAmount += Number(row.amount ?? 0);
    allocationGroups.set(groupKey, current);
  }

  const allocations: ImportAllocation[] = [...allocationGroups.values()].map((group) => {
    const split = rounded(group.quarterlyAmount / 3);
    const defaultMonthly = [split, split, rounded(group.quarterlyAmount - split - split)];
    const monthlyAmounts = monthOverrides[monthOverrideKey(nest.nest_id, group.key)] ?? defaultMonthly;
    return { ...group, quarterlyAmount: rounded(group.quarterlyAmount), monthlyAmounts };
  });

  const spendTypes = [...new Set(rows.map((row) => row.spendType))];
  const nestKey = String(nest.nest_key ?? nest.nest_name).replace(/\s+/g, "").toUpperCase();
  const summary = readSummaryTotals(sheets, nestKey, spendTypes);
  const totalsByType = new Map<string, number>();
  for (const row of rows) totalsByType.set(row.spendType, (totalsByType.get(row.spendType) ?? 0) + Number(row.amount ?? 0));
  const reconciliation = spendTypes.map((spendType) => {
    const summaryTotal = summary.totals[spendType] ?? null;
    const detailTotal = rounded(totalsByType.get(spendType) ?? 0);
    return {
      spendType,
      detailTotal,
      summaryTotal,
      variance: summaryTotal === null ? null : rounded(detailTotal - summaryTotal),
      status: summaryTotal === null ? "exception" : Math.abs(detailTotal - summaryTotal) <= 0.01 ? "matched" : "variance",
      sourceSheet: summary.sheetName,
    };
  });
  const missingMappings = rows.filter((row) => row.isOrderable && !row.itemId).map((row) => row.sourceRow);
  const warnings: string[] = [];
  if (!summary.sheetName) warnings.push("No financial summary tab was found; detail totals cannot be reconciled.");
  if (reconciliation.some((row) => row.status !== "matched")) warnings.push("At least one spend type needs reconciliation or an acknowledged exception.");
  if (missingMappings.length) warnings.push(`${missingMappings.length} purchase line(s) need catalog item mappings.`);
  if (allocations.length) warnings.push("The source has quarter totals only. Review and confirm the monthly allocation split.");
  return {
    nestId: nest.nest_id,
    nestCode: String(nest.nest_key ?? nest.nest_id),
    nestName: nest.nest_name,
    country: nest.country,
    cycleId: cycle.cycle_id,
    cycleLabel: `${cycle.fiscal_year} · Q${cycle.quarter}`,
    currencyCode: currency,
    sourceSheet: sheet.name,
    rows,
    items,
    allocations,
    reconciliation,
    warnings,
    missingMappings,
    canImport: sourcePeriod.length > 0 && rows.length > 0 && missingMappings.length === 0,
  };
}

function parseJsonForm<T>(value: FormDataEntryValue | null, fallback: T): T {
  if (typeof value !== "string" || !value) return fallback;
  try {
    return JSON.parse(value) as T;
  } catch {
    return fallback;
  }
}

export async function POST(request: Request) {
  let importBatchId: string | null = null;
  const affectedNests: Array<{ cycleId: string; nestId: number }> = [];
  try {
    const user = await getUserContext();
    if (!user?.isActive || !user.hasApplicationAccess) return jsonError("Sign in with an active application account.", 401);
    const form = await request.formData();
    const mode = String(form.get("mode") ?? "preview");
    const upload = form.get("workbook");
    if (mode !== "preview" && mode !== "import") return jsonError("Choose preview or import mode.");
    if (!(upload instanceof File)) return jsonError("Choose the consolidated Excel .xlsx workbook.");
    if (!upload.name.toLowerCase().endsWith(".xlsx")) return jsonError("Upload an Excel .xlsx workbook. Download the consolidated Google Sheet as Microsoft Excel first.");
    if (upload.size === 0 || upload.size > 4 * 1024 * 1024) return jsonError("The workbook must be between 1 byte and 4 MB.");

    const admin = createAdminClient();
    const bytes = new Uint8Array(await upload.arrayBuffer());
    const sheets = parseXlsxWorkbook(bytes);
    const { data: nestsData, error: nestsError } = await admin
      .from("company_nests")
      .select("nest_id, nest_key, nest_name, country, is_production_nest")
      .eq("is_production_nest", true);
    if (nestsError) throw new Error(nestsError.message);
    const africaCountries = new Set(["GH", "RW", "NG", "CI", "KE"]);
    const africanNests = ((nestsData ?? []) as NestRow[]).filter((nest) => africaCountries.has(countryCode(nest.country)));
    const matched = africanNests.flatMap((nest) => {
      const sheet = findNestSheet(sheets, String(nest.nest_key ?? nest.nest_name)) ?? findNestSheet(sheets, nest.nest_name);
      return sheet ? [{ nest, sheet }] : [];
    });
    if (!matched.length) return jsonError("No production nest tabs were recognized in this consolidated workbook.", 422);
    const matchedSheetKeys = new Set(matched.map(({ sheet }) => normalizeWorkbookText(sheet.name).replace(/[^a-z0-9]/g, "")));
    const unmappedNestTabs = sheets
      .map((sheet) => sheet.name)
      .filter((name) => /^[A-Z]{2}[-_\s]?\d{1,2}$/i.test(name.trim()) && !matchedSheetKeys.has(normalizeWorkbookText(name).replace(/[^a-z0-9]/g, "")));
    if (unmappedNestTabs.length) {
      return jsonError(`These nest tabs do not match an active production nest: ${unmappedNestTabs.join(", ")}. Resolve the nest mapping before importing.`, 422, { unmappedNestTabs });
    }

    const recognizedSheetNames = matched.map(({ sheet }) => sheet.name);
    const periods = parseWorkbookPeriod(sheets, recognizedSheetNames);
    if (periods.length !== 1) {
      return jsonError(
        periods.length ? `The workbook contains ambiguous quarter periods: ${periods.join(", ")}.` : "The quarter and year could not be identified from the nest tabs.",
        422,
        { periods, recognizedNestTabs: recognizedSheetNames },
      );
    }
    const periodMatch = periods[0].match(/^(20\d{2})-Q([1-4])$/);
    if (!periodMatch) return jsonError("The workbook period could not be normalized.", 422);
    const fiscalYear = Number(periodMatch[1]);
    const quarter = Number(periodMatch[2]);
    const fileHash = workbookSha256(bytes);
    const { data: priorBatch, error: priorBatchError } = await admin
      .from("app_expense_workbook_batches")
      .select("batch_id, source_period, status, nest_count, line_count, planned_total, imported_at")
      .eq("file_sha256", fileHash)
      .maybeSingle();
    if (priorBatchError) throw new Error(priorBatchError.message);
    if (priorBatch) {
      return NextResponse.json({
        alreadyImported: true,
        error: `This consolidated workbook was already imported for ${priorBatch.source_period}. No duplicate rows were added.`,
        imported: priorBatch,
      }, { status: 409 });
    }

    const countries = [...new Set(matched.map(({ nest }) => countryCode(nest.country)))];
    const unauthorizedCountries = countries.filter((country) => !canManageCountry(user, country));
    if (unauthorizedCountries.length) {
      return jsonError(`You need Procurement or Business Ops access in every country in this workbook before importing it. Missing access: ${unauthorizedCountries.join(", ")}.`, 403, { unauthorizedCountries });
    }

    const { data: cycleData, error: cycleError } = await admin
      .from("app_expense_cycles")
      .select("cycle_id, country, fiscal_year, quarter, currency_code, status")
      .eq("fiscal_year", fiscalYear)
      .eq("quarter", quarter)
      .eq("status", "open");
    if (cycleError) throw new Error(cycleError.message);
    const cycles = (cycleData ?? []) as CycleRow[];
    const cycleByCountry = new Map(cycles.map((cycle) => [countryCode(cycle.country), cycle]));
    const missingCycles = countries.filter((country) => !cycleByCountry.has(country));
    if (missingCycles.length) {
      return jsonError(`Create and open ${periods[0]} in every country represented in this workbook before importing. Missing open quarter(s): ${missingCycles.join(", ")}.`, 409, { missingCycles, period: periods[0] });
    }

    const countryCurrency = new Map<string, string>();
    for (const country of countries) {
      const currency = currencyFor(country);
      const cycle = cycleByCountry.get(country);
      if (!currency || !cycle || String(cycle.currency_code).toUpperCase() !== currency) {
        return jsonError(`The open quarter currency for ${country} does not match its country currency.`, 409);
      }
      countryCurrency.set(country, currency);
    }

    const cycleIds = countries.map((country) => cycleByCountry.get(country)!.cycle_id);
    const nestIds = matched.map(({ nest }) => nest.nest_id);
    const { data: previousNestImports, error: previousNestImportsError } = await admin
      .from("app_expense_workbook_imports")
      .select("cycle_id, nest_id, original_file_name")
      .in("cycle_id", cycleIds)
      .in("nest_id", nestIds);
    if (previousNestImportsError) throw new Error(previousNestImportsError.message);
    const previousPairs = new Set((previousNestImports ?? []).map((row) => `${row.cycle_id}:${row.nest_id}`));
    const alreadyUsed = matched.filter(({ nest }) => previousPairs.has(`${cycleByCountry.get(countryCode(nest.country))!.cycle_id}:${nest.nest_id}`));
    if (alreadyUsed.length) {
      return jsonError(`A workbook is already imported for ${alreadyUsed.map(({ nest }) => String(nest.nest_key ?? nest.nest_name)).join(", ")}. No rows were added.`, 409);
    }

    const lineMappings = parseJsonForm<Record<string, string>>(form.get("lineMappings"), {});
    const monthOverrides = parseJsonForm<Record<string, number[]>>(form.get("monthOverrides"), {});
    const { data: itemData, error: itemError } = await admin
      .from("app_items")
      .select("item_id, item_code, product_name, team, unit, unit_cost, currency_code, is_active, country")
      .in("country", [...new Set(matched.map(({ nest }) => nest.country))])
      .eq("is_active", true)
      .order("product_name");
    if (itemError) throw new Error(itemError.message);
    const allItems = (itemData ?? []) as unknown as Array<WorkbookCatalogItem & { country: string }>;
    const nestPreviews: NestPreview[] = matched.map(({ nest, sheet }) => {
      const country = countryCode(nest.country);
      const cycle = cycleByCountry.get(country)!;
      const currency = countryCurrency.get(country)!;
      const items = allItems
        .filter((item) => countryCode(item.country) === country && (!item.currency_code || item.currency_code.toUpperCase() === currency))
        .map((item) => ({
          item_id: item.item_id,
          item_code: item.item_code,
          product_name: item.product_name,
          team: item.team,
          unit: item.unit,
          unit_cost: item.unit_cost,
          currency_code: item.currency_code,
          is_active: item.is_active,
        }));
      return buildNestPreview(sheets, sheet, nest, cycle, periods[0], currency, items, lineMappings, monthOverrides);
    });
    const plannedTotalsByCurrency = Object.fromEntries([...new Set(nestPreviews.map((nest) => nest.currencyCode))].map((currency) => [
      currency,
      rounded(nestPreviews.filter((nest) => nest.currencyCode === currency).reduce((sum, nest) => sum + nest.rows.reduce((total, row) => total + Number(row.amount ?? 0), 0), 0)),
    ]));

    if (mode === "preview") {
      return NextResponse.json({
        source: { fileName: upload.name, fileHash, period: periods[0], summarySheet: sheets.find((sheet) => /financial summary/i.test(sheet.name))?.name ?? null },
        nestCount: nestPreviews.length,
        totalLines: nestPreviews.reduce((sum, nest) => sum + nest.rows.length, 0),
        plannedTotalsByCurrency,
        nests: nestPreviews,
        canImport: nestPreviews.every((nest) => nest.canImport),
      });
    }

    if (nestPreviews.some((nest) => nest.missingMappings.length)) {
      return jsonError("Map every positive-quantity purchase line to an active catalog item before importing.", 422);
    }
    const acknowledge = form.get("acknowledgeReconciliation") === "true";
    const hasExceptions = nestPreviews.some((nest) =>
      nest.reconciliation.some((row) => row.status !== "matched") ||
      nest.rows.some((row) => !row.glCode || !row.spendType || row.amount === null),
    );
    if (hasExceptions && !acknowledge) return jsonError("Review and acknowledge the reconciliation or source-row exceptions before importing.", 422);
    if (form.get("monthlySplitConfirmed") !== "true") return jsonError("Confirm the monthly category splits before importing.", 422);
    const invalidSplit = nestPreviews.flatMap((nest) => nest.allocations.map((allocation) => ({ nest, allocation }))).find(({ allocation }) => {
      const values = allocation.monthlyAmounts;
      return values.length !== 3 || values.some((value) => !Number.isFinite(value) || value < 0) ||
        Math.abs(rounded(values.reduce((sum, value) => sum + value, 0)) - allocation.quarterlyAmount) > 0.01;
    });
    if (invalidSplit) return jsonError(`Monthly amounts for ${invalidSplit.nest.nestCode} · ${invalidSplit.allocation.name} must add up to the quarter total.`, 422);

    importBatchId = randomUUID();
    const totalLines = nestPreviews.reduce((sum, nest) => sum + nest.rows.length, 0);
    const { error: batchInsertError } = await admin.from("app_expense_workbook_batches").insert({
      batch_id: importBatchId,
      source_period: periods[0],
      original_file_name: upload.name,
      file_sha256: fileHash,
      nest_count: nestPreviews.length,
      line_count: totalLines,
      planned_totals_by_currency: plannedTotalsByCurrency,
      reconciliation: {
        nests: nestPreviews.map((nest) => ({ nestId: nest.nestId, country: nest.country, sourceSheet: nest.sourceSheet, reconciliation: nest.reconciliation })),
        plannedTotalsByCurrency,
        acknowledged: acknowledge,
      },
      uploaded_by: user.userId,
    });
    if (batchInsertError) throw new Error(batchInsertError.message);

    const userSupabase = await createClient();
    try {
      for (const nestPreview of nestPreviews) {
        const importId = randomUUID();
        const { error: childImportError } = await admin.from("app_expense_workbook_imports").insert({
          import_id: importId,
          batch_id: importBatchId,
          cycle_id: nestPreview.cycleId,
          nest_id: nestPreview.nestId,
          country: nestPreview.country,
          source_period: periods[0],
          source_sheet: nestPreview.sourceSheet,
          original_file_name: upload.name,
          file_sha256: fileHash,
          currency_code: nestPreview.currencyCode,
          line_count: nestPreview.rows.length,
          planned_total: rounded(nestPreview.rows.reduce((sum, row) => sum + Number(row.amount ?? 0), 0)),
          reconciliation: {
            rows: nestPreview.reconciliation,
            warnings: nestPreview.warnings,
            rowExceptions: nestPreview.rows.flatMap((row) => row.warnings.length ? [{ sourceSheet: row.sourceSheet, sourceRow: row.sourceRow, description: row.description, reasons: row.warnings }] : []),
            acknowledged: acknowledge,
          },
          uploaded_by: user.userId,
        });
        if (childImportError) throw new Error(childImportError.message);
        affectedNests.push({ cycleId: nestPreview.cycleId, nestId: nestPreview.nestId });

        const bucketPayload = nestPreview.allocations.map((allocation) => ({
          cycle_id: nestPreview.cycleId,
          nest_id: nestPreview.nestId,
          allocation_key: allocation.key,
          allocation_name: allocation.name,
          allocation_type: "custom",
          source_import_id: importId,
          created_by: user.userId,
          updated_by: user.userId,
          updated_at: new Date().toISOString(),
        }));
        const { data: buckets, error: bucketError } = await admin.from("app_expense_allocation_buckets")
          .upsert(bucketPayload, { onConflict: "cycle_id,nest_id,allocation_key" })
          .select("allocation_id, allocation_key");
        if (bucketError) throw new Error(bucketError.message);
        const bucketByKey = new Map((buckets ?? []).map((bucket) => [bucket.allocation_key, bucket.allocation_id]));
        const firstMonth = (Number(nestPreview.cycleLabel.match(/Q([1-4])/i)?.[1] ?? 1) - 1) * 3;
        const year = Number(nestPreview.cycleLabel.match(/(20\d{2})/)?.[1]);
        const monthStarts = [0, 1, 2].map((offset) => new Date(Date.UTC(year, firstMonth + offset, 1)).toISOString().slice(0, 10));
        const monthRows = nestPreview.allocations.flatMap((allocation) => {
          const allocationId = bucketByKey.get(allocation.key);
          return allocationId ? monthStarts.map((monthStart, index) => ({ allocation_id: allocationId, month_start: monthStart, allocated_amount: allocation.monthlyAmounts[index], updated_at: new Date().toISOString() })) : [];
        });
        const { error: monthsError } = await admin.from("app_expense_allocation_months").upsert(monthRows, { onConflict: "allocation_id,month_start" });
        if (monthsError) throw new Error(monthsError.message);

        const itemById = new Map(nestPreview.items.map((item) => [item.item_id, item]));
        const planRows = nestPreview.rows.map((row) => {
          const item = itemById.get(String(row.itemId));
          return {
            cycle_id: nestPreview.cycleId,
            nest_id: nestPreview.nestId,
            scope_type: "nest",
            scope_label: nestPreview.nestName,
            department: row.department || null,
            team: item?.team ?? null,
            gl_code: row.glCode || null,
            category: row.spendType || null,
            expense_type: row.spendType || null,
            line_type: row.lineType || null,
            item_code: row.itemCode || item?.item_code || null,
            inventory_item_id: row.itemId,
            description: row.description,
            unit_measure: row.unit || item?.unit || null,
            planned_quantity: row.quantity,
            planned_unit_cost: row.unitCost ?? item?.unit_cost ?? null,
            planned_amount: row.amount,
            vendor_name_snapshot: row.vendorName || null,
            source_sheet: row.sourceSheet,
            source_row: row.sourceRow,
            source_line_key: `workbook:${nestPreview.nestId}:${sourceTabKey(row.sourceSheet)}:${row.sourceRow}`,
            source_import_id: importId,
            created_by: user.userId,
            updated_by: user.userId,
          };
        });
        for (let offset = 0; offset < planRows.length; offset += 250) {
          const { error: plansError } = await admin.from("app_expense_plan_lines").insert(planRows.slice(offset, offset + 250));
          if (plansError) throw new Error(plansError.message);
        }
      }

      for (const target of affectedNests) {
        const { error: refreshError } = await userSupabase.rpc("app_refresh_nest_quarter_allocation", { p_cycle_id: target.cycleId, p_nest_id: target.nestId });
        if (refreshError) throw new Error(refreshError.message);
      }
      return NextResponse.json({ imported: true, batchId: importBatchId, nestCount: nestPreviews.length, lineCount: totalLines, plannedTotalsByCurrency, sourcePeriod: periods[0] }, { status: 201 });
    } catch (error) {
      await admin.from("app_expense_workbook_batches").delete().eq("batch_id", importBatchId);
      for (const target of affectedNests) {
        await userSupabase.rpc("app_refresh_nest_quarter_allocation", { p_cycle_id: target.cycleId, p_nest_id: target.nestId });
      }
      throw error;
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : "Unable to validate the consolidated workbook.";
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
