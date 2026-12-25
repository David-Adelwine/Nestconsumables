import { createAdminClient } from "@/lib/supabase/admin";

export const EXPENSE_EVIDENCE_BUCKET = "expense-evidence";

export async function signExpenseEvidence(paths: string[]) {
  const urls = new Map<string, string>();
  if (!paths.length) return urls;

  const { data, error } = await createAdminClient().storage
    .from(EXPENSE_EVIDENCE_BUCKET)
    .createSignedUrls([...new Set(paths)], 60 * 60);
  if (error) throw new Error(error.message);

  for (const file of data ?? []) {
    if (file.path && file.signedUrl) urls.set(file.path, file.signedUrl);
  }
  return urls;
}
