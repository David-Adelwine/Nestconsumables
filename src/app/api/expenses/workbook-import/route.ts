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

type ImportForm = {
  mode: "preview" | "import";
  cycleId: string;
  nestId: number;
  fileName: string;
  fileHash: string;
  sourcePeriod: string;
  sheet: XlsxSheet;
  lines: ReturnType<typeof parseNestDetailRows>;
  items: WorkbookCatalogItem[];
  lineMappings: Record<string, string>;
  monthOverrides: Record<string, number[]>;
  allocations: Array<{
    key: string;
    name: string;
    quarterlyAmount: number;
    monthlyAmounts: number[];
    spendType: string;
    glCode: string;
  }>;
  reconciliation: Array<Record<string, unknown>>;
};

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

function jsonError(message: string, status = 400) {
  return NextResponse.json({ error: message }, { status });
}

function currencyFor(country: string | null) {
  const value = (country ?? "").trim().toUpperCase();
  if (value === "GH" || value.includes("GHANA")) return "GHS";
  if (value === "RW" || value.includes("RWANDA")) return "RWF";
  if (value === "NG" || value.includes("NIGERIA")) return "NGN";
  if (value === "CI" || value.includes("COTE") || value.includes("IVORY")) return "XOF";
  if (value === "KE" || value.includes("KENYA")) return "KES";
  if (value === "JP" || value.includes("JAPAN")) return "JPY";
  return null;
}

function canManageNest(
  user: NonNullable<Awaited<ReturnType<typeof getUserContext>>>,
  country: string,
) {
  if (hasRole(user, "it_admin")) return true;
  const hasRoleForImport = hasRole(user, "procurement") || hasRole(user, "business_ops_manager");
  if (!hasRoleForImport) return false;
  return user.countryAccess.some((value) => value.toLowerCase() === country.toLowerCase());
}

function rounded(value: number) {
  return Math.round((value + Number.EPSILON) * 100) / 100;
}

