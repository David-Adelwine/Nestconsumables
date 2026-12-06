import type { SupabaseClient } from "@supabase/supabase-js";
import { hasRole, type AppUserContext } from "@/lib/auth/get-user-context";

export type RequisitionNest = {
  nest_id: number;
  nest_key: string | null;
  nest_name: string;
  country: string | null;
};

const countryRoles = [
  "it_admin",
  "business_ops_manager",
  "procurement",
  "finance",
] as const;

export async function getAccessibleRequisitionNests(
  supabase: SupabaseClient,
  user: AppUserContext,
): Promise<RequisitionNest[]> {
  const found = new Map<number, RequisitionNest>();
  const baseQuery = () =>
    supabase
      .from("company_nests")
      .select("nest_id, nest_key, nest_name, country")
      .eq("is_production_nest", true);

  if (hasRole(user, "it_admin")) {
    const { data, error } = await baseQuery().order("nest_name");
    if (error) throw new Error(error.message);
    for (const row of data ?? []) found.set(Number(row.nest_id), row);
    return [...found.values()];
  }

  if (countryRoles.some((role) => hasRole(user, role))) {
    const countries = [...new Set(user.countryAccess.map((value) => value.trim()).filter(Boolean))];
    if (countries.length > 0) {
      const { data, error } = await baseQuery().in("country", countries);
      if (error) throw new Error(error.message);
      for (const row of data ?? []) found.set(Number(row.nest_id), row);
    }
  }

  const directNestIds = [...new Set(user.nestAccess
    .map((entry) => Number(entry.nestId))
    .filter((id) => Number.isSafeInteger(id) && id > 0))];
  if (directNestIds.length > 0) {
    const { data, error } = await baseQuery().in("nest_id", directNestIds);
    if (error) throw new Error(error.message);
    for (const row of data ?? []) found.set(Number(row.nest_id), row);
  }

  const regionIds = [...new Set(user.regionAccess.filter(Boolean))];
  if (regionIds.length > 0) {
    const { data: regionRows, error: regionError } = await supabase
      .from("app_nest_regions")
      .select("nest_id")
      .in("region_id", regionIds);
    if (regionError) throw new Error(regionError.message);

    const regionNestIds = [...new Set((regionRows ?? []).map((row) => Number(row.nest_id)))];
    if (regionNestIds.length > 0) {
      const { data, error } = await baseQuery().in("nest_id", regionNestIds);
      if (error) throw new Error(error.message);
      for (const row of data ?? []) found.set(Number(row.nest_id), row);
    }
  }

  return [...found.values()].sort((a, b) => a.nest_name.localeCompare(b.nest_name));
}

export function canManageRecurringTemplates(user: AppUserContext) {
  return (
    hasRole(user, "it_admin") ||
    hasRole(user, "business_ops_manager") ||
    hasRole(user, "procurement")
  );
}

export function canReviewAutomaticRequisitions(user: AppUserContext) {
  return (
    hasRole(user, "it_admin") ||
    hasRole(user, "business_ops_manager") ||
    hasRole(user, "finance")
  );
}

export function canPurchaseAutomaticRequisitions(user: AppUserContext) {
  return hasRole(user, "it_admin") || hasRole(user, "procurement");
}

export function canRequestOneOffItems(user: AppUserContext) {
  return hasRole(user, "it_admin") || hasRole(user, "quartermaster");
}

export function canAccessNestTeam(
  user: AppUserContext,
  nestId: number,
  team: string,
) {
  if (hasRole(user, "it_admin")) return true;

  return user.nestAccess.some(
    (entry) =>
      Number(entry.nestId) === nestId &&
      (entry.team === "*" || entry.team === team),
  );
}
