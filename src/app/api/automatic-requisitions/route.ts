import { NextResponse } from "next/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { getUserContext, hasRole } from "@/lib/auth/get-user-context";
import {
  canAccessNestTeam,
  canManageRecurringTemplates,
  canPurchaseAutomaticRequisitions,
  canRequestOneOffItems,
  canReviewAutomaticRequisitions,
  getAccessibleRequisitionNests,
} from "@/lib/requisitions/access";
import {
  buildRequisitionEmail,
  resolveRequisitionRecipients,
  sendRequisitionEmail,
} from "@/lib/requisitions/notifications";

type Cadence = "monthly" | "quarterly";
type EventType = "generated" | "submitted_for_approval" | "approved" | "rejected";

function currencyFor(country: string | null) {
  const value = (country ?? "").trim().toUpperCase();
  if (value === "GH" || value.includes("GHANA")) return "GHS";
  if (value === "RW" || value.includes("RWANDA")) return "RWF";
  if (value === "NG" || value.includes("NIGERIA")) return "NGN";
  if (value === "CI" || value.includes("COTE") || value.includes("CÔTE") || value.includes("IVORY")) return "XOF";
  if (value === "KE" || value.includes("KENYA")) return "KES";
  if (value === "JP" || value.includes("JAPAN")) return "JPY";
  return null;
}

function isCadence(value: unknown): value is Cadence {
  return value === "monthly" || value === "quarterly";
}

function isUuid(value: unknown): value is string {
  return typeof value === "string" && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value);
}

function jsonError(message: string, status = 400) {
  return NextResponse.json({ error: message }, { status });
}

async function sendEventNow(
  admin: ReturnType<typeof createAdminClient>,
  requisitionId: string,
  event: EventType,
) {
  const { data: notice, error } = await admin
    .from("app_automatic_requisitions")
    .select("requisition_id, nest_id, frequency, period_key, company_nests(nest_name, country)")
    .eq("requisition_id", requisitionId)
    .single();
  if (error || !notice) throw new Error(error?.message ?? "Requisition not found.");

  const nest = Array.isArray(notice.company_nests) ? notice.company_nests[0] : notice.company_nests;
  const nestName = String(nest?.nest_name ?? `Nest ${notice.nest_id}`);
  const country = String(nest?.country ?? "");
  const recipients = await resolveRequisitionRecipients(
    admin,
    Number(notice.nest_id),
    country,
    event,
  );

  if (recipients.length === 0) return;

  const { data: queued, error: queueError } = await admin
    .from("app_automatic_requisition_notifications")
    .upsert({
      requisition_id: requisitionId,
      event_type: event,
      recipients,
      status: "pending",
      next_attempt_at: new Date().toISOString(),
      last_error: null,
    }, { onConflict: "requisition_id,event_type", ignoreDuplicates: true })
    .select("notification_id")
    .maybeSingle();
  if (queueError) throw new Error(queueError.message);

  const notificationId = queued?.notification_id;
  if (!notificationId) return;

  try {
    const appUrl = process.env.NEXT_PUBLIC_APP_URL;
    if (!appUrl) throw new Error("NEXT_PUBLIC_APP_URL is missing.");
    const email = buildRequisitionEmail({
      nestId: Number(notice.nest_id),
      country,
      event,
      periodKey: String(notice.period_key),
      frequency: notice.frequency as Cadence,
      nestName,
      requisitionId,
    }, appUrl);
    await sendRequisitionEmail(recipients, email.subject, email.text, email.html);
    await admin.from("app_automatic_requisition_notifications")
      .update({ status: "sent", sent_at: new Date().toISOString(), last_error: null })
      .eq("notification_id", notificationId);
  } catch (mailError) {
    await admin.from("app_automatic_requisition_notifications")
      .update({
        status: "failed",
        attempts: 1,
        next_attempt_at: new Date(Date.now() + 60 * 60 * 1000).toISOString(),
        last_error: mailError instanceof Error ? mailError.message.slice(0, 1000) : "Email delivery failed.",
      })
      .eq("notification_id", notificationId);
    console.error("Automatic requisition email failed:", mailError);
  }
}

