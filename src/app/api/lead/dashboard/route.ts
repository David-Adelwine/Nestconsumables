import { NextResponse } from "next/server";
import { canManageAccessRequest, isOwnAccessRequest, isRequestTeam } from "@/lib/auth/access-request-review";
import { briefApprovalLimit, type LeadBriefApproval } from "@/lib/lead/brief";
import { readPendingFuelWork } from "@/lib/lead/fuel-review";
import { leadTeamLabels, type LeadInventoryItem, type LeadInventoryMovement } from "@/lib/lead/inventory";
import { createClient } from "@/lib/supabase/server";
import {
  getUserContext,
  hasRole,
  type AppTeam,
} from "@/lib/auth/get-user-context";

type Supabase = Awaited<ReturnType<typeof createClient>>;
type AppUser = NonNullable<Awaited<ReturnType<typeof getUserContext>>>;

type NestRow = {
  nest_id: number;
  nest_key: string | null;
  nest_name: string;
  country: string | null;
};

type StockRow = {
  item_id: string;
  quantity: number | string;
  minimum_quantity?: number | string | null;
  storage_location?: string | null;
  unit: string | null;
  updated_at: string | null;
};

const inventoryBatchSize = 125;
const itemIdPattern = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
const allTeams: AppTeam[] = ["flight", "fulfilment", "facilities"];

function addNestRows(
  found: Map<number, NestRow>,
  data: unknown,
  error: { message: string } | null,
) {
  if (error) throw new Error(error.message);

  for (const nest of (data ?? []) as NestRow[]) {
    found.set(Number(nest.nest_id), nest);
  }
}

function formatNestCode(nestKey: string | null, nestId: number) {
  const match = nestKey?.trim().match(/^([a-z]+)[-_\s]?(\d+)$/i);

  return match
    ? `${match[1]}-${match[2]}`.toUpperCase()
    : `NEST-${nestId}`;
}

function formatCountry(country: string | null) {
  const value = (country ?? "").trim().toUpperCase();

  const names: Record<string, string> = {
    GH: "Ghana",
    RW: "Rwanda",
    NG: "Nigeria",
    CI: "Côte d’Ivoire",
    KE: "Kenya",
  };

  return names[value] ?? country ?? "Unknown country";
}

async function getAccessibleNests(
  supabase: Awaited<ReturnType<typeof createClient>>,
  user: AppUser,
) {
  const found = new Map<number, NestRow>();

  const baseQuery = () =>
    supabase
      .from("company_nests")
      .select("nest_id, nest_key, nest_name, country")
      .eq("is_production_nest", true);

  if (hasRole(user, "it_admin")) {
    const result = await baseQuery();
    addNestRows(found, result.data, result.error);
  } else {
    if (hasRole(user, "business_ops_manager") && user.countryAccess.length > 0) {
      const result = await baseQuery().in("country", user.countryAccess);
      addNestRows(found, result.data, result.error);
    }

    const assignedNestIds = [
      ...new Set(user.nestAccess.map((access) => Number(access.nestId))),
    ];

    if (assignedNestIds.length > 0) {
      const result = await baseQuery().in("nest_id", assignedNestIds);
      addNestRows(found, result.data, result.error);
    }

    if (
      hasRole(user, "business_ops_manager") &&
      user.regionAccess.length > 0
    ) {
      const { data, error } = await supabase
        .from("app_nest_regions")
        .select("nest_id")
        .in("region_id", user.regionAccess);

      if (error) throw new Error(error.message);

      const regionNestIds = [
        ...new Set((data ?? []).map((row) => Number(row.nest_id))),
      ];

      if (regionNestIds.length > 0) {
        const result = await baseQuery().in("nest_id", regionNestIds);
        addNestRows(found, result.data, result.error);
      }
    }
  }

  return [...found.values()].sort((a, b) =>
    a.nest_name.localeCompare(b.nest_name),
  );
}

function visibleCatalog(supabase: Supabase, nest: NestRow, teams: AppTeam[]) {
  return supabase
    .from("app_items")
    .select("item_id, item_code, product_name, team, subcategory, unit, default_minimum")
    .eq("country", nest.country)
    .eq("is_active", true)
    .in("team", teams);
}

