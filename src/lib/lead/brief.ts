export type LeadBriefApproval = {
  id: string;
  type: "fuel" | "access";
  title: string;
  detail: string;
  submittedAt: string | null;
};

export const briefApprovalLimit = 25;

export function formatApprovalWait(submittedAt: string | null, now: number) {
  const submitted = submittedAt ? Date.parse(submittedAt) : NaN;
  if (!Number.isFinite(submitted)) return "Wait unknown";
  const minutes = Math.max(0, Math.floor((now - submitted) / 60_000));
  if (minutes < 1) return "Just now";
  if (minutes < 60) return `${minutes}m waiting`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h waiting`;
  const days = Math.floor(hours / 24);
  return hours % 24 ? `${days}d ${hours % 24}h waiting` : `${days}d waiting`;
}
