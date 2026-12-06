import { NextResponse } from "next/server";
import { createAdminClient } from "@/lib/supabase/admin";
import {
  buildRequisitionEmail,
  resolveRequisitionRecipients,
  sendRequisitionEmail,
} from "@/lib/requisitions/notifications";

export const maxDuration = 60;

type ClaimedNotification = {
  notification_id: string;
  requisition_id: string;
  event_type: "generated" | "submitted_for_approval" | "approved" | "rejected";
  recipients: string[];
  attempts: number;
};

function jsonError(message: string, status: number) {
  return NextResponse.json({ error: message }, { status });
}

async function runGeneration() {
  const secret = process.env.CRON_SECRET;
  if (!secret) throw new Error("CRON_SECRET is not configured.");

  const admin = createAdminClient();
  const now = new Date();
  const periodDate = now.toISOString().slice(0, 10);
  const { data: generated, error: generationError } = await admin.rpc(
    "app_generate_automatic_requisitions",
    { p_period_date: periodDate },
  );
  if (generationError) throw new Error(generationError.message);

  const { data: claimed, error: claimError } = await admin.rpc(
    "app_claim_automatic_requisition_notifications",
    { p_limit: 50 },
  );
  if (claimError) throw new Error(claimError.message);

  let sent = 0;
  let deferred = 0;
  for (const notification of (claimed ?? []) as ClaimedNotification[]) {
    try {
      const { data: requisition, error: reqError } = await admin
        .from("app_automatic_requisitions")
        .select("requisition_id, nest_id, frequency, period_key")
        .eq("requisition_id", notification.requisition_id)
        .single();
      if (reqError) throw new Error(reqError.message);

      const { data: nest, error: nestError } = await admin
        .from("company_nests")
        .select("nest_id, nest_name, country")
        .eq("nest_id", requisition.nest_id)
        .single();
      if (nestError) throw new Error(nestError.message);

      const recipients = notification.recipients?.length
        ? notification.recipients
        : await resolveRequisitionRecipients(
            admin,
            Number(nest.nest_id),
            String(nest.country ?? ""),
            notification.event_type,
          );

      if (recipients.length === 0) {
        await admin.from("app_automatic_requisition_notifications")
          .update({
            status: "failed",
            last_error: "No active users with the required nest or country access were found.",
            next_attempt_at: new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString(),
          })
          .eq("notification_id", notification.notification_id);
        deferred += 1;
        continue;
      }

      if (!process.env.NEXT_PUBLIC_APP_URL) throw new Error("NEXT_PUBLIC_APP_URL is missing.");
      const email = buildRequisitionEmail({
        requisitionId: requisition.requisition_id,
        nestId: Number(nest.nest_id),
        country: String(nest.country ?? ""),
        nestName: String(nest.nest_name),
        frequency: requisition.frequency,
        periodKey: requisition.period_key,
        event: notification.event_type,
      }, process.env.NEXT_PUBLIC_APP_URL);
      await sendRequisitionEmail(recipients, email.subject, email.text, email.html);
      await admin.from("app_automatic_requisition_notifications")
        .update({
          recipients,
          status: "sent",
          sent_at: new Date().toISOString(),
          last_error: null,
        })
        .eq("notification_id", notification.notification_id);
      sent += 1;
    } catch (error) {
      const message = error instanceof Error ? error.message : "Email delivery failed.";
      await admin.from("app_automatic_requisition_notifications")
        .update({
          status: "failed",
          last_error: message.slice(0, 1000),
          next_attempt_at: new Date(Date.now() + 60 * 60 * 1000).toISOString(),
        })
        .eq("notification_id", notification.notification_id);
      console.error("Automatic requisition notification failed:", message);
      deferred += 1;
    }
  }

  return { generated: generated?.length ?? 0, notificationsSent: sent, notificationsDeferred: deferred };
}

export async function GET(request: Request) {
  const secret = process.env.CRON_SECRET;
  if (!secret || request.headers.get("authorization") !== `Bearer ${secret}`) {
    return jsonError("Unauthorized.", 401);
  }

  try {
    return NextResponse.json(await runGeneration(), { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    console.error("Automatic requisition cron failed:", error);
    return jsonError(error instanceof Error ? error.message : "Automatic requisition generation failed.", 500);
  }
}
