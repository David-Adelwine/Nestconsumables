import { NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { isWorkbookStockLine } from "@/lib/expenses/workbook-normalizer";
import { canAccessFinanceDashboard, getUserContext, hasRole } from "@/lib/auth/get-user-context";

type AppUser = NonNullable<Awaited<ReturnType<typeof getUserContext>>>;

type NestRow = {
  nest_id: number;
  nest_key: string | null;
  nest_name: string;
  country: string | null;
};

type OrderInputLine = {
  itemId: string;
  quantity: number;
  unitCost: number;
};

type PurchaseItemRow = {
  item_id: string;
  unit: string;
  unit_cost: number | string | null;
  currency_code: string | null;
  is_active: boolean;
};

type StockRow = {
  item_id: string;
  quantity: number | string;
  unit: string | null;
  updated_at: string | null;
};

type CatalogItemRow = {
  item_id: string;
  item_code: string | null;
  product_name: string;
  team: string;
  subcategory: string | null;
  unit: string;
  unit_cost: number | string | null;
  currency_code: string | null;
};

type ImportedPlanLineRow = {
  plan_line_id: string;
  source_import_id: string;
  inventory_item_id: string | null;
  item_code: string | null;
  description: string;
  team: string | null;
  unit_measure: string | null;
  planned_quantity: number | string | null;
  planned_unit_cost: number | string | null;
  planned_amount: number | string | null;
  line_type: string | null;
  source_sheet: string | null;
  source_row: number | null;
  workbook_stock_candidate: boolean | null;
};

type ImportedRequestRow = {
  import_id: string;
  cycle_id: string;
  source_period: string;
  source_sheet: string;
  original_file_name: string;
  currency_code: string;
  status: string;
  planned_total: number | string;
  imported_at: string;
  purchase_request_id: string | null;
  historical_applied_at: string | null;
};

function isImportedStockLine(line: Pick<ImportedPlanLineRow, "workbook_stock_candidate" | "line_type" | "description">) {
  return line.workbook_stock_candidate ?? isWorkbookStockLine(line.line_type ?? "", line.description);
}

function canManageProcurement(user: AppUser): boolean {
  return (
    hasRole(user, "it_admin") ||
    hasRole(user, "business_ops_manager") ||
    hasRole(user, "procurement")
  );
}

function getCurrency(country: string | null): string | null {
  const value = (country ?? "").trim().toUpperCase();

  if (value === "GH" || value.includes("GHANA")) return "GHS";
  if (value === "RW" || value.includes("RWANDA")) return "RWF";
  if (value === "NG" || value.includes("NIGERIA")) return "NGN";

  if (
    value === "CI" ||
    value.includes("COTE") ||
    value.includes("CÔTE") ||
    value.includes("IVORY")
  ) {
    return "XOF";
  }

  if (value === "KE" || value.includes("KENYA")) return "KES";

  return null;
}

function formatNestCode(nestKey: string | null, nestId: number): string {
  const match = nestKey?.trim().match(/^([a-z]+)[-_\s]?(\d+)$/i);

  return match
    ? `${match[1]}-${match[2]}`.toUpperCase()
    : `NEST-${nestId}`;
}

function addNestRows(
  found: Map<number, NestRow>,
  data: unknown,
  error: { message: string } | null,
): void {
  if (error) {
    throw new Error(error.message);
  }

  for (const nest of (data ?? []) as NestRow[]) {
    found.set(Number(nest.nest_id), {
      ...nest,
      nest_id: Number(nest.nest_id),
    });
  }
}

async function getAccessibleNests(
  supabase: Awaited<ReturnType<typeof createClient>>,
  user: AppUser,
): Promise<NestRow[]> {
  const found = new Map<number, NestRow>();

  const productionNests = () =>
    supabase
      .from("company_nests")
      .select("nest_id, nest_key, nest_name, country")
      .eq("is_production_nest", true);

  if (hasRole(user, "it_admin")) {
    const { data, error } = await productionNests();
    addNestRows(found, data, error);

    return [...found.values()].sort((a, b) =>
      a.nest_name.localeCompare(b.nest_name),
    );
  }

  // Country access includes all production nests in each assigned country.
  const countryCodes = [
    ...new Set(
      user.countryAccess
        .map((country) => country.trim().toUpperCase())
        .filter(Boolean),
    ),
  ];

  if (countryCodes.length > 0) {
    const { data, error } = await productionNests().in(
      "country",
      countryCodes,
    );

    addNestRows(found, data, error);
  }

  // Include directly assigned nests.
  const directNestIds = [
    ...new Set(
      user.nestAccess
        .map((access) => Number(access.nestId))
        .filter((nestId) => Number.isSafeInteger(nestId) && nestId > 0),
    ),
  ];

  if (directNestIds.length > 0) {
    const { data, error } = await productionNests().in(
      "nest_id",
      directNestIds,
    );

    addNestRows(found, data, error);
  }

  // Include nests assigned through the user's regions.
  const regionIds = [...new Set(user.regionAccess.filter(Boolean))];

  if (regionIds.length > 0) {
    const { data, error } = await supabase
      .from("app_nest_regions")
      .select("nest_id")
      .in("region_id", regionIds);

    if (error) {
      throw new Error(error.message);
    }

    const regionNestIds = [
      ...new Set(
        (data ?? [])
          .map((row) => Number(row.nest_id))
          .filter((nestId) => Number.isSafeInteger(nestId) && nestId > 0),
      ),
    ];

    if (regionNestIds.length > 0) {
      const { data: regionNests, error: regionNestError } =
        await productionNests().in("nest_id", regionNestIds);

      addNestRows(found, regionNests, regionNestError);
    }
  }

  return [...found.values()].sort((a, b) =>
    a.nest_name.localeCompare(b.nest_name),
  );
}

function errorResponse(error: unknown, fallback: string) {
  console.error(fallback, error);

  return NextResponse.json(
    {
      error: error instanceof Error ? error.message : fallback,
    },
    { status: 500 },
  );
}

export async function GET(request: Request) {
  try {
    const user = await getUserContext();

    if (!user?.isActive || !user.hasApplicationAccess) {
      return NextResponse.json(
        { error: "Please sign in with an active application account." },
        { status: 401 },
      );
    }

    if (!canManageProcurement(user)) {
      return NextResponse.json(
        { error: "You do not have procurement access." },
        { status: 403 },
      );
    }

    const supabase = await createClient();
    const nests = await getAccessibleNests(supabase, user);

    if (nests.length === 0) {
      return NextResponse.json(
        { error: "No accessible production nests were found." },
        { status: 404 },
      );
    }

    const requestedNestId = new URL(request.url).searchParams.get("nestId");
    const nest = requestedNestId
      ? nests.find((item) => String(item.nest_id) === requestedNestId)
      : nests[0];

    if (!nest) {
      return NextResponse.json(
        { error: "You do not have access to the selected nest." },
        { status: 403 },
      );
    }

    const currencyCode = getCurrency(nest.country);

    if (!currencyCode) {
      return NextResponse.json(
        { error: `No currency mapping is configured for ${nest.country}.` },
        { status: 400 },
      );
    }

    const { data: itemData, error: itemError } = await supabase
      .from("app_items")
      .select(
        "item_id, item_code, product_name, team, subcategory, unit, unit_cost, currency_code",
      )
      .eq("country", nest.country)
      .eq("is_active", true)
      .order("product_name", { ascending: true });

    if (itemError) {
      throw new Error(itemError.message);
    }

    const items = (itemData ?? []) as unknown as CatalogItemRow[];
    const itemIds = items.map((item) => item.item_id);

    let stockRows: StockRow[] = [];

    if (itemIds.length > 0) {
      const { data, error } = await supabase
        .from("app_stock_balances")
        .select("item_id, quantity, unit, updated_at")
        .eq("nest_id", nest.nest_id)
        .in("item_id", itemIds);

      if (error) {
        throw new Error(error.message);
      }

      stockRows = (data ?? []) as unknown as StockRow[];
    }

    const stockByItem = new Map(
      stockRows.map((row) => [row.item_id, row]),
    );

    const { data: recentRequests, error: requestsError } = await supabase
      .from("app_purchase_requests")
      .select("request_id, reference, status, created_at")
      .eq("nest_id", nest.nest_id)
      .order("created_at", { ascending: false })
      .limit(5);

    if (requestsError) {
      throw new Error(requestsError.message);
    }

    const admin = createAdminClient();
    const { data: importData, error: importsError } = await admin
      .from("app_expense_workbook_imports")
      .select("import_id, cycle_id, source_period, source_sheet, original_file_name, currency_code, status, planned_total, imported_at, purchase_request_id, historical_applied_at")
      .eq("nest_id", nest.nest_id)
      .order("imported_at", { ascending: false })
      .limit(12);
    const { error: batchTableError } = await admin.from("app_expense_workbook_batches").select("batch_id").limit(1);
    const missingImportSchemaCodes = ["42P01", "42703", "PGRST204", "PGRST205"];
    const workbookImportReady = !missingImportSchemaCodes.includes(importsError?.code ?? "");
    const newWorkbookImportReady = workbookImportReady && !missingImportSchemaCodes.includes(batchTableError?.code ?? "");
    if (importsError && !missingImportSchemaCodes.includes(importsError.code ?? "")) throw new Error(importsError.message);
    if (batchTableError && !missingImportSchemaCodes.includes(batchTableError.code ?? "")) throw new Error(batchTableError.message);
    const imports = (importsError ? [] : importData ?? []) as ImportedRequestRow[];
    const importIds = (imports ?? []).map((row) => row.import_id);
    const importedPlanLines: ImportedPlanLineRow[] = [];
    const postedPlanLineIds = new Set<string>();
    if (importIds.length) {
      const pageSize = 500;
      for (let offset = 0; ; offset += pageSize) {
        const { data: planLines, error: planError } = await admin
          .from("app_expense_plan_lines")
          .select("plan_line_id, source_import_id, inventory_item_id, item_code, description, team, unit_measure, planned_quantity, planned_unit_cost, planned_amount, line_type, source_sheet, source_row, workbook_stock_candidate")
          .in("source_import_id", importIds).order("source_row").order("plan_line_id")
          .range(offset, offset + pageSize - 1);
        if (planError) throw new Error(planError.message);
        importedPlanLines.push(...(planLines ?? []));
        if (!planLines || planLines.length < pageSize) break;
      }
      const historicalLines = importedPlanLines.filter((line) => imports.some((row) => row.import_id === line.source_import_id && row.historical_applied_at));
      for (let offset = 0; offset < historicalLines.length; offset += 100) {
        const { data: receipts, error } = await admin.from("app_workbook_stock_receipts")
          .select("plan_line_id").in("plan_line_id", historicalLines.slice(offset, offset + 100).map((line) => line.plan_line_id));
        if (error) throw new Error(error.message);
        for (const row of receipts ?? []) postedPlanLineIds.add(row.plan_line_id);
      }
    }
    const purchaseLinesByImport = new Map<string, ImportedPlanLineRow[]>();
    const costSummaryByImport = new Map<string, {
      stockPlanned: number; nonStockPlanned: number; nonStockCount: number; missingStockQuantities: number;
    }>();
    for (const line of importedPlanLines) {
      const importId = String(line.source_import_id);
      const summary = costSummaryByImport.get(importId) ?? {
        stockPlanned: 0, nonStockPlanned: 0, nonStockCount: 0, missingStockQuantities: 0,
      };
      if (isImportedStockLine(line)) {
        const current = purchaseLinesByImport.get(importId) ?? [];
        current.push(line);
        purchaseLinesByImport.set(importId, current);
        summary.stockPlanned += Number(line.planned_amount ?? 0);
        if (Number(line.planned_quantity) <= 0) summary.missingStockQuantities++;
      } else {
        summary.nonStockPlanned += Number(line.planned_amount ?? 0);
        summary.nonStockCount++;
      }
      costSummaryByImport.set(importId, summary);
    }

    const purchaseIds = imports.flatMap((row) => row.purchase_request_id ? [row.purchase_request_id] : []);
    const shipments = new Map<string, {
      reference: string; status: string; ordered: number; received: number; committedCost: number; receivedCost: number;
    }>();
    if (purchaseIds.length) {
      const { data: purchaseRows, error } = await admin.from("app_purchase_requests")
        .select("request_id, reference, status").eq("nest_id", nest.nest_id).in("request_id", purchaseIds);
      if (error) throw new Error(error.message);
      for (const purchase of purchaseRows ?? []) {
        shipments.set(purchase.request_id, { reference: purchase.reference, status: purchase.status, ordered: 0, received: 0, committedCost: 0, receivedCost: 0 });
      }
      const shipmentIds = [...shipments.keys()];
      const pageSize = 500;
      for (let offset = 0; shipmentIds.length; offset += pageSize) {
        const { data: lines, error } = await admin.from("app_purchase_request_lines")
          .select("line_id, request_id, ordered_quantity, received_quantity, unit_cost_snapshot")
          .in("request_id", shipmentIds).order("line_id").range(offset, offset + pageSize - 1);
        if (error) throw new Error(error.message);
        for (const line of lines ?? []) {
          const shipment = shipments.get(line.request_id);
          if (!shipment) continue;
          const ordered = Number(line.ordered_quantity ?? 0);
          const received = Number(line.received_quantity ?? 0);
          const unitCost = Number(line.unit_cost_snapshot ?? 0);
          shipment.ordered += ordered;
          shipment.received += received;
          if (!["cancelled", "canceled", "rejected"].includes(shipment.status)) {
            shipment.committedCost += Math.max(0, ordered - received) * unitCost;
          }
          shipment.receivedCost += received * unitCost;
        }
        if (!lines || lines.length < pageSize) break;
      }
    }
    const nestsWithWorkbookOrders = new Set<string>();
    if (workbookImportReady) {
      const { data: workbookNests, error } = await admin.from("app_expense_workbook_imports")
        .select("nest_id").in("nest_id", nests.map((item) => item.nest_id));
      if (error) throw new Error(error.message);
      for (const row of workbookNests ?? []) nestsWithWorkbookOrders.add(String(row.nest_id));
    }
    const quarterIds = [...new Set((imports ?? []).map((row) => row.cycle_id))];
    const quarterInfo = new Map<string, { label: string; status: string }>();
    if (quarterIds.length) {
      const { data: cycles, error: cyclesError } = await admin
        .from("app_expense_cycles")
        .select("cycle_id, fiscal_year, quarter, status")
        .in("cycle_id", quarterIds);
      if (cyclesError) throw new Error(cyclesError.message);
      for (const row of cycles ?? []) quarterInfo.set(String(row.cycle_id), { label: `${row.fiscal_year} Q${row.quarter}`, status: String(row.status) });
    }

    return NextResponse.json(
      {
        nests: nests.map((item) => ({
          id: String(item.nest_id),
          code: formatNestCode(item.nest_key, item.nest_id),
          name: item.nest_name,
          country: item.country,
        })),
        selectedNest: {
          id: String(nest.nest_id),
          code: formatNestCode(nest.nest_key, nest.nest_id),
          name: nest.nest_name,
          country: nest.country,
        },
        currencyCode,
        items: items.map((item) => {
          const stock = stockByItem.get(item.item_id);

          return {
            id: item.item_id,
            code: item.item_code ?? "",
            name: item.product_name,
            team: item.team,
            category: item.subcategory,
            uom: stock?.unit ?? item.unit,
            unitCost:
              item.unit_cost === null ? null : Number(item.unit_cost),
            currencyCode: item.currency_code ?? currencyCode,
            quantity: stock ? Number(stock.quantity) : null,
            updatedAt: stock?.updated_at ?? null,
          };
        }),
        recentRequests: recentRequests ?? [],
        workbookImportReady,
        newWorkbookImportReady,
        canViewFinance: canAccessFinanceDashboard(user),
        nestsWithWorkbookOrders: [...nestsWithWorkbookOrders],
        importedRequisitions: (imports ?? []).map((row) => ({
          ...row,
          costSummary: costSummaryByImport.get(row.import_id) ?? null,
          shipment: row.purchase_request_id ? shipments.get(row.purchase_request_id) ?? null : null,
          quarterLabel: quarterInfo.get(String(row.cycle_id))?.label ?? "Quarter plan",
          quarterStatus: quarterInfo.get(String(row.cycle_id))?.status ?? "unknown",
          lines: (purchaseLinesByImport.get(row.import_id) ?? [])
            .filter((line) => quarterInfo.get(row.cycle_id)?.status !== "open" || Number(line.planned_quantity) > 0)
            .map((line) => ({ ...line, historicalPosted: postedPlanLineIds.has(line.plan_line_id) })),
        })),
      },
      {
        headers: {
          "Cache-Control": "no-store",
        },
      },
    );
  } catch (error) {
    return errorResponse(error, "Unable to load procurement data.");
  }
}

export async function POST(request: Request) {
  try {
    const user = await getUserContext();

    if (!user?.isActive || !user.hasApplicationAccess) {
      return NextResponse.json(
        { error: "Please sign in with an active application account." },
        { status: 401 },
      );
    }

    if (!canManageProcurement(user)) {
      return NextResponse.json(
        { error: "You do not have procurement access." },
        { status: 403 },
      );
    }

    const supabase = await createClient();
    const body = (await request.json()) as Record<string, unknown>;
    const nests = await getAccessibleNests(supabase, user);

    if (body.action === "add_item") {
      const nest = nests.find(
        (item) => String(item.nest_id) === String(body.nestId ?? ""),
      );

      if (!nest) {
        return NextResponse.json(
          { error: "You do not have access to this nest." },
          { status: 403 },
        );
      }

      const name = String(body.name ?? "").trim();
      const unit = String(body.unit ?? "").trim();
      const team = String(body.team ?? "").trim().toLowerCase();
      const currencyCode = getCurrency(nest.country);
      const quantity = Number(body.quantity);

      if (
        !name ||
        name.length > 200 ||
        !unit ||
        unit.length > 40 ||
        !Number.isInteger(quantity) ||
        quantity <= 0 ||
        !["flight", "fulfilment", "facilities"].includes(team)
      ) {
        return NextResponse.json(
          { error: "Enter an item name, unit, and valid team." },
          { status: 400 },
        );
      }

      if (!currencyCode) {
        return NextResponse.json(
          { error: "The nest country has no currency mapping." },
          { status: 400 },
        );
      }

      const itemCode =
        String(body.code ?? "").trim() ||
        `CUS-${crypto.randomUUID().slice(0, 8).toUpperCase()}`;

      const rawCost =
        body.unitCost === "" || body.unitCost == null
          ? null
          : Number(body.unitCost);

      if (
        rawCost === null ||
        !Number.isFinite(rawCost) ||
        rawCost < 0
      ) {
        return NextResponse.json(
          { error: "Unit price must be zero or greater." },
          { status: 400 },
        );
      }

      const { data, error } = await supabase
        .from("app_items")
        .insert({
          country: nest.country,
          item_code: itemCode,
          product_name: name,
          team,
          subcategory: String(body.category ?? "").trim() || "Unassigned",
          unit,
          unit_cost: rawCost,
          currency_code: currencyCode,
          is_custom: true,
          is_active: true,
          created_by: user.userId,
        })
        .select("item_id, item_code")
        .single();

      if (error) {
        throw new Error(error.message);
      }

      return NextResponse.json({ itemId: data.item_id, itemCode: data.item_code });
    }

    if (body.action === "update_price") {
      const nest = nests.find(
        (item) => String(item.nest_id) === String(body.nestId ?? ""),
      );
      const itemId = String(body.itemId ?? "");
      const unitCost = Number(body.unitCost);

      if (
        !nest ||
        !itemId ||
        !Number.isFinite(unitCost) ||
        unitCost < 0
      ) {
        return NextResponse.json(
          { error: "The price update is invalid." },
          { status: 400 },
        );
      }

      const currencyCode = getCurrency(nest.country);

      if (!currencyCode) {
        return NextResponse.json(
          { error: "The nest country has no currency mapping." },
          { status: 400 },
        );
      }

      const { data, error } = await supabase
        .from("app_items")
        .update({
          unit_cost: unitCost,
          currency_code: currencyCode,
          updated_at: new Date().toISOString(),
        })
        .eq("item_id", itemId)
        .eq("country", nest.country)
        .select("item_id")
        .maybeSingle();

      if (error) {
        throw new Error(error.message);
      }

      if (!data) {
        return NextResponse.json(
          { error: "The item was not found in this nest's country." },
          { status: 404 },
        );
      }

      return NextResponse.json({ success: true });
    }

    if (body.action === "submit_order") {
      const nest = nests.find(
        (item) => String(item.nest_id) === String(body.nestId ?? ""),
      );

      if (!nest || !Array.isArray(body.lines) || body.lines.length === 0) {
        return NextResponse.json(
          { error: "Choose a nest and add at least one item." },
          { status: 400 },
        );
      }

      const currencyCode = getCurrency(nest.country);

      if (!currencyCode) {
        return NextResponse.json(
          { error: "The nest country has no currency mapping." },
          { status: 400 },
        );
      }

      const requestLines = body.lines as OrderInputLine[];
      const itemIds = requestLines.map((line) => String(line?.itemId ?? ""));

      if (
        itemIds.length === 0 ||
        itemIds.some((id) => !id) ||
        new Set(itemIds).size !== itemIds.length
      ) {
        return NextResponse.json(
          { error: "Add at least one valid item to the order." },
          { status: 400 },
        );
      }

      const { data: itemData, error: itemsError } = await supabase
        .from("app_items")
        .select("item_id, unit, unit_cost, currency_code, is_active")
        .eq("country", nest.country)
        .in("item_id", itemIds);

      if (itemsError) {
        throw new Error(itemsError.message);
      }

      const itemRows = (itemData ?? []) as unknown as PurchaseItemRow[];
      const itemMap = new Map(
        itemRows.map((item) => [item.item_id, item]),
      );

      const lineRows: Array<{
        item_id: string;
        requested_quantity: number;
        unit: string;
        unit_cost_snapshot: number;
      }> = [];

      for (const line of requestLines) {
        const item = itemMap.get(String(line.itemId));
        const quantity = Number(line.quantity);

        if (
          !item ||
          !item.is_active ||
          !Number.isInteger(quantity) ||
          quantity <= 0 ||
          !Number.isFinite(Number(line.unitCost)) ||
          Number(line.unitCost) < 0
        ) {
          return NextResponse.json(
            {
              error:
                "Every order item must be active and have a valid purchase price and whole-number quantity.",
            },
            { status: 400 },
          );
        }

        if (item.currency_code && item.currency_code !== currencyCode) {
          return NextResponse.json(
            {
              error:
                "An item currency does not match the selected nest currency.",
            },
            { status: 400 },
          );
        }

        lineRows.push({
          item_id: item.item_id,
          requested_quantity: quantity,
          unit: item.unit,
          unit_cost_snapshot: Number(line.unitCost),
        });
      }

      const { data: purchase, error: purchaseError } = await supabase
        .from("app_purchase_requests")
        .insert({
          nest_id: nest.nest_id,
          currency_code: currencyCode,
          status: "ordered",
          created_by: user.userId,
        })
        .select("request_id, reference, status")
        .single();

      if (purchaseError) {
        throw new Error(purchaseError.message);
      }

      const { error: linesError } = await supabase
        .from("app_purchase_request_lines")
        .insert(
          lineRows.map((line) => ({
            ...line,
            request_id: purchase.request_id,
            ordered_quantity: line.requested_quantity,
            received_quantity: 0,
          })),
        );

      if (linesError) {
        await supabase
          .from("app_purchase_requests")
          .delete()
          .eq("request_id", purchase.request_id);

        throw new Error(linesError.message);
      }

      return NextResponse.json({ purchase });
    }

    if (body.action === "apply_historical_workbook") {
      const nest = nests.find((item) => String(item.nest_id) === String(body.nestId ?? ""));
      const importId = String(body.importId ?? "");
      if (!nest || !/^[a-f0-9-]{36}$/i.test(importId) || body.confirmed !== true) {
        return NextResponse.json({ error: "Confirm a historical workbook for an accessible nest." }, { status: 400 });
      }
      const admin = createAdminClient();
      const { data: source, error: sourceError } = await admin.from("app_expense_workbook_imports")
        .select("import_id").eq("import_id", importId).eq("nest_id", nest.nest_id).maybeSingle();
      if (sourceError) throw new Error(sourceError.message);
      if (!source) return NextResponse.json({ error: "Workbook not found for this nest." }, { status: 404 });
      const { data: historical, error } = await admin.rpc("app_apply_historical_workbook", {
        p_import_ids: [importId],
        p_user_id: user.userId,
        p_mappings: body.mappings ?? {},
      });
      if (error) return NextResponse.json({ error: error.message }, { status: 409 });
      return NextResponse.json({ historical });
    }

    if (body.action === "submit_imported_requisition") {
      const nest = nests.find((item) => String(item.nest_id) === String(body.nestId ?? ""));
      const importId = String(body.importId ?? "");
      const submittedLines = Array.isArray(body.lines) ? body.lines as Array<Record<string, unknown>> : [];
      if (!nest || !importId || submittedLines.length === 0) {
        return NextResponse.json({ error: "Choose a valid imported requisition and at least one purchase line." }, { status: 400 });
      }
      const admin = createAdminClient();
      const { data: sourceImport, error: importError } = await admin
        .from("app_expense_workbook_imports")
        .select("import_id, cycle_id, nest_id, country, currency_code, status, purchase_request_id")
        .eq("import_id", importId)
        .eq("nest_id", nest.nest_id)
        .maybeSingle();
      if (importError) throw new Error(importError.message);
      if (!sourceImport) return NextResponse.json({ error: "Imported requisition not found for this nest." }, { status: 404 });
      if (sourceImport.status !== "imported" || sourceImport.purchase_request_id) {
        return NextResponse.json({ error: "This workbook requisition has already been submitted." }, { status: 409 });
      }
      const { data: cycle, error: cycleError } = await admin
        .from("app_expense_cycles")
        .select("status")
        .eq("cycle_id", sourceImport.cycle_id)
        .maybeSingle();
      if (cycleError) throw new Error(cycleError.message);
      if (cycle?.status !== "open") return NextResponse.json({ error: "The source quarter is no longer open for procurement." }, { status: 409 });
      if (sourceImport.country?.toLowerCase() !== String(nest.country).toLowerCase()) {
        return NextResponse.json({ error: "The imported workbook country does not match this nest." }, { status: 409 });
      }

      const lineIds = submittedLines.map((line) => String(line.planLineId ?? ""));
      if (lineIds.some((id) => !id) || new Set(lineIds).size !== lineIds.length) {
        return NextResponse.json({ error: "One or more purchase lines are invalid." }, { status: 400 });
      }
      const { data: sourceLines, error: sourceLinesError } = await admin
        .from("app_expense_plan_lines")
        .select("plan_line_id, inventory_item_id, item_code, description, unit_measure, planned_quantity, planned_unit_cost, line_type, workbook_stock_candidate")
        .eq("source_import_id", importId)
        .in("plan_line_id", lineIds);
      if (sourceLinesError) throw new Error(sourceLinesError.message);
      const sourceLineMap = new Map((sourceLines ?? []).filter((line) => isImportedStockLine(line) && Number(line.planned_quantity ?? 0) > 0).map((line) => [String(line.plan_line_id), line]));
      if (sourceLineMap.size !== lineIds.length) return NextResponse.json({ error: "The submitted lines do not match the imported purchase lines." }, { status: 400 });
      const itemIds = submittedLines.map((line) => String(line.itemId ?? ""));
      if (itemIds.some((id) => !id)) return NextResponse.json({ error: "Each purchase line must have a catalog item." }, { status: 400 });
      const currencyCode = getCurrency(nest.country);
      if (!currencyCode || currencyCode !== sourceImport.currency_code) return NextResponse.json({ error: "The workbook currency does not match the nest." }, { status: 409 });
      const { data: itemRows, error: itemRowsError } = await admin
        .from("app_items")
        .select("item_id, unit, currency_code, is_active")
        .eq("country", nest.country)
        .in("item_id", itemIds);
      if (itemRowsError) throw new Error(itemRowsError.message);
      const itemMap = new Map((itemRows ?? []).map((item) => [String(item.item_id), item]));
      const requestLines: Array<{
        plan_line_id: string;
        item_id: string;
        requested_quantity: number;
        ordered_quantity: number;
        received_quantity: number;
        unit: string;
        unit_cost_snapshot: number;
      }> = [];
      for (const line of submittedLines) {
        const item = itemMap.get(String(line.itemId));
        const quantity = Number(line.quantity);
        const unitCost = Number(line.unitCost);
        if (!item?.is_active || (item.currency_code && item.currency_code !== currencyCode) || !Number.isInteger(quantity) || quantity <= 0 || !Number.isFinite(unitCost) || unitCost < 0) {
          return NextResponse.json({ error: "Every imported purchase line needs an active catalog item, whole-number quantity, and valid unit price." }, { status: 400 });
        }
        requestLines.push({ plan_line_id: String(line.planLineId), item_id: item.item_id, requested_quantity: quantity, ordered_quantity: quantity, received_quantity: 0, unit: item.unit, unit_cost_snapshot: unitCost });
      }
      const { data: requestId, error: dispatchError } = await admin.rpc("app_dispatch_workbook", {
        p_import_id: importId,
        p_nest_id: nest.nest_id,
        p_user_id: user.userId,
        p_lines: requestLines,
      });
      if (dispatchError) return NextResponse.json({ error: dispatchError.message }, { status: 409 });
      const { data: purchase, error: purchaseError } = await admin.from("app_purchase_requests")
        .select("request_id, reference, status").eq("request_id", requestId).single();
      if (purchaseError) throw new Error(purchaseError.message);
      return NextResponse.json({ purchase });
    }

    return NextResponse.json(
      { error: "Unknown procurement action." },
      { status: 400 },
    );
  } catch (error) {
    return errorResponse(error, "Unable to complete the procurement action.");
  }
}