function buildImportData(
  sheets: XlsxSheet[],
  sheet: XlsxSheet,
  nestCode: string,
  currencyCode: string,
  lineMappings: Record<string, string>,
  monthOverrides: Record<string, number[]>,
  items: WorkbookCatalogItem[],
): Omit<ImportForm, "mode" | "cycleId" | "nestId" | "fileName" | "fileHash" | "sourcePeriod" | "sheet" | "lines"> & {
  rows: Array<Record<string, unknown>>;
  missingMappings: number[];
  warnings: string[];
  canImport: boolean;
} {
  const sourceRows = parseNestDetailRows(sheet);
  const periods = parseWorkbookPeriod(sheets);
  const warnings: string[] = [];
  if (periods.length === 0) warnings.push("Quarter and year were not found in the nest tab.");
  if (periods.length > 1) warnings.push(`The nest tab contains multiple periods: ${periods.join(", ")}.`);
  const itemByName = new Map<string, WorkbookCatalogItem>();
  for (const item of items) {
    if (item.product_name) itemByName.set(normalizeWorkbookText(item.product_name), item);
    if (item.item_code) itemByName.set(normalizeWorkbookText(item.item_code), item);
  }

  const rows = sourceRows.map((line) => {
    const mappedId = lineMappings[String(line.sourceRow)];
    const exactMatch = line.itemCode
      ? itemByName.get(normalizeWorkbookText(line.itemCode))
      : itemByName.get(normalizeWorkbookText(line.description));
    const item = items.find((candidate) => String(candidate.item_id) === String(mappedId)) ?? exactMatch ?? null;
    const inferredAmount = line.amount ?? (
      line.quantity !== null && line.unitCost !== null
        ? rounded(line.quantity * line.unitCost)
        : null
    );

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
      currencyCode,
      isPurchase: line.isPurchase,
      isOrderable: line.isPurchase && Number(line.quantity ?? 0) > 0,
      warnings: [
        ...(line.isPurchase && Number(line.quantity ?? 0) <= 0 ? ["Quantity is zero; this source row will not be sent as a purchase line."] : []),
        ...(line.isPurchase && Number(line.quantity ?? 0) > 0 && !item ? ["Map this purchase line to an active stock item."] : []),
        ...(inferredAmount === null ? ["No planned amount or usable unit cost was found."] : []),
        ...(!line.glCode ? ["GL/category mapping is missing."] : []),
        ...(!line.spendType ? ["Spend type is missing."] : []),
      ],
    };
  });

  const allocationGroups = new Map<string, {
    key: string;
    name: string;
    quarterlyAmount: number;
    spendType: string;
    glCode: string;
  }>();
  for (const row of rows) {
    const spendType = String(row.spendType || "Unclassified");
    const glCode = String(row.glCode || "Unmapped GL");
    const key = `${glCode}|${spendType}`;
    const group = allocationGroups.get(key) ?? {
      key: `workbook:${normalizeWorkbookText(glCode).replace(/[^a-z0-9]+/g, "-")}:${normalizeWorkbookText(spendType).replace(/[^a-z0-9]+/g, "-")}`,
      name: `${glCode} · ${spendType}`,
      quarterlyAmount: 0,
      spendType,
      glCode,
    };
    group.quarterlyAmount += Number(row.amount ?? 0);
    allocationGroups.set(key, group);
  }

  const allocations = [...allocationGroups.values()].map((group) => {
    const split = rounded(group.quarterlyAmount / 3);
    const defaultMonthly = [split, split, rounded(group.quarterlyAmount - split - split)];
    const monthlyAmounts = monthOverrides[group.key] ?? defaultMonthly;
    return { ...group, quarterlyAmount: rounded(group.quarterlyAmount), monthlyAmounts };
  });
  if (allocations.length && !Object.keys(monthOverrides).length) {
    warnings.push("The workbook has quarter totals, not separate month amounts. The preview divides each category equally across the three months; review or edit those monthly values before import.");
  }

  const spendTypes = [...new Set(rows.map((row) => String(row.spendType)))];
  const summary = readSummaryTotals(sheets, nestCode, spendTypes);
  const detailByType = new Map<string, number>();
  for (const row of rows) {
    const key = String(row.spendType);
    detailByType.set(key, (detailByType.get(key) ?? 0) + Number(row.amount ?? 0));
  }
  const reconciliation = spendTypes.map((spendType) => {
    const sourceTotal = summary.totals[spendType] ?? null;
    const detailTotal = rounded(detailByType.get(spendType) ?? 0);
    return {
      spendType,
      detailTotal,
      summaryTotal: sourceTotal,
      variance: sourceTotal === null ? null : rounded(detailTotal - sourceTotal),
      status: sourceTotal === null
        ? "exception"
        : Math.abs(detailTotal - sourceTotal) <= 0.01
          ? "matched"
          : "variance",
      sourceSheet: summary.sheetName,
    };
  });
  if (!summary.sheetName) warnings.push("No financial summary tab was found; import totals cannot be reconciled to a summary.");
  if (summary.sheetName && reconciliation.some((row) => row.status !== "matched")) {
    warnings.push("At least one spending type did not reconcile to the financial summary. Review and record the exception before importing.");
  }

  const missingMappings = rows
    .filter((row) => row.isOrderable && !row.itemId)
    .map((row) => Number(row.sourceRow));
  return {
    items,
    lineMappings,
    monthOverrides,
    allocations,
    reconciliation,
    rows,
    missingMappings,
    warnings,
    canImport: periods.length === 1 && missingMappings.length === 0 && rows.length > 0,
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
  try {
    const user = await getUserContext();
    if (!user?.isActive || !user.hasApplicationAccess) return jsonError("Please sign in with an active application account.", 401);

    const form = await request.formData();
    const mode = String(form.get("mode") ?? "preview");
    const cycleId = String(form.get("cycleId") ?? "");
    const nestId = Number(form.get("nestId"));
    const upload = form.get("workbook");
    if (!(["preview", "import"] as string[]).includes(mode)) return jsonError("Choose preview or import mode.");
    if (!cycleId || !Number.isSafeInteger(nestId) || nestId <= 0) return jsonError("Choose a quarter and nest.");
    if (!(upload instanceof File)) return jsonError("Choose an Excel .xlsx workbook.");
    if (!upload.name.toLowerCase().endsWith(".xlsx")) return jsonError("Upload an Excel .xlsx workbook. Download Google Sheets as Microsoft Excel first.");
    if (upload.size === 0 || upload.size > 4 * 1024 * 1024) return jsonError("The workbook must be between 1 byte and 4 MB.");

    const admin = createAdminClient();
    const [cycleResult, nestResult] = await Promise.all([
      admin.from("app_expense_cycles").select("cycle_id, country, fiscal_year, quarter, currency_code, status").eq("cycle_id", cycleId).maybeSingle(),
      admin.from("company_nests").select("nest_id, nest_key, nest_name, country, is_production_nest").eq("nest_id", nestId).maybeSingle(),
    ]);
    if (cycleResult.error) throw new Error(cycleResult.error.message);
    if (nestResult.error) throw new Error(nestResult.error.message);
    const cycle = cycleResult.data;
    const nest = nestResult.data;
    if (!cycle || !nest || !nest.is_production_nest || nest.country?.toLowerCase() !== cycle.country.toLowerCase()) {
      return jsonError("The selected nest is not in this quarter’s country.", 400);
    }
    if (!canManageNest(user, String(cycle.country))) return jsonError("Only Procurement or Business Ops with country access can import a workbook for this nest.", 403);
    if (cycle.status !== "open") return jsonError("Open the quarter before importing its workbook.", 409);

    const currencyCode = currencyFor(String(cycle.country));
    if (!currencyCode || String(cycle.currency_code).toUpperCase() !== currencyCode) {
      return jsonError("The quarter currency does not match the selected nest’s country currency.", 409);
    }

    const bytes = new Uint8Array(await upload.arrayBuffer());
    const sheets = parseXlsxWorkbook(bytes);
    const nestCode = String(nest.nest_key ?? nest.nest_name).replace(/\s+/g, "").toUpperCase();
    const sheet = findNestSheet(sheets, nestCode) ?? findNestSheet(sheets, String(nest.nest_name));
    if (!sheet) return jsonError(`No worksheet for ${nestCode} was found in the workbook.`, 422);

    const periods = parseWorkbookPeriod(sheets);
    const expectedPeriod = `${cycle.fiscal_year}-Q${cycle.quarter}`;
    if (periods.length !== 1) {
      return NextResponse.json({
        error: periods.length ? `The workbook period is ambiguous (${periods.join(", ")}).` : "The workbook quarter and year could not be identified from the nest tab.",
        periods,
        canImport: false,
      }, { status: 422 });
    }
    if (periods[0] !== expectedPeriod) {
      return NextResponse.json({ error: `The workbook is for ${periods[0]}, but this workspace is ${expectedPeriod}.`, periods, canImport: false }, { status: 409 });
    }

    const fileHash = workbookSha256(bytes);
    const { data: priorImport, error: priorImportError } = await admin
      .from("app_expense_workbook_imports")
      .select("import_id, file_sha256, status, line_count, planned_total, imported_at, purchase_request_id")
      .eq("cycle_id", cycleId)
      .eq("nest_id", nestId)
      .maybeSingle();
    if (priorImportError) throw new Error(priorImportError.message);
    if (priorImport) {
      const sameFile = priorImport.file_sha256 === fileHash;
      return NextResponse.json({
        alreadyImported: sameFile,
        existingImport: true,
        error: sameFile
          ? "This workbook has already been imported for this nest and quarter. No rows were added."
          : "A workbook is already imported for this nest and quarter. A second file is blocked to prevent duplicate plan lines.",
        imported: priorImport,
      }, { status: 409 });
    }

    const itemResult = await admin.from("app_items").select("item_id, item_code, product_name, team, unit, unit_cost, currency_code, is_active").eq("country", cycle.country).eq("is_active", true).order("product_name");
    if (itemResult.error) throw new Error(itemResult.error.message);
    const items = (itemResult.data ?? []).filter((item) => !item.currency_code || item.currency_code === currencyCode);
    const lineMappings = parseJsonForm<Record<string, string>>(form.get("lineMappings"), {});
    const monthOverrides = parseJsonForm<Record<string, number[]>>(form.get("monthOverrides"), {});
    const preview = buildImportData(sheets, sheet, nestCode, currencyCode, lineMappings, monthOverrides, items);
    if (preview.missingMappings.length) preview.warnings.push(`${preview.missingMappings.length} purchase line(s) need an active catalog item mapping before import.`);

    if (mode === "preview") {
      return NextResponse.json({
        cycle: { cycleId, country: cycle.country, fiscalYear: cycle.fiscal_year, quarter: cycle.quarter },
        nest: { nestId, code: nestCode, name: nest.nest_name },
        source: { fileName: upload.name, fileHash, period: periods[0], sheet: sheet.name, summarySheet: preview.reconciliation[0]?.sourceSheet ?? null },
        currencyCode,
        ...preview,
      });
    }

    if (preview.missingMappings.length) {
      return NextResponse.json({ error: "Map every purchase line to an active stock item before importing.", missingMappings: preview.missingMappings }, { status: 422 });
    }
    const reconciliationAcknowledged = form.get("acknowledgeReconciliation") === "true";
    const hasExceptions = preview.reconciliation.some((row) => row.status !== "matched") ||
      preview.rows.some((row) => !row.glCode || !row.spendType || row.amount === null);
    if (hasExceptions && !reconciliationAcknowledged) {
      return NextResponse.json({ error: "Acknowledge the reconciliation differences or missing summary mappings before importing." }, { status: 422 });
    }

    const invalidMonthlySplit = preview.allocations.find((allocation) => {
      const values = allocation.monthlyAmounts;
      return values.length !== 3 || values.some((value) => !Number.isFinite(value) || value < 0) ||
        Math.abs(rounded(values.reduce((sum, value) => sum + value, 0)) - allocation.quarterlyAmount) > 0.01;
    });
    if (invalidMonthlySplit) {
      return jsonError(`Monthly amounts for ${invalidMonthlySplit.name} must be valid and add up to the quarter total.`, 422);
    }

    const importId = randomUUID();
    const quarterTotal = rounded(preview.rows.reduce((sum, row) => sum + Number(row.amount ?? 0), 0));
    const { error: importError } = await admin.from("app_expense_workbook_imports").insert({
      import_id: importId,
      cycle_id: cycleId,
      nest_id: nestId,
      country: cycle.country,
      source_period: periods[0],
      source_sheet: sheet.name,
      original_file_name: upload.name,
      file_sha256: fileHash,
      currency_code: currencyCode,
      line_count: preview.rows.length,
      planned_total: quarterTotal,
      reconciliation: {
        rows: preview.reconciliation,
        warnings: preview.warnings,
        missingMappings: preview.missingMappings,
        rowExceptions: preview.rows.flatMap((row) => {
          const reasons = Array.isArray(row.warnings) ? row.warnings as string[] : [];
          return reasons.length
            ? [{ sourceSheet: row.sourceSheet, sourceRow: row.sourceRow, description: row.description, reasons }]
            : [];
        }),
        acknowledged: reconciliationAcknowledged,
      },
      uploaded_by: user.userId,
    });
    if (importError) throw new Error(importError.message);

    try {
      const bucketPayload = preview.allocations.map((allocation) => ({
        cycle_id: cycleId,
        nest_id: nestId,
        allocation_key: allocation.key,
        allocation_name: allocation.name,
        allocation_type: "custom",
        source_import_id: importId,
        created_by: user.userId,
        updated_by: user.userId,
        updated_at: new Date().toISOString(),
      }));
      const { data: buckets, error: bucketError } = await admin
        .from("app_expense_allocation_buckets")
        .upsert(bucketPayload, { onConflict: "cycle_id,nest_id,allocation_key" })
        .select("allocation_id, allocation_key");
      if (bucketError) throw new Error(bucketError.message);
      const bucketByKey = new Map((buckets ?? []).map((bucket) => [bucket.allocation_key, bucket.allocation_id]));

      const quarterStartMonth = (Number(cycle.quarter) - 1) * 3;
      const monthStarts = [0, 1, 2].map((offset) => {
        const date = new Date(Date.UTC(Number(cycle.fiscal_year), quarterStartMonth + offset, 1));
        return date.toISOString().slice(0, 10);
      });
      const monthRows = preview.allocations.flatMap((allocation) => {
        const allocationId = bucketByKey.get(allocation.key);
        return allocationId
          ? monthStarts.map((monthStart, index) => ({
              allocation_id: allocationId,
              month_start: monthStart,
              allocated_amount: allocation.monthlyAmounts[index],
              updated_at: new Date().toISOString(),
            }))
          : [];
      });
      const { error: monthError } = await admin
        .from("app_expense_allocation_months")
        .upsert(monthRows, { onConflict: "allocation_id,month_start" });
      if (monthError) throw new Error(monthError.message);

      const itemById = new Map(items.map((item) => [String(item.item_id), item]));
      const planRows = preview.rows.map((row) => {
        const item = itemById.get(String(row.itemId));
        return {
          cycle_id: cycleId,
          nest_id: nestId,
          scope_type: "nest",
          scope_label: nest.nest_name,
        department: row.department || null,
          team: item?.team ?? null,
          gl_code: row.glCode || null,
          category: row.spendType || null,
          expense_type: row.spendType || null,
          line_type: row.lineType || null,
          item_code: row.itemCode || item?.item_code || null,
          inventory_item_id: row.itemId || null,
          description: row.description,
          unit_measure: row.unit || item?.unit || null,
          planned_quantity: row.quantity,
          planned_unit_cost: row.unitCost ?? item?.unit_cost ?? null,
          planned_amount: row.amount,
          vendor_name_snapshot: row.vendorName || null,
          source_sheet: row.sourceSheet,
          source_row: row.sourceRow,
          source_line_key: `workbook:${nestId}:${normalizeWorkbookText(row.sourceSheet).replace(/[^a-z0-9]+/g, "-")}:${row.sourceRow}`,
          source_import_id: importId,
          created_by: user.userId,
          updated_by: user.userId,
        };
      });
      for (let offset = 0; offset < planRows.length; offset += 250) {
        const { error: planError } = await admin.from("app_expense_plan_lines").insert(planRows.slice(offset, offset + 250));
        if (planError) throw new Error(planError.message);
      }

      const userSupabase = await createClient();
      const { error: refreshError } = await userSupabase.rpc("app_refresh_nest_quarter_allocation", {
        p_cycle_id: cycleId,
        p_nest_id: nestId,
      });
      if (refreshError) throw new Error(refreshError.message);

      return NextResponse.json({
        imported: true,
        importId,
        lineCount: planRows.length,
        allocationCount: bucketPayload.length,
        plannedTotal: quarterTotal,
        source: { fileName: upload.name, sheet: sheet.name, period: periods[0] },
      }, { status: 201 });
    } catch (error) {
      await admin.from("app_expense_workbook_imports").delete().eq("import_id", importId);
      throw error;
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : "Unable to validate the workbook.";
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
