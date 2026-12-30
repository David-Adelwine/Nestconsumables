import Link from "next/link";
import { redirect } from "next/navigation";
import { getAccountIdentity } from "@/lib/auth/account-identity";
import { getUserContext, type AppRole } from "@/lib/auth/get-user-context";

const roleLabels: Record<AppRole, string> = {
  it_admin: "IT Admin",
  business_ops_manager: "Business Operations Manager",
  procurement: "Procurement",
  nest_lead: "Nest Lead",
  quartermaster: "Quartermaster",
  finance: "Finance",
};

const countryNames = new Intl.DisplayNames(["en"], { type: "region", fallback: "none" });

export default async function ProfilePage() {
  const user = await getUserContext();
  if (!user?.hasApplicationAccess) redirect(user ? "/request-access" : "/login");

  const { name, email, displayName, initials } = getAccountIdentity(user);
  const countries = [...new Set(user.countryAccess.map((country) => country.trim()).filter(Boolean))]
    .map((country) => /^[A-Z]{2}$/i.test(country) ? countryNames.of(country.toUpperCase()) ?? country : country);
  const nests = new Set(user.nestAccess.map((access) => access.nestId)).size;

  return (
    <div className="mx-auto max-w-4xl space-y-5">
      <h1 className="text-3xl font-bold tracking-tight text-slate-950">My profile</h1>
      <section aria-labelledby="account-details-title" className="overflow-hidden rounded-2xl border border-violet-100 bg-white shadow-sm">
        <div className="flex items-center gap-3 border-b border-violet-100 bg-violet-50 px-4 py-5 sm:px-6">
          <span aria-hidden="true" className="grid size-12 shrink-0 place-items-center rounded-xl bg-violet-100 text-base font-extrabold text-violet-950">{initials}</span>
          <div className="min-w-0">
            <h2 id="account-details-title" className="text-lg font-bold break-words text-slate-950">{displayName}</h2>
            <p className="text-sm text-slate-600">Account details</p>
          </div>
        </div>
        <dl className="grid gap-4 p-4 sm:grid-cols-2 sm:p-6">
          <div className="min-w-0">
            <dt className="text-sm font-semibold text-slate-600">Full name</dt>
            <dd className="mt-1 break-words font-medium text-slate-950">{name || "Unavailable"}</dd>
          </div>
          <div className="min-w-0">
            <dt className="text-sm font-semibold text-slate-600">Work email</dt>
            <dd className="mt-1 break-all font-medium text-slate-950">{email || "Unavailable"}</dd>
          </div>
        </dl>
      </section>

      <section aria-labelledby="workspace-access-title" className="rounded-2xl border border-violet-100 bg-white p-4 shadow-sm sm:p-6">
        <h2 id="workspace-access-title" className="text-lg font-bold text-slate-950">Workspace access</h2>
        <dl className="mt-4 space-y-3 text-sm">
          <div>
            <dt className="font-semibold text-slate-600">Roles</dt>
            <dd className="mt-1.5 flex flex-wrap gap-2">
              {user.roles.map((role) => <span key={role} className="rounded-full bg-violet-100 px-2.5 py-1 font-semibold text-violet-950">{roleLabels[role]}</span>)}
            </dd>
          </div>
          {user.roles.includes("it_admin") ? (
            <div><dt className="font-semibold text-slate-600">Scope</dt><dd className="mt-1 text-slate-950">All workspaces</dd></div>
          ) : (
            <>
              {countries.length > 0 && <div><dt className="font-semibold text-slate-600">Assigned countries</dt><dd className="mt-1 text-slate-950">{countries.join(", ")}</dd></div>}
              {nests > 0 && <div><dt className="font-semibold text-slate-600">Assigned nests</dt><dd className="mt-1 text-slate-950">{nests}</dd></div>}
              {user.regionAccess.length > 0 && <div><dt className="font-semibold text-slate-600">Assigned regions</dt><dd className="mt-1 text-slate-950">{new Set(user.regionAccess).size}</dd></div>}
            </>
          )}
        </dl>
      </section>

      <section aria-labelledby="security-title" className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-violet-100 bg-white p-4 shadow-sm sm:p-6">
        <div>
          <h2 id="security-title" className="text-lg font-bold text-slate-950">Account security</h2>
          <p className="mt-1 text-sm text-slate-600">Request a password reset link for your work email.</p>
        </div>
        <Link href="/forgot-password" className="rounded-lg border border-violet-200 px-3 py-2 text-sm font-bold text-violet-900 hover:bg-violet-50 focus-visible:outline-2 focus-visible:outline-violet-700">
          Reset password
        </Link>
      </section>
    </div>
  );
}