export async function GET(request: Request) {
  const user = await getUserContext();
  if (!user?.isActive || !user.hasApplicationAccess) return jsonError("Please sign in with an active application account.", 401);

  const canRead =
    canManageRecurringTemplates(user) ||
    canReviewAutomaticRequisitions(user) ||
    hasRole(user, "quartermaster") ||
    hasRole(user, "nest_lead");
  if (!canRead) return jsonError("You do not have access to automatic requisitions.", 403);

  try {
    const admin = createAdminClient();
    const nests = await getAccessibleRequisitionNests(admin, user);
    if (nests.length === 0) return jsonError("No accessible production nests were found.", 404);

    const params = new URL(request.url).searchParams;
    const requestedNestId = params.get("nestId");
    const requestedCountry = params.get("country");
    let filteredNests = nests;
    if (requestedCountry) filteredNests = filteredNests.filter((nest) => nest.country === requestedCountry);
    if (requestedNestId) filteredNests = filteredNests.filter((nest) => String(nest.nest_id) === requestedNestId);
    if (filteredNests.length === 0) return jsonError("You do not have access to the selected nest or country.", 403);

    const nestIds = filteredNests.map((nest) => nest.nest_id);
    const { data: rawItemRows, error: itemError } = await admin
      .from("app_items")
      .select("item_id, item_code, product_name, team, unit, unit_cost, currency_code, country")
      .in("country", [...new Set(filteredNests.map((nest) => nest.country).filter(Boolean) as string[])])
      .eq("is_active", true)
      .order("product_name");
    if (itemError) throw new Error(itemError.message);
    const itemRows = hasRole(user, "quartermaster") &&
      !canManageRecurringTemplates(user) &&
      !canReviewAutomaticRequisitions(user)
      ? (rawItemRows ?? []).filter((item) => filteredNests.some((nest) =>
          canAccessNestTeam(user, nest.nest_id, item.team),
        ))
      : rawItemRows ?? [];

    let templates: Array<Record<string, unknown>> = [];
    if (canManageRecurringTemplates(user)) {
      const { data, error } = await admin
        .from("app_recurring_requisition_templates")
        .select("template_id, nest_id, frequency, is_active, updated_at")
        .in("nest_id", nestIds)
        .order("nest_id");
      if (error) throw new Error(error.message);
      const templateIds = (data ?? []).map((row) => row.template_id);
      const { data: lines, error: lineError } = templateIds.length
        ? await admin.from("app_recurring_requisition_template_lines")
          .select("template_id, item_id, quantity, unit, unit_cost_snapshot")
          .in("template_id", templateIds)
        : { data: [], error: null };
      if (lineError) throw new Error(lineError.message);
      const itemById = new Map((itemRows ?? []).map((item) => [item.item_id, item]));
      templates = (data ?? []).map((template) => ({
        ...template,
        nest: filteredNests.find((nest) => nest.nest_id === Number(template.nest_id)) ?? null,
        lines: (lines ?? []).filter((line) => line.template_id === template.template_id).map((line) => ({
          ...line,
          item: itemById.get(line.item_id) ?? null,
        })),
      }));
    }

    const { data: requisitionRows, error: requisitionError } = await admin
      .from("app_automatic_requisitions")
      .select("requisition_id, nest_id, frequency, period_key, period_start, currency_code, status, requested_by, submitted_at, decided_by, decided_at, decision_note, purchase_request_id, created_at, updated_at")
      .in("nest_id", nestIds)
      .order("period_start", { ascending: false })
      .limit(100);
    if (requisitionError) throw new Error(requisitionError.message);

    const requisitionIds = (requisitionRows ?? []).map((row) => row.requisition_id);
    const { data: lines, error: requisitionLinesError } = requisitionIds.length
      ? await admin.from("app_automatic_requisition_lines")
        .select("requisition_line_id, requisition_id, item_id, quantity, unit, unit_cost_snapshot, source, line_status, requested_by, reviewed_by, reviewed_at, review_note")
        .in("requisition_id", requisitionIds)
      : { data: [], error: null };
    if (requisitionLinesError) throw new Error(requisitionLinesError.message);
    const itemById = new Map((itemRows ?? []).map((item) => [item.item_id, item]));

    const requisitions = (requisitionRows ?? []).map((row) => ({
      ...row,
      nest: filteredNests.find((nest) => nest.nest_id === Number(row.nest_id)) ?? null,
      lines: (lines ?? []).filter((line) => line.requisition_id === row.requisition_id).map((line) => ({
        ...line,
        item: itemById.get(line.item_id) ?? null,
      })),
    }));

    return NextResponse.json({
      countries: [...new Set(nests.map((nest) => nest.country).filter(Boolean))],
      availableNests: nests,
      nests: filteredNests,
      items: itemRows ?? [],
      templates,
      requisitions,
      permissions: {
        canManageTemplates: canManageRecurringTemplates(user),
        canReview: canReviewAutomaticRequisitions(user),
        canPurchase: canPurchaseAutomaticRequisitions(user),
        canRequestOneOff: canRequestOneOffItems(user),
      },
    }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    console.error("Automatic requisitions GET failed:", error);
    return jsonError(error instanceof Error ? error.message : "Unable to load automatic requisitions.", 500);
  }
}

export async function POST(request: Request) {
  const user = await getUserContext();
  if (!user?.isActive || !user.hasApplicationAccess) return jsonError("Please sign in with an active application account.", 401);

  try {
    const body = await request.json() as Record<string, unknown>;
    const admin = createAdminClient();
    const nests = await getAccessibleRequisitionNests(admin, user);
    const nestById = new Map(nests.map((nest) => [String(nest.nest_id), nest]));
    const action = String(body.action ?? "");

    if (action === "save_template") {
      if (!canManageRecurringTemplates(user)) return jsonError("Only Procurement, Business Ops Managers, and IT Admins can manage recurring lists.", 403);
      const nest = nestById.get(String(body.nestId ?? ""));
      const frequency = body.frequency;
      if (!nest || !isCadence(frequency)) return jsonError("Choose an accessible nest and a monthly or quarterly frequency.");
      if (!Array.isArray(body.lines) || body.lines.length === 0) return jsonError("Add at least one item to the recurring list.");

      const itemIds = [...new Set(body.lines.map((line) => String((line as Record<string, unknown>)?.itemId ?? "")))];
      if (itemIds.some((id) => !isUuid(id))) return jsonError("The item list contains an invalid catalogue item.");
      const { data: items, error: itemsError } = await admin
        .from("app_items")
        .select("item_id, team, unit, unit_cost, currency_code, country, is_active")
        .eq("country", nest.country)
        .in("item_id", itemIds);
      if (itemsError) throw new Error(itemsError.message);
      const itemById = new Map((items ?? []).map((item) => [item.item_id, item]));
      const validatedLines: Array<{ item_id: string; quantity: number; unit: string; unit_cost_snapshot: number | null }> = [];
      for (const value of body.lines) {
        const line = value as Record<string, unknown>;
        const itemId = String(line.itemId);
        const item = itemById.get(itemId);
        const quantity = Number(line.quantity);
        if (!item || !item.is_active || !Number.isSafeInteger(quantity) || quantity <= 0) return jsonError("Each recurring item must be active and have a whole-number quantity greater than zero.");
        if (item.currency_code && item.currency_code !== currencyFor(nest.country)) return jsonError("An item currency does not match the nest country.");
        validatedLines.push({ item_id: itemId, quantity, unit: item.unit, unit_cost_snapshot: item.unit_cost === null ? null : Number(item.unit_cost) });
      }

      const { data: template, error: templateError } = await admin
        .from("app_recurring_requisition_templates")
        .upsert({
          nest_id: nest.nest_id,
          frequency,
          is_active: body.isActive !== false,
          created_by: user.userId,
          updated_at: new Date().toISOString(),
        }, { onConflict: "nest_id,frequency" })
        .select("template_id")
        .single();
      if (templateError) throw new Error(templateError.message);

      const { error: deleteError } = await admin
        .from("app_recurring_requisition_template_lines")
        .delete()
        .eq("template_id", template.template_id);
      if (deleteError) throw new Error(deleteError.message);

      const { error: insertError } = await admin
        .from("app_recurring_requisition_template_lines")
        .insert(validatedLines.map((line) => ({ ...line, template_id: template.template_id })));
      if (insertError) throw new Error(insertError.message);
      return NextResponse.json({ success: true, templateId: template.template_id });
    }

    const requisitionId = String(body.requisitionId ?? "");
    if (!isUuid(requisitionId)) return jsonError("Select a valid requisition.");
    const { data: requisition, error: requisitionError } = await admin
      .from("app_automatic_requisitions")
      .select("requisition_id, nest_id, frequency, period_key, status, currency_code, company_nests(nest_name, country)")
      .eq("requisition_id", requisitionId)
      .maybeSingle();
    if (requisitionError) throw new Error(requisitionError.message);
    if (!requisition) return jsonError("Requisition not found.", 404);
    const nest = nestById.get(String(requisition.nest_id));
    if (!nest) return jsonError("You do not have access to this nest.", 403);
    const nestJoin = Array.isArray(requisition.company_nests) ? requisition.company_nests[0] : requisition.company_nests;
    const country = String(nestJoin?.country ?? nest.country ?? "");

    if (action === "request_one_off") {
      if (!canRequestOneOffItems(user)) return jsonError("Only an assigned Quartermaster can request one-off items.", 403);
      if (requisition.status !== "open") return jsonError("One-off items can only be added while the requisition is open for nest review.", 409);
      const itemId = String(body.itemId ?? "");
      const quantity = Number(body.quantity);
      if (!isUuid(itemId) || !Number.isSafeInteger(quantity) || quantity <= 0) return jsonError("Choose an item and enter a whole-number quantity greater than zero.");
      const { data: item, error: itemError } = await admin
        .from("app_items")
        .select("item_id, team, unit, unit_cost, currency_code, country, is_active")
        .eq("item_id", itemId)
        .eq("country", country)
        .eq("is_active", true)
        .maybeSingle();
      if (itemError) throw new Error(itemError.message);
      if (!item) return jsonError("That active item is not in this nest’s country catalogue.", 404);
      if (!canAccessNestTeam(user, Number(requisition.nest_id), item.team)) return jsonError("You do not have access to request items for that team at this nest.", 403);
      const { error: insertError } = await admin
        .from("app_automatic_requisition_lines")
        .insert({
          requisition_id: requisitionId,
          item_id: itemId,
          quantity,
          unit: item.unit,
          unit_cost_snapshot: item.unit_cost === null ? null : Number(item.unit_cost),
          source: "one_off",
          line_status: "pending_approval",
          requested_by: user.userId,
        });
      if (insertError?.code === "23505") return jsonError("This item is already on the requisition. Edit the existing line or choose another item.", 409);
      if (insertError) throw new Error(insertError.message);
      return NextResponse.json({ success: true });
    }

    if (action === "update_one_off" || action === "remove_one_off") {
      if (!canRequestOneOffItems(user)) return jsonError("Only an assigned Quartermaster can change one-off requests.", 403);
      if (requisition.status !== "open") return jsonError("One-off requests can only be changed while the requisition is open.", 409);
      const lineId = String(body.lineId ?? "");
      if (!isUuid(lineId)) return jsonError("Select a valid one-off line.");
      const { data: line, error: lineError } = await admin
        .from("app_automatic_requisition_lines")
        .select("requisition_line_id, item_id, source, line_status, requested_by")
        .eq("requisition_line_id", lineId)
        .eq("requisition_id", requisitionId)
        .maybeSingle();
      if (lineError) throw new Error(lineError.message);
      if (!line || line.source !== "one_off" || line.line_status !== "pending_approval") return jsonError("This one-off line is no longer editable.", 409);
      if (line.requested_by !== user.userId && !hasRole(user, "it_admin")) return jsonError("You can only change the one-off requests you submitted.", 403);
      const { data: item, error: itemError } = await admin
        .from("app_items")
        .select("team")
        .eq("item_id", line.item_id)
        .maybeSingle();
      if (itemError) throw new Error(itemError.message);
      if (!item || !canAccessNestTeam(user, Number(requisition.nest_id), item.team)) return jsonError("You do not have access to change this team’s item request.", 403);

      if (action === "remove_one_off") {
        const { error: deleteError } = await admin
          .from("app_automatic_requisition_lines")
          .delete()
          .eq("requisition_line_id", lineId);
        if (deleteError) throw new Error(deleteError.message);
        return NextResponse.json({ success: true });
      }

      const quantity = Number(body.quantity);
      if (!Number.isSafeInteger(quantity) || quantity <= 0) return jsonError("Enter a whole-number quantity greater than zero.");
      const { error: updateError } = await admin
        .from("app_automatic_requisition_lines")
        .update({ quantity })
        .eq("requisition_line_id", lineId);
      if (updateError) throw new Error(updateError.message);
      return NextResponse.json({ success: true });
    }

    if (action === "submit_for_approval") {
      if (!canRequestOneOffItems(user) && !hasRole(user, "nest_lead")) return jsonError("Only an assigned Quartermaster or Nest Lead can submit this requisition for review.", 403);
      if (requisition.status !== "open") return jsonError("Only an open requisition can be submitted for approval.", 409);
      const { data: pendingLines, error: lineError } = await admin
        .from("app_automatic_requisition_lines")
        .select("requisition_line_id")
        .eq("requisition_id", requisitionId)
        .eq("line_status", "pending_approval");
      if (lineError) throw new Error(lineError.message);
      if (!pendingLines?.length) {
        // Recurring items still require the same approval before Procurement can order them.
        const { count, error: countError } = await admin
          .from("app_automatic_requisition_lines")
          .select("requisition_line_id", { count: "exact", head: true })
          .eq("requisition_id", requisitionId);
        if (countError) throw new Error(countError.message);
        if (!count) return jsonError("This requisition has no items to submit.");
      }
      const { error: updateError } = await admin
        .from("app_automatic_requisitions")
        .update({ status: "pending_approval", requested_by: user.userId, submitted_at: new Date().toISOString(), updated_at: new Date().toISOString(), decision_note: null })
        .eq("requisition_id", requisitionId)
        .eq("status", "open");
      if (updateError) throw new Error(updateError.message);
      await sendEventNow(admin, requisitionId, "submitted_for_approval");
      return NextResponse.json({ success: true, status: "pending_approval" });
    }

    if (action === "decide") {
      if (!canReviewAutomaticRequisitions(user)) return jsonError("Only Finance, Business Ops Managers, and IT Admins can review requisitions.", 403);
      if (requisition.status !== "pending_approval") return jsonError("This requisition is not waiting for approval.", 409);
      const decision = body.decision === "approve" ? "approved" : body.decision === "reject" ? "rejected" : null;
      if (!decision) return jsonError("Choose approve or reject.");
      const note = String(body.note ?? "").trim();
      if (decision === "rejected" && !note) return jsonError("Add a short note explaining what needs to change.");
      const { data: updatedStatus, error: decisionError } = await admin.rpc(
        "app_decide_automatic_requisition",
        { p_requisition_id: requisitionId, p_decision: body.decision, p_user_id: user.userId, p_note: note || null },
      );
      if (decisionError) throw new Error(decisionError.message);
      await sendEventNow(admin, requisitionId, decision === "approved" ? "approved" : "rejected");
      return NextResponse.json({ success: true, status: updatedStatus });
    }

    if (action === "reopen") {
      if (!canManageRecurringTemplates(user) && !canRequestOneOffItems(user)) return jsonError("You do not have permission to reopen this requisition.", 403);
      if (requisition.status !== "rejected") return jsonError("Only a rejected requisition can be reopened.", 409);
      const { error: updateError } = await admin
        .from("app_automatic_requisitions")
        .update({ status: "open", decided_by: null, decided_at: null, submitted_at: null, decision_note: null, updated_at: new Date().toISOString() })
        .eq("requisition_id", requisitionId);
      if (updateError) throw new Error(updateError.message);
      const { error: linesError } = await admin
        .from("app_automatic_requisition_lines")
        .update({ line_status: "pending_approval", reviewed_by: null, reviewed_at: null, review_note: null })
        .eq("requisition_id", requisitionId)
        .eq("source", "one_off")
        .eq("line_status", "rejected");
      if (linesError) throw new Error(linesError.message);
      const { error: recurringLinesError } = await admin
        .from("app_automatic_requisition_lines")
        .update({ line_status: "included", reviewed_by: null, reviewed_at: null, review_note: null })
        .eq("requisition_id", requisitionId)
        .eq("source", "recurring")
        .eq("line_status", "rejected");
      if (recurringLinesError) throw new Error(recurringLinesError.message);
      return NextResponse.json({ success: true, status: "open" });
    }

    if (action === "mark_purchased") {
      if (!canPurchaseAutomaticRequisitions(user)) return jsonError("Only Procurement or IT Admin can submit an approved requisition for purchase.", 403);
      if (requisition.status !== "approved") return jsonError("Only an approved requisition can be sent to the nest.", 409);
      const { data: purchaseRequestId, error: purchaseError } = await admin.rpc(
        "app_convert_automatic_requisition_to_purchase",
        { p_requisition_id: requisitionId, p_user_id: user.userId },
      );
      if (purchaseError) throw new Error(purchaseError.message);
      return NextResponse.json({ success: true, purchaseRequestId });
    }

    return jsonError("Unknown automatic requisition action.");
  } catch (error) {
    console.error("Automatic requisition POST failed:", error);
    return jsonError(error instanceof Error ? error.message : "Unable to update the automatic requisition.", 500);
  }
}