async function readInventory(supabase: Supabase, nest: NestRow, teams: AppTeam[]) {
  const items: LeadInventoryItem[] = [];
  const stockColumns = ["item_id", "quantity", "unit", "updated_at"];
  let optionalColumns = ["minimum_quantity", "storage_location"];

  for (let offset = 0; ; offset += inventoryBatchSize) {
    const catalog = await visibleCatalog(supabase, nest, teams)
      .order("product_name")
      .order("item_id")
      .range(offset, offset + inventoryBatchSize - 1);
    if (catalog.error) throw new Error(catalog.error.message);
    if (!catalog.data.length) break;

    const ids = catalog.data.map((item) => item.item_id);
    const readBalances = () => supabase
      .from("app_stock_balances")
      .select([...stockColumns, ...optionalColumns].join(", "))
      .eq("nest_id", nest.nest_id)
      .in("item_id", ids)
      .overrideTypes<StockRow[], { merge: false }>();

    let balances = await readBalances();
    while (balances.error && ["42703", "PGRST204"].includes(balances.error.code)) {
      const message = balances.error.message;
      const missingColumn = optionalColumns.find((column) => message.includes(column));
      if (!missingColumn) break;
      optionalColumns = optionalColumns.filter((column) => column !== missingColumn);
      balances = await readBalances();
    }
    if (balances.error) throw new Error(balances.error.message);

    const stockByItem = new Map(balances.data.map((stock) => [stock.item_id, stock]));
    for (const item of catalog.data) {
      const stock = stockByItem.get(item.item_id);
      const catalogUnitMatches = !stock?.unit || stock.unit.trim().toLowerCase() === item.unit?.trim().toLowerCase();
      const minimum = stock?.minimum_quantity ?? (catalogUnitMatches ? item.default_minimum : null);
      items.push({
        id: item.item_id,
        code: item.item_code ?? "",
        name: item.product_name,
        team: item.team,
        category: item.subcategory,
        uom: stock?.unit ?? item.unit,
        stockQuantity: stock ? Number(stock.quantity) : null,
        stockUnit: stock?.unit ?? null,
        stockUpdatedAt: stock?.updated_at ?? null,
        minimumQuantity: minimum == null ? null : Number(minimum),
        storageLocation: stock?.storage_location?.trim() || null,
      });
    }

    if (catalog.data.length < inventoryBatchSize) break;
  }

  return items;
}

async function readItemMovements(supabase: Supabase, nest: NestRow, teams: AppTeam[], itemId: string) {
  if (!itemIdPattern.test(itemId)) {
    return NextResponse.json({ error: "Choose a valid catalog item." }, { status: 400 });
  }

  // Keep the same country, team and catalog scope as the stock list.
  const item = await visibleCatalog(supabase, nest, teams).eq("item_id", itemId).maybeSingle();
  if (item.error) throw new Error(item.error.message);
  if (!item.data) {
    return NextResponse.json({ error: "This item is unavailable at the selected nest." }, { status: 404 });
  }

  const { data, error } = await supabase
    .from("app_stock_movements")
    .select("movement_type, quantity_delta, unit, reference, created_at")
    .eq("nest_id", nest.nest_id)
    .eq("item_id", itemId)
    .order("created_at", { ascending: false })
    .limit(8);
  if (error) {
    if (error.code === "42501") {
      return NextResponse.json({ error: "Movement history is unavailable for your access." }, { status: 403 });
    }
    throw new Error(error.message);
  }

  const movements: LeadInventoryMovement[] = data.map((row) => ({
    type: row.movement_type,
    quantity: Number(row.quantity_delta),
    unit: row.unit,
    reference: row.reference,
    createdAt: row.created_at,
  }));
  return NextResponse.json({ movements }, { headers: { "Cache-Control": "no-store" } });
}

async function readPendingAccessRequests(supabase: Supabase, user: AppUser, nestId: number) {
  // RLS limits this query to requests the signed-in user can review.
  // This dashboard queue shows pending Quartermaster requests for the
  // currently selected nest.
  const { data: requestRows, error: requestError } = await supabase
    .from("app_access_requests")
    .select(
      "request_id, requester_name, requester_email, requested_role, requested_country, requested_nest_id, requested_team, reason, created_at",
    )
    .eq("status", "pending")
    .eq("requested_role", "quartermaster")
    .eq("requested_nest_id", nestId)
    .order("created_at", { ascending: true, nullsFirst: false })
    .order("request_id");

  if (requestError) throw new Error(requestError.message);
  const reviewableRequests = await Promise.all((requestRows ?? []).map(async (row) => {
    if (!row.requester_email || isOwnAccessRequest(user, row.requester_email)) return null;
    return await canManageAccessRequest(user, row) ? row : null;
  }));

  return reviewableRequests.filter((row) => row !== null);
}

