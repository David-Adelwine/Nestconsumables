"use client";

import { FuelApprovalQueue } from "@/components/expenses/FuelApprovalQueue";
import { useRefreshLeadPendingWork } from "@/components/layout/LeadPendingWork";
import { LeadInventory } from "@/components/lead/LeadInventory";
import Link from "next/link";
import { Suspense, useEffect, useState } from "react";
import { useSearchParams } from "next/navigation";
import { getLeadDashboardView, leadDashboardViews } from "@/lib/lead/dashboard-views";

import type { AppTeam } from "@/lib/auth/get-user-context";
import { leadTeamLabels, type LeadInventoryItem } from "@/lib/lead/inventory";

type NestOption = {
  id: string;
  code: string;
  name: string;
};

type AccessRequest = {
  id: string;
  requesterName: string;
  requesterEmail: string;
  role: string;
  country: string | null;
  nestId: string;
  team: string | null;
  reason: string;
  createdAt: string;
};

type DashboardData = {
  availableNests: NestOption[];
  assignedNest: {
    id: string;
    code: string;
    name: string;
    country: string | null;
    countryName: string;
  };
  allowedTeams: AppTeam[];
  items: LeadInventoryItem[];
  pendingAccessRequests?: AccessRequest[];
};

type ReviewDecision = "approved" | "declined";

type ReviewResponse = {
  success?: boolean;
  error?: string;
  decision?: ReviewDecision;
  notificationSent?: boolean;
  notificationError?: string;
};

function formatUpdatedAt(value: string | null) {
  if (!value) return "—";

  const date = new Date(value);

  if (Number.isNaN(date.getTime())) return "—";

  return new Intl.DateTimeFormat(undefined, {
    dateStyle: "medium",
    timeStyle: "short",
  }).format(date);
}

function teamStyle(team: AppTeam) {
  if (team === "flight") return "bg-blue-50 text-blue-800";
  if (team === "fulfilment") return "bg-violet-100 text-violet-900";
  return "bg-amber-50 text-amber-900";
}

export default function NestLeadDashboardPage() {
  return (
    <Suspense fallback={<p className="p-6 text-sm text-slate-600">Loading Nest Lead workspace…</p>}>
      <NestLeadDashboard />
    </Suspense>
  );
}

