import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";

type NotificationEvent = "generated" | "submitted_for_approval" | "approved" | "rejected";

type RequisitionNotice = {
  nestId: number;
  country: string;
  event: NotificationEvent;
  periodKey: string;
  frequency: "monthly" | "quarterly";
  nestName: string;
  requisitionId: string;
};

function escapeHtml(value: string) {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#039;");
}

export async function resolveRequisitionRecipients(
  supabase: SupabaseClient,
  nestId: number,
  country: string,
  event: NotificationEvent,
): Promise<string[]> {
  const [{ data: roleRows, error: roleError }, { data: nestRows, error: nestError }, { data: countryRows, error: countryError }, { data: regionRows, error: regionError }, { data: nestRegionRows, error: nestRegionError }] = await Promise.all([
    supabase.from("app_user_roles").select("user_id, role"),
    supabase.from("app_user_nest_access").select("user_id, nest_id"),
    supabase.from("app_user_country_access").select("user_id, country"),
    supabase.from("app_user_region_access").select("user_id, region_id"),
    supabase.from("app_nest_regions").select("region_id").eq("nest_id", nestId),
  ]);

  const queryError = roleError ?? nestError ?? countryError ?? regionError ?? nestRegionError;
  if (queryError) throw new Error(queryError.message);

  const roleByUser = new Map<string, Set<string>>();
  for (const row of roleRows ?? []) {
    const id = String(row.user_id);
    const roles = roleByUser.get(id) ?? new Set<string>();
    roles.add(String(row.role));
    roleByUser.set(id, roles);
  }

  const directUsers = new Set((nestRows ?? [])
    .filter((row) => Number(row.nest_id) === nestId)
    .map((row) => String(row.user_id)));
  const countryUsers = new Set((countryRows ?? [])
    .filter((row) => String(row.country).trim().toUpperCase() === country.trim().toUpperCase())
    .map((row) => String(row.user_id)));
  const nestRegionIds = new Set((nestRegionRows ?? []).map((row) => String(row.region_id)));
  const regionalUsers = new Set((regionRows ?? [])
    .filter((row) => nestRegionIds.has(String(row.region_id)))
    .map((row) => String(row.user_id)));

  const recipients = new Set<string>();
  for (const [userId, roles] of roleByUser) {
    const direct = directUsers.has(userId);
    const countryScoped = countryUsers.has(userId);
    const regionScoped = regionalUsers.has(userId);
    const globalAdmin = roles.has("it_admin");
    let include = false;

    if (event === "generated") {
      include =
        globalAdmin ||
        (direct && (roles.has("quartermaster") || roles.has("nest_lead"))) ||
        ((countryScoped || regionScoped || direct) &&
          (roles.has("procurement") || roles.has("business_ops_manager")));
    } else if (event === "submitted_for_approval") {
      include =
        globalAdmin ||
        ((countryScoped || regionScoped || direct) &&
          (roles.has("finance") || roles.has("business_ops_manager") || roles.has("it_admin"))) ||
        ((countryScoped || direct) && roles.has("procurement"));
    } else {
      include =
        globalAdmin ||
        (direct && (roles.has("quartermaster") || roles.has("nest_lead"))) ||
        ((countryScoped || regionScoped || direct) &&
          (roles.has("procurement") || roles.has("business_ops_manager") || roles.has("finance")));
    }

    if (include) recipients.add(userId);
  }

  if (recipients.size === 0) return [];
  const { data: profiles, error: profilesError } = await supabase
    .from("app_user_profiles")
    .select("email")
    .in("user_id", [...recipients])
    .eq("is_active", true)
    .not("email", "is", null);

  if (profilesError) throw new Error(profilesError.message);
  return [...new Set((profiles ?? [])
    .map((row) => String(row.email ?? "").trim().toLowerCase())
    .filter(Boolean))];
}

export async function sendRequisitionEmail(
  to: string[],
  subject: string,
  textBody: string,
  htmlBody: string,
) {
  const apiKey = process.env.RESEND_API_KEY;
  const from = process.env.RESEND_FROM_EMAIL;

  if (!apiKey || !from) {
    throw new Error("RESEND_API_KEY and RESEND_FROM_EMAIL must be configured.");
  }

  const response = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${apiKey}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ from, to, subject, text: textBody, html: htmlBody }),
  });

  if (!response.ok) {
    const details = await response.text();
    throw new Error(`Resend returned ${response.status}: ${details}`);
  }
}

export async function createRequisitionNotification(
  supabase: SupabaseClient,
  notice: RequisitionNotice,
) {
  const recipients = await resolveRequisitionRecipients(
    supabase,
    notice.nestId,
    notice.country,
    notice.event,
  );
  if (recipients.length === 0) return;

  const { error } = await supabase
    .from("app_automatic_requisition_notifications")
    .insert({
      requisition_id: notice.requisitionId,
      event_type: notice.event,
      recipients,
    });

  if (error && error.code !== "23505") throw new Error(error.message);
}

export function buildRequisitionEmail(
  notice: RequisitionNotice,
  appUrl: string,
) {
  const path = notice.event === "generated"
    ? "/quartermaster/requisitions"
    : "/procurement/automatic-requisitions";
  const link = `${appUrl.replace(/\/+$/, "")}${path}`;
  const cadence = notice.frequency === "monthly" ? "monthly" : "quarterly";
  const eventCopy: Record<NotificationEvent, { subject: string; message: string }> = {
    generated: {
      subject: `${notice.nestName}: ${notice.periodKey} requisition is open`,
      message: `The ${cadence} requisition for ${notice.nestName} is open. Review the recurring items and add any one-off items that need approval.`,
    },
    submitted_for_approval: {
      subject: `${notice.nestName}: requisition submitted for approval`,
      message: `The ${notice.periodKey} requisition for ${notice.nestName} is ready for approval.`,
    },
    approved: {
      subject: `${notice.nestName}: requisition approved`,
      message: `The ${notice.periodKey} requisition for ${notice.nestName} is approved and ready for Procurement to purchase.`,
    },
    rejected: {
      subject: `${notice.nestName}: requisition needs changes`,
      message: `The ${notice.periodKey} requisition for ${notice.nestName} was returned with a review note. Open the requisition to review the note and make changes.`,
    },
  };
  const content = eventCopy[notice.event];
  const safeName = escapeHtml(notice.nestName);
  const safeMessage = escapeHtml(content.message);
  const safeLink = escapeHtml(link);
  const text = `Hello,\n\n${content.message}\n\nOpen the requisition: ${link}\n`;
  const html = `<div style="font-family:Arial,sans-serif;color:#0f172a;line-height:1.6"><p>${safeMessage}</p><p><strong>${safeName}</strong> · ${escapeHtml(notice.periodKey)}</p><p><a href="${safeLink}" style="display:inline-block;background:#6d28d9;color:#fff;padding:12px 18px;border-radius:8px;text-decoration:none;font-weight:700">Open requisition</a></p></div>`;
  return { subject: content.subject, text, html };
}
