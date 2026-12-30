import { getUserContext, hasRole } from "@/lib/auth/get-user-context";
import { isMissingReceiptColumn, signExpenseEvidence } from "@/lib/expenses/evidence";
import { canReviewFuelAtNest, reviewableFuelCycleStatuses } from "@/lib/lead/fuel-review";
import { createAdminClient } from "@/lib/supabase/admin";
import { createClient } from "@/lib/supabase/server";

type PendingFuelExpense = {
  expense_id: string;
  cycle_id: string;
  nest_id: number;
  expense_date: string;
  description: string | null;
  item_name_snapshot: string | null;
  vendor_name_snapshot: string | null;
  amount: number | string;
  fuel_asset_id: string | null;
  created_by: string | null;
  receipt_photo_path: string | null;
  pump_reading_photo_path: string | null;
  receipt_number?: string | null;
  receipt_total?: number | string | null;
};

const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;

export async function GET(request: Request) {
  try {
    const user = await getUserContext();
    if (!user?.isActive) return Response.json({ error: "Please sign in." }, { status: 401 });

    const nestId = new URL(request.url).searchParams.get("nestId");
    if (!canReviewFuelAtNest(user, nestId)) {
      return Response.json({ entries: [], canReview: false });
    }

    const admin = createAdminClient();
    const columns = "expense_id, cycle_id, nest_id, expense_date, description, item_name_snapshot, vendor_name_snapshot, amount, fuel_asset_id, created_by, receipt_photo_path, pump_reading_photo_path";
    const readQueue = (selection: string) => admin
      .from("app_expense_entries")
      .select(selection)
      .eq("nest_id", nestId)
      .eq("fuel_lead_review", true)
      .eq("status", "in_review")
      .order("created_at")
      .order("expense_id")
      .overrideTypes<PendingFuelExpense[], { merge: false }>();

    let result = await readQueue(columns + ", receipt_number, receipt_total");
    if (isMissingReceiptColumn(result.error)) result = await readQueue(columns + ", receipt_number");
    if (isMissingReceiptColumn(result.error)) result = await readQueue(columns);
    const { data: entries, error } = result;
    if (error) {
      if (error.code === "42703" && /fuel_lead_review/i.test(error.message)) {
        return Response.json({ error: "Fuel approvals will be available after the Supabase migration is applied." }, { status: 503 });
      }
      throw error;
    }
    if (!entries.length) return Response.json({ entries: [], canReview: true });

    const cycleIds = [...new Set(entries.map((entry) => entry.cycle_id))];
    const assetIds = [...new Set(entries.map((entry) => entry.fuel_asset_id).filter(Boolean))];
    const [cycles, assets] = await Promise.all([
      admin.from("app_expense_cycles").select("cycle_id, currency_code, fiscal_year, quarter")
        .in("cycle_id", cycleIds).in("status", reviewableFuelCycleStatuses),
      assetIds.length
        ? admin.from("app_expense_fuel_assets").select("asset_id, identifier").in("asset_id", assetIds)
        : { data: [], error: null },
    ]);
    if (cycles.error) throw cycles.error;
    if (assets.error) throw assets.error;

    const cycleById = new Map(cycles.data.map((cycle) => [cycle.cycle_id, cycle]));
    const assetById = new Map(assets.data.map((asset) => [asset.asset_id, asset.identifier]));
    const queue = entries.filter((entry) => cycleById.has(entry.cycle_id)).map((entry) => {
      const cycle = cycleById.get(entry.cycle_id);
      const evidencePrefix = `${entry.cycle_id}/${entry.nest_id}/`;
      return {
        expenseId: entry.expense_id,
        cycleId: entry.cycle_id,
        quarter: `Q${cycle?.quarter} ${cycle?.fiscal_year}`,
        currency: cycle?.currency_code,
        expenseDate: entry.expense_date,
        description: entry.description || entry.item_name_snapshot,
        vendor: entry.vendor_name_snapshot,
        receiptNumber: entry.receipt_number ?? null,
        receiptTotal: entry.receipt_total ?? null,
        amount: entry.amount,
        asset: assetById.get(entry.fuel_asset_id) ?? null,
        ownSubmission: entry.created_by === user.userId,
        receiptPath: entry.receipt_photo_path?.startsWith(evidencePrefix) ? entry.receipt_photo_path : null,
        pumpPath: entry.pump_reading_photo_path?.startsWith(evidencePrefix) ? entry.pump_reading_photo_path : null,
      };
    });
    const urls = await signExpenseEvidence(queue.flatMap((entry) =>
      [entry.receiptPath, entry.pumpPath].filter((path): path is string => typeof path === "string"),
    ));
    return Response.json({
      canReview: true,
      entries: queue.map(({ receiptPath, pumpPath, ...entry }) => ({
        ...entry,
        receiptUrl: urls.get(receiptPath ?? "") ?? null,
        pumpUrl: urls.get(pumpPath ?? "") ?? null,
      })),
    }, { headers: { "Cache-Control": "private, no-store" } });
  } catch (error) {
    console.error("Unable to load the fuel approval queue.", error);
    return Response.json({ error: "Unable to load fuel approvals." }, { status: 500 });
  }
}

export async function POST(request: Request) {
  try {
    const user = await getUserContext();
    if (!user?.isActive) return Response.json({ error: "Please sign in." }, { status: 401 });
    if (!hasRole(user, "nest_lead")) {
      return Response.json({ error: "Only the assigned nest lead can review fuel submissions." }, { status: 403 });
    }

    const body = await request.json().catch(() => null);
    const { expenseId, cycleId, decision, note } = body ?? {};
    if (typeof expenseId !== "string" || !uuid.test(expenseId) ||
      typeof cycleId !== "string" || !uuid.test(cycleId) ||
      !["approved", "rejected"].includes(decision) ||
      (note != null && typeof note !== "string")) {
      return Response.json({ error: "Choose a fuel submission and a valid decision." }, { status: 400 });
    }

    const supabase = await createClient();
    const { error } = await supabase.rpc("app_review_fuel_expense", {
      p_cycle_id: cycleId,
      p_expense_id: expenseId,
      p_decision: decision,
      p_note: note?.trim() || null,
    });

    if (error) {
      const status = { "42501": 403, "22023": 400, PT409: 409 }[error.code];
      if (status) return Response.json({ error: error.message }, { status });
      if (error.code === "PGRST202") {
        return Response.json({ error: "Fuel approvals will be available after the Supabase migration is applied." }, { status: 503 });
      }
      throw error;
    }

    return Response.json({ decision });
  } catch (error) {
    console.error("Unable to review the fuel submission.", error);
    return Response.json({ error: "Unable to review this fuel submission." }, { status: 500 });
  }
}