function NestLeadDashboard() {
  const view = getLeadDashboardView(useSearchParams()?.get("view"));
  const [dashboard, setDashboard] = useState<DashboardData | null>(null);
  const [selectedNestId, setSelectedNestId] = useState("");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [reviewError, setReviewError] = useState("");
  const [reviewWarning, setReviewWarning] = useState("");
  const [reviewMessage, setReviewMessage] = useState("");
  const [reviewingRequestId, setReviewingRequestId] = useState("");
  const [refreshKey, setRefreshKey] = useState(0);
  const [pendingRevision, setPendingRevision] = useState(0);
  const [dashboardCheckedAt, setDashboardCheckedAt] = useState<string | null>(null);

  useRefreshLeadPendingWork(selectedNestId, pendingRevision);

  useEffect(() => {
    const controller = new AbortController();

    async function loadDashboard() {
      setLoading(true);
      setError("");

      try {
        const query = selectedNestId
          ? `?nestId=${encodeURIComponent(selectedNestId)}`
          : "";

        const response = await fetch(`/api/lead/dashboard${query}`, {
          cache: "no-store",
          signal: controller.signal,
        });

        const result = await response.json();

        if (!response.ok) {
          throw new Error(
            result.error ?? "Unable to load Nest Lead dashboard data.",
          );
        }

        if (controller.signal.aborted) return;
        const data = result as DashboardData;
        setDashboard(data);
        setDashboardCheckedAt(new Date().toISOString());

        if (!selectedNestId) {
          setSelectedNestId(data.assignedNest.id);
        }
      } catch (loadError) {
        if (controller.signal.aborted) return;

        setError(
          loadError instanceof Error
            ? loadError.message
            : "Unable to load Nest Lead dashboard data.",
        );
      } finally {
        if (!controller.signal.aborted) {
          setLoading(false);
        }
      }
    }

    void loadDashboard();

    return () => controller.abort();
  }, [selectedNestId, refreshKey]);

  async function handleReview(
    requestId: string,
    decision: ReviewDecision,
  ) {
    setReviewingRequestId(requestId);
    setReviewError("");
    setReviewWarning("");
    setReviewMessage("");

    try {
      const response = await fetch("/api/access-requests/review", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ requestId, decision }),
      });

      const result = (await response.json().catch(() => ({}))) as ReviewResponse;

      if (!response.ok) {
        throw new Error(result.error ?? "Unable to review this request.");
      }

      if (result.notificationSent === false) {
        setReviewMessage(
          decision === "approved"
            ? "Access request approved and access was granted."
            : "Access request declined.",
        );
        setReviewWarning(
          result.notificationError ??
            "The decision was saved, but the notification email could not be sent.",
        );
      } else {
        setReviewMessage(
          decision === "approved"
            ? "Access request approved. An email was sent with the password link."
            : "Access request declined. A notification email was sent.",
        );
      }

      setRefreshKey((current) => current + 1);
      setPendingRevision((current) => current + 1);
    } catch (reviewActionError) {
      setReviewError(
        reviewActionError instanceof Error
          ? reviewActionError.message
          : "Unable to review this request.",
      );
    } finally {
      setReviewingRequestId("");
    }
  }

  const items = dashboard?.items ?? [];
  const allowedTeams = dashboard?.allowedTeams ?? [];
  const assignedNest = dashboard?.assignedNest;
  const availableNests = dashboard?.availableNests ?? [];
  const pendingAccessRequests = dashboard?.pendingAccessRequests ?? [];
  const showInventory = view === "inventory" && assignedNest?.id === selectedNestId;


  const trackedCount = items.filter(
    (item) => item.stockQuantity !== null,
  ).length;

  const assignedTeamLabel =
    allowedTeams.length === 3
      ? "Flight · Fulfilment · Facilities"
      : allowedTeams.map((team) => leadTeamLabels[team]).join(" · ");

  return (
    <div className="min-h-screen bg-[#f6f5f9] px-3 py-5 text-[#201a2d] sm:px-6 lg:px-7">
      <div className="mx-auto max-w-[1600px]">
        <header className="mb-5 flex flex-wrap items-end justify-between gap-4">
          <div>
            <h1 className="text-3xl font-bold tracking-tight sm:text-[2.125rem]">{leadDashboardViews[view].label}</h1>
            <p className="mt-1.5 text-sm text-slate-600">{leadDashboardViews[view].description}</p>
          </div>
          {availableNests.length > 1 ? (
            <label className="flex min-w-0 items-center gap-2 text-sm font-semibold text-slate-700">
              <span className="shrink-0">Assigned nest</span>
              <select
                value={selectedNestId}
                onChange={(event) => {
                  setSelectedNestId(event.target.value);
                  setReviewError("");
                  setReviewWarning("");
                  setReviewMessage("");
                }}
                className="min-w-0 rounded-lg border border-violet-200 bg-white px-2.5 py-2 text-sm font-semibold text-violet-950 focus-visible:outline-2 focus-visible:outline-violet-600"
              >
                {availableNests.map((nest) => (
                  <option key={nest.id} value={nest.id}>{nest.code} · {nest.name}</option>
                ))}
              </select>
            </label>
          ) : assignedNest && (
            <p className="rounded-lg border border-violet-200 bg-white px-3 py-2 text-sm font-bold text-violet-950">
              {assignedNest.code} · {assignedNest.name}
            </p>
          )}
        </header>

        {error && <p role="alert" className="mb-4 rounded-xl border border-red-200 bg-red-50 p-3 text-sm text-red-800">{error}</p>}
        {loading && !showInventory && <p role="status" className="mb-4 text-sm text-slate-600">Loading assigned nest…</p>}

        {view === "fuel" && assignedNest && assignedNest.id === selectedNestId && (
          <FuelApprovalQueue
            key={assignedNest.id}
            nestId={assignedNest.id}
            onReviewed={() => setPendingRevision((current) => current + 1)}
          />
        )}

        {view === "overview" && (
          <>
            {assignedNest && (
              <section className="mb-4 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-violet-100 bg-white p-4 shadow-sm">
                <div>
                  <h2 className="font-bold text-slate-950">{assignedNest.code} · {assignedNest.name}</h2>
                  <p className="mt-1 text-sm text-slate-600">{[assignedNest.countryName, assignedTeamLabel].filter(Boolean).join(" · ")}</p>
                </div>
                <Link href="/lead/dashboard?view=fuel" className="rounded-lg bg-violet-800 px-3 py-2 text-sm font-semibold text-white hover:bg-violet-900">Open fuel approvals</Link>
              </section>
            )}
            <section aria-label="Nest work" className="mb-4 grid gap-3 sm:grid-cols-2">
              <Link href="/lead/dashboard?view=inventory" className="rounded-xl border border-violet-100 bg-white p-4 shadow-sm hover:border-violet-300">
                <span className="block font-bold text-violet-950">Team inventory</span>
                <span className="text-sm text-slate-600">{trackedCount} catalog items with stock records</span>
              </Link>
              <Link href="/lead/dashboard?view=access" className="rounded-xl border border-violet-100 bg-white p-4 shadow-sm hover:border-violet-300">
                <span className="block font-bold text-violet-950">Access requests</span>
                <span className="text-sm text-slate-600">{pendingAccessRequests.length} pending Quartermaster requests</span>
              </Link>
            </section>

        <section
          aria-label="Nest inventory summary"
          className="mt-5 grid gap-4 sm:grid-cols-3"
        >
          <SummaryCard
            label="Catalog items"
            value={loading ? "…" : items.length}
            detail="Active items available to your team access"
            icon="▤"
            iconClass="bg-violet-100 text-violet-900"
          />

          <SummaryCard
            label="Items tracked here"
            value={loading ? "…" : trackedCount}
            detail={`Items with a stock record at ${assignedNest?.code ?? "this nest"}`}
            icon="✓"
            iconClass="bg-indigo-100 text-indigo-900"
          />

          <SummaryCard
            label="Items not tracked here"
            value={loading ? "…" : items.length - trackedCount}
            detail="Each nest can track the items it needs"
            icon="—"
            iconClass="bg-amber-100 text-amber-900"
          />
        </section>

          </>
        )}

        {view === "access" && (
        <section
          aria-label="Access requests"
          className="mt-8 overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-sm"
        >
          <div className="flex flex-col gap-3 border-b border-slate-200 bg-gradient-to-r from-violet-50/80 to-white p-5 sm:flex-row sm:items-center sm:justify-between sm:p-6">
            <div>
              <p className="text-xs font-bold uppercase tracking-wide text-violet-800">
                Access management
              </p>
              <h2 className="mt-1 text-lg font-bold text-slate-950">
                Pending Quartermaster requests
              </h2>
              <p className="mt-1 text-sm text-slate-600">
                Requests for {assignedNest?.code ?? "the selected nest"} appear
                here for review.
              </p>
            </div>

            <span className="w-fit rounded-full border border-violet-200 bg-white px-3 py-1.5 text-sm font-bold text-violet-900 shadow-sm">
              {pendingAccessRequests.length} pending
            </span>
          </div>

          {reviewError && (
            <p
              role="alert"
              className="border-b border-red-100 bg-red-50 px-5 py-3 text-sm text-red-800"
            >
              {reviewError}
            </p>
          )}

          {reviewMessage && (
            <p
              role="status"
              className="border-b border-violet-100 bg-violet-50 px-5 py-3 text-sm font-medium text-violet-950"
            >
              {reviewMessage}
            </p>
          )}

          {reviewWarning && (
            <p
              role="alert"
              className="border-b border-amber-200 bg-amber-50 px-5 py-3 text-sm text-amber-900"
            >
              {reviewWarning}
            </p>
          )}

          {loading && !dashboard ? (
            <div className="px-5 py-10 text-center text-sm text-slate-500">
              Loading access requests…
            </div>
          ) : pendingAccessRequests.length === 0 ? (
            <div className="px-5 py-10 text-center">
              <span className="mx-auto flex h-11 w-11 items-center justify-center rounded-xl bg-violet-100 text-lg font-bold text-violet-900">
                ✓
              </span>
              <p className="mt-3 text-sm font-semibold text-slate-900">
                No pending requests for this nest.
              </p>
              <p className="mt-1 text-sm text-slate-600">
                New Quartermaster requests will appear here.
              </p>
            </div>
          ) : (
            <ul className="divide-y divide-slate-100">
              {pendingAccessRequests.map((accessRequest) => {
                const isReviewing =
                  reviewingRequestId === accessRequest.id;

                return (
                  <li key={accessRequest.id} className="p-5 sm:p-6">
                    <div className="flex flex-col gap-5 lg:flex-row lg:items-start lg:justify-between">
                      <div className="min-w-0 flex-1">
                        <div className="flex flex-wrap items-center gap-2">
                          <h3 className="font-bold text-slate-950">
                            {accessRequest.requesterName || "Name not provided"}
                          </h3>

                          {accessRequest.team &&
                            (
                              [
                                "flight",
                                "fulfilment",
                                "facilities",
                              ] as const
                            ).includes(accessRequest.team as AppTeam) && (
                              <span
                                className={`rounded-full px-2.5 py-1 text-xs font-semibold ${teamStyle(
                                  accessRequest.team as AppTeam,
                                )}`}
                              >
                                {leadTeamLabels[accessRequest.team as AppTeam]}
                              </span>
                            )}
                        </div>

                        <p className="mt-1 text-sm text-slate-600">
                          {accessRequest.requesterEmail}
                        </p>

                        <div className="mt-4 rounded-xl border border-slate-100 bg-slate-50 p-4">
                          <p className="text-[10px] font-bold uppercase tracking-wide text-slate-500">
                            Reason for request
                          </p>
                          <p className="mt-1 whitespace-pre-wrap text-sm leading-6 text-slate-700">
                            {accessRequest.reason}
                          </p>
                        </div>

                        <p className="mt-3 text-xs text-slate-500">
                          Submitted {formatUpdatedAt(accessRequest.createdAt)}
                        </p>
                      </div>

                      <div className="flex shrink-0 flex-col gap-2 sm:flex-row">
                        <button
                          type="button"
                          disabled={Boolean(reviewingRequestId)}
                          onClick={() =>
                            void handleReview(accessRequest.id, "declined")
                          }
                          className="min-h-11 rounded-xl border border-slate-300 bg-white px-4 py-2 text-sm font-bold text-slate-700 shadow-sm transition hover:bg-slate-50 focus:outline-none focus:ring-4 focus:ring-slate-200 disabled:cursor-not-allowed disabled:opacity-60"
                        >
                          {isReviewing ? "Saving…" : "Decline"}
                        </button>

                        <button
                          type="button"
                          disabled={Boolean(reviewingRequestId)}
                          onClick={() =>
                            void handleReview(accessRequest.id, "approved")
                          }
                          className="min-h-11 rounded-xl bg-violet-800 px-4 py-2 text-sm font-bold text-white shadow-sm transition hover:bg-violet-900 focus:outline-none focus:ring-4 focus:ring-violet-200 disabled:cursor-not-allowed disabled:opacity-60"
                        >
                          {isReviewing ? "Saving…" : "Approve"}
                        </button>
                      </div>
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
        </section>

        )}

        {showInventory && assignedNest && (
          <LeadInventory
            key={assignedNest.id}
            nestId={assignedNest.id}
            teams={allowedTeams}
            items={items}
            checkedAt={dashboardCheckedAt}
            refreshing={loading}
            onRefresh={() => {
              if (loading) return;
              setLoading(true);
              setRefreshKey((current) => current + 1);
            }}
          />
        )}
      </div>
    </div>
  );
}

function SummaryCard({
  label,
  value,
  detail,
  icon,
  iconClass,
}: {
  label: string;
  value: string | number;
  detail: string;
  icon: string;
  iconClass: string;
}) {
  return (
    <article className="flex min-h-28 items-center gap-3 rounded-2xl border border-slate-200 bg-white p-5 shadow-sm transition hover:-translate-y-0.5 hover:border-violet-200 hover:shadow-md">
      <span
        className={`flex h-11 w-11 shrink-0 items-center justify-center rounded-xl text-lg font-bold ${iconClass}`}
      >
        {icon}
      </span>

      <div className="min-w-0">
        <p className="text-xs font-medium text-slate-600">{label}</p>
        <p className="mt-1 text-2xl font-bold tracking-tight text-slate-950">
          {value}
        </p>
        <p className="mt-1 truncate text-xs text-slate-500">{detail}</p>
      </div>
    </article>
  );
}