export async function GET(request: Request) {
  try {
    const user = await getUserContext();

    if (!user?.isActive) {
      return NextResponse.json({ error: "Please sign in." }, { status: 401 });
    }

    const canViewDashboard =
      hasRole(user, "nest_lead") ||
      hasRole(user, "business_ops_manager") ||
      hasRole(user, "it_admin");

    if (!canViewDashboard) {
      return NextResponse.json(
        { error: "You do not have access to the Nest Lead dashboard." },
        { status: 403 },
      );
    }

    const supabase = await createClient();
    const nests = await getAccessibleNests(supabase, user);
    const params = new URL(request.url).searchParams;
    const requestedNestId = params.get("nestId");

    const selectedNest = requestedNestId
      ? nests.find((nest) => String(nest.nest_id) === requestedNestId)
      : nests[0];

    if (!selectedNest) {
      return NextResponse.json(
        { error: "No accessible production nest was found." },
        { status: 404 },
      );
    }

    const assignments = user.nestAccess.filter(
      (access) => access.nestId === String(selectedNest.nest_id),
    );

    const hasBroadNestAccess =
      hasRole(user, "it_admin") ||
      hasRole(user, "business_ops_manager");

    if (!hasBroadNestAccess && assignments.length === 0) {
      return NextResponse.json(
        { error: "You do not have access to the selected nest." },
        { status: 403 },
      );
    }

    const hasAllTeamAccess =
      hasBroadNestAccess ||
      assignments.some((access) => access.team === "*");

    const allowedTeams: AppTeam[] = hasAllTeamAccess
      ? allTeams
      : [
          ...new Set(
            assignments
              .map((access) => access.team)
              .filter((team): team is AppTeam => team !== "*"),
          ),
        ];

    if (allowedTeams.length === 0) {
      return NextResponse.json(
        { error: "No team access is assigned for this nest." },
        { status: 403 },
      );
    }

    if (!selectedNest.country) {
      return NextResponse.json(
        { error: "The selected nest has no country assigned." },
        { status: 400 },
      );
    }

    const itemId = params.get("itemId");
    if (itemId !== null) {
      return await readItemMovements(supabase, selectedNest, allowedTeams, itemId);
    }

    if (params.get("pendingCounts") === "1") {
      const includeDetails = params.get("brief") === "1";
      const [access, fuel] = await Promise.allSettled([
        readPendingAccessRequests(supabase, user, selectedNest.nest_id),
        readPendingFuelWork(user, String(selectedNest.nest_id), includeDetails),
      ]);

      if (access.status === "rejected") console.error("Pending access count failed:", access.reason);
      if (fuel.status === "rejected") console.error("Pending fuel count failed:", fuel.reason);

      const accessRows = access.status === "fulfilled" ? access.value : null;
      const fuelWork = fuel.status === "fulfilled" ? fuel.value : null;
      const accessEntries: LeadBriefApproval[] = includeDetails
        ? (accessRows ?? []).slice(0, briefApprovalLimit).map((row) => ({
            id: row.request_id,
            type: "access",
            title: isRequestTeam(row.requested_team)
              ? `${leadTeamLabels[row.requested_team]} Quartermaster access`
              : "Quartermaster access",
            detail: row.requester_name?.trim() || "Access request",
            submittedAt: row.created_at,
          }))
        : [];

      return NextResponse.json(
        {
          access: accessRows?.length ?? null,
          fuel: fuelWork?.count ?? null,
          ...(includeDetails ? { approvals: [...accessEntries, ...(fuelWork?.entries ?? [])] } : {}),
        },
        { headers: { "Cache-Control": "private, no-store" } },
      );
    }

    const [items, requestRows] = await Promise.all([
      readInventory(supabase, selectedNest, allowedTeams),
      readPendingAccessRequests(supabase, user, selectedNest.nest_id),
    ]);

    const nestOptions = nests.filter((nest) => {
      if (hasBroadNestAccess) return true;

      return user.nestAccess.some(
        (access) => access.nestId === String(nest.nest_id),
      );
    });

    return NextResponse.json(
      {
        availableNests: nestOptions.map((nest) => ({
          id: String(nest.nest_id),
          code: formatNestCode(nest.nest_key, Number(nest.nest_id)),
          name: nest.nest_name,
        })),
        assignedNest: {
          id: String(selectedNest.nest_id),
          code: formatNestCode(
            selectedNest.nest_key,
            Number(selectedNest.nest_id),
          ),
          name: selectedNest.nest_name,
          country: selectedNest.country,
          countryName: formatCountry(selectedNest.country),
        },
        allowedTeams,
        items,
        pendingAccessRequests: requestRows.map((row) => ({
          id: row.request_id,
          requesterName: row.requester_name ?? "",
          requesterEmail: row.requester_email ?? "",
          role: row.requested_role,
          country: row.requested_country,
          nestId:
            row.requested_nest_id === null
              ? ""
              : String(row.requested_nest_id),
          team: row.requested_team,
          reason: row.reason,
          createdAt: row.created_at,
        })),
      },
      { headers: { "Cache-Control": "no-store" } },
    );
  } catch (error) {
    console.error("Nest Lead dashboard GET failed:", error);

    return NextResponse.json(
      { error: "Unable to load Nest Lead dashboard data." },
      { status: 500 },
    );
  }
}
