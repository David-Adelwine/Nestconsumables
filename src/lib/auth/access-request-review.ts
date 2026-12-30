import { hasRole, type AppTeam, type getUserContext } from "@/lib/auth/get-user-context";
import { createAdminClient } from "@/lib/supabase/admin";

type AppUser = NonNullable<Awaited<ReturnType<typeof getUserContext>>>;

type AccessRequestScope = {
  requested_role: string;
  requested_country: string | null;
  requested_nest_id: number | null;
  requested_team: string | null;
};

export function isRequestTeam(value: string | null): value is AppTeam {
  return value === "flight" || value === "fulfilment" || value === "facilities";
}

export function isOwnAccessRequest(user: AppUser, requesterEmail: string) {
  return user.email?.toLowerCase() === requesterEmail.trim().toLowerCase();
}

export async function canManageAccessRequest(
  user: AppUser,
  accessRequest: AccessRequestScope,
) {
  if (hasRole(user, "it_admin")) {
    return true;
  }

  const isOpsManager = hasRole(user, "business_ops_manager");
  const isProcurement = hasRole(user, "procurement");

  // A procurement-only reviewer can review Quartermaster requests only.
  // A reviewer who also has the Business Ops Manager role can use that role's
  // country or region scope.
  if (
    isProcurement &&
    !isOpsManager &&
    accessRequest.requested_role !== "quartermaster"
  ) {
    return false;
  }

  const canReviewByCountry = isOpsManager || isProcurement;

  if (canReviewByCountry && accessRequest.requested_country) {
    if (user.countryAccess.includes(accessRequest.requested_country)) {
      return true;
    }

    // Region access applies only when this request is for a nest assigned
    // to one of the reviewer's regions.
    if (
      isOpsManager &&
      accessRequest.requested_nest_id !== null &&
      user.regionAccess.length > 0
    ) {
      const { data, error } = await createAdminClient()
        .from("app_nest_regions")
        .select("nest_id")
        .eq("nest_id", accessRequest.requested_nest_id)
        .in("region_id", user.regionAccess)
        .limit(1);

      if (error) {
        throw new Error(
          `Could not check reviewer region access: ${error.message}`,
        );
      }

      if (data && data.length > 0) {
        return true;
      }
    }
  }

  // Nest Leads may review Quartermaster requests for their assigned nest and
  // team. A "*" assignment covers every team at that nest.
  if (
    hasRole(user, "nest_lead") &&
    accessRequest.requested_role === "quartermaster" &&
    accessRequest.requested_nest_id !== null &&
    isRequestTeam(accessRequest.requested_team)
  ) {
    return user.nestAccess.some(
      (assignment) =>
        assignment.nestId === String(accessRequest.requested_nest_id) &&
        (assignment.team === "*" ||
          assignment.team === accessRequest.requested_team),
    );
  }

  return false;
}
