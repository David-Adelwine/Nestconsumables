"use client";

import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import type { AppTeam } from "@/lib/auth/get-user-context";
import { formatApprovalWait } from "@/lib/lead/brief";
import { getStockStatus, leadTeamLabels, stockStatuses, type LeadInventoryItem } from "@/lib/lead/inventory";
import { useLeadPendingWork } from "@/components/layout/LeadPendingWork";

type ApprovalFilter = "all" | "fuel" | "access";
type StockFilter = "all" | "out" | "low";

const panelClass = "min-w-0 overflow-hidden rounded-xl border border-violet-100 bg-white shadow-sm";
const actionClass = "rounded-lg border border-violet-200 bg-white px-2.5 py-1.5 text-sm font-semibold text-violet-950 hover:bg-violet-50 focus-visible:outline-2 focus-visible:outline-violet-700 disabled:opacity-50";
const metricClass = `${panelClass} min-w-0 p-3 text-left hover:border-violet-300 focus-visible:outline-2 focus-visible:outline-violet-700 sm:px-4`;
const approvalFilters = { all: "All", fuel: "Fuel", access: "Access" } as const;
const stockFilters = { all: "All", out: "Out of stock", low: "Low stock" } as const;

function filterClass(active: boolean) {
  return `${actionClass} ${active ? "border-violet-300 bg-violet-100" : ""}`;
}

function displayQuantity(value: number | null) {
  return value === null ? "—" : value.toLocaleString();
}

function timestamp(value: string | null) {
  const parsed = value ? Date.parse(value) : NaN;
  return Number.isFinite(parsed) ? parsed : Number.POSITIVE_INFINITY;
}

export function NestBrief({
  nestId, teams, items, stockLoading, checkedAt, onRefresh,
}: {
  nestId: string;
  teams: AppTeam[];
  items: LeadInventoryItem[] | null;
  stockLoading: boolean;
  checkedAt: string | null;
  onRefresh: () => void;
}) {
  const pendingWork = useLeadPendingWork();
  const [approvalFilter, setApprovalFilter] = useState<ApprovalFilter>("all");
  const [stockFilter, setStockFilter] = useState<StockFilter>("all");
  const [selectedItemId, setSelectedItemId] = useState("");
  const [now, setNow] = useState(Date.now);
  const approvalPanel = useRef<HTMLElement>(null);
  const stockPanel = useRef<HTMLElement>(null);
  const stockDialog = useRef<HTMLDialogElement>(null);

  useEffect(() => {
    const interval = window.setInterval(() => setNow(Date.now()), 30_000);
    return () => window.clearInterval(interval);
  }, []);

  const pending = pendingWork?.nestId === nestId && pendingWork.approvals !== undefined ? pendingWork : null;
  const approvalsLoading = !pending && (!!nestId || stockLoading);
  const approvals = [...(pending?.approvals ?? [])].sort((a, b) =>
    timestamp(a.submittedAt) - timestamp(b.submittedAt) || a.id.localeCompare(b.id),
  );
  const pendingCount = pending?.fuel != null && pending.access != null ? pending.fuel + pending.access : null;
  const approvalCounts = { all: pendingCount, fuel: pending?.fuel, access: pending?.access };
  const visibleApprovals = approvals.filter((approval) => approvalFilter === "all" || approval.type === approvalFilter);
  const approvalUnavailable = !!pending && (
    (approvalFilter !== "access" && pending.fuel === null) ||
    (approvalFilter !== "fuel" && pending.access === null)
  );
  const oldest = approvals[0]?.submittedAt;
  const oldestWait = oldest && timestamp(oldest) !== Number.POSITIVE_INFINITY
    ? formatApprovalWait(oldest, now).replace(" waiting", "")
    : null;

  const exceptions = (items ?? []).flatMap((item) => {
    const status = getStockStatus(item);
    return status === "out" || status === "low" ? [{ item, status }] : [];
  });
  const out = exceptions.filter(({ status }) => status === "out").length;
  const stockCounts = { all: exceptions.length, out, low: exceptions.length - out };
  const visibleStock = exceptions.filter(({ status }) => stockFilter === "all" || stockFilter === status);
  const selectedItem = exceptions.find(({ item }) => item.id === selectedItemId);

  function openStock(itemId: string) {
    setSelectedItemId(itemId);
    stockDialog.current?.showModal();
  }

  return (
    <div className="space-y-4">
      <section aria-label="Nest at a glance" className="grid grid-cols-3 gap-2 sm:gap-3">
        <button type="button" className={metricClass} onClick={() => { setApprovalFilter("all"); approvalPanel.current?.focus(); }}>
          <span className="block text-sm font-semibold text-violet-950">Pending approvals</span>
          <strong className="block text-3xl font-extrabold tabular-nums">{pendingCount ?? (approvalsLoading ? "…" : "—")}</strong>
          <span className="block text-xs text-slate-600 sm:text-sm">{approvalCounts.all === 0 ? "Queue clear" : oldestWait && !approvalUnavailable ? `Oldest waiting ${oldestWait === "Just now" ? "less than 1m" : oldestWait}` : approvalsLoading ? "Loading approvals" : "See approval queue"}</span>
        </button>
        {(["out", "low"] as const).map((status) => (
          <button key={status} type="button" className={metricClass} onClick={() => { setStockFilter(status); stockPanel.current?.focus(); }}>
            <span className="block text-sm font-semibold text-violet-950">{stockFilters[status]}</span>
            <strong className={`block text-3xl font-extrabold tabular-nums ${status === "out" ? "text-rose-900" : "text-amber-900"}`}>
              {items ? stockCounts[status] : stockLoading ? "…" : "—"}
            </strong>
            <span className="block text-xs text-slate-600 sm:text-sm">{status === "out" ? "No stock on hand" : "Below minimum"}</span>
          </button>
        ))}
      </section>

      <div className="grid items-start gap-4 min-[1100px]:grid-cols-[1fr_1.1fr]">
        <section ref={approvalPanel} tabIndex={-1} aria-labelledby="brief-approvals" className={panelClass}>
          <header className="border-b border-violet-100 p-4">
            <h2 id="brief-approvals" className="text-lg font-bold text-violet-950">Pending approvals</h2>
            <p className="text-sm text-slate-600">Oldest requests first</p>
            <div className="mt-3 flex flex-wrap gap-1.5" role="group" aria-label="Filter approvals">
              {(Object.keys(approvalFilters) as ApprovalFilter[]).map((filter) => (
                <button key={filter} type="button" className={filterClass(approvalFilter === filter)} aria-pressed={approvalFilter === filter} onClick={() => setApprovalFilter(filter)}>
                  {approvalFilters[filter]}{approvalCounts[filter] != null ? ` ${approvalCounts[filter]}` : ""}
                </button>
              ))}
            </div>
          </header>
          {!pending && <p role="status" className="p-4 text-sm text-slate-600">{approvalsLoading ? "Loading approvals…" : "Approval information is unavailable."}</p>}
          {approvalUnavailable && <p role="status" className="border-b border-amber-100 bg-amber-50 px-4 py-2 text-sm text-amber-950">Some approval information is unavailable. Use Refresh brief to retry.</p>}
          {pending && !approvalUnavailable && !visibleApprovals.length && <p className="p-4 text-sm text-slate-600">No approvals waiting in this queue.</p>}
          {visibleApprovals.length > 0 && (
            <ul className="max-h-120 divide-y divide-violet-100 overflow-auto">
              {visibleApprovals.map((approval) => (
                <li key={`${approval.type}:${approval.id}`} className="flex items-center justify-between gap-3 px-4 py-3">
                  <div className="min-w-0">
                    <strong className="block wrap-anywhere text-sm font-bold text-violet-950">{approval.title}</strong>
                    <p className="mt-0.5 wrap-anywhere text-sm text-slate-600">{approval.detail}</p>
                  </div>
                  <div className="grid shrink-0 justify-items-end gap-1.5">
                    <span className="text-sm font-bold text-violet-950 tabular-nums">{formatApprovalWait(approval.submittedAt, now)}</span>
                    <Link className={actionClass} href={`/lead/dashboard?${new URLSearchParams({ view: approval.type, nestId, requestId: approval.id })}`} aria-label={`Review ${approval.title}`}>Review</Link>
                  </div>
                </li>
              ))}
            </ul>
          )}
          {(approvalCounts[approvalFilter] ?? 0) > visibleApprovals.length && (
            <p className="border-t border-violet-100 px-4 py-2 text-sm text-slate-600">Showing the oldest requests. Open the approval queue to see the full list.</p>
          )}
        </section>

        <section ref={stockPanel} tabIndex={-1} aria-labelledby="brief-stock" className={panelClass}>
          <header className="border-b border-violet-100 p-4">
            <div className="flex flex-wrap items-start justify-between gap-2">
              <div>
                <h2 id="brief-stock" className="text-lg font-bold text-violet-950">Stock exceptions by team</h2>
                <p className="text-sm text-slate-600">On hand / minimum quantity</p>
              </div>
              <button className={actionClass} type="button" onClick={onRefresh} disabled={stockLoading}>{stockLoading ? "Refreshing…" : "Refresh brief"}</button>
            </div>
            <div className="mt-3 flex flex-wrap gap-1.5" role="group" aria-label="Filter stock exceptions">
              {(Object.keys(stockFilters) as StockFilter[]).map((filter) => (
                <button key={filter} type="button" className={filterClass(stockFilter === filter)} aria-pressed={stockFilter === filter} onClick={() => setStockFilter(filter)}>
                  {stockFilters[filter]}{items ? ` ${stockCounts[filter]}` : ""}
                </button>
              ))}
            </div>
          </header>
          {!items && <p role="status" className="p-4 text-sm text-slate-600">{stockLoading ? "Loading stock balances…" : "Stock balances are unavailable."}</p>}
          {items && !visibleStock.length && <p className="p-4 text-sm text-slate-600">No recorded stock balances match this filter.</p>}
          {visibleStock.length > 0 && (
            <div className="max-h-120 divide-y divide-violet-100 overflow-auto">
              {teams.map((team) => {
                const rows = visibleStock.filter(({ item }) => item.team === team).sort((a, b) =>
                  Number(a.status !== "out") - Number(b.status !== "out") || a.item.name.localeCompare(b.item.name),
                );
                if (!rows.length) return null;
                return (
                  <section key={team} aria-labelledby={`brief-stock-${team}`}>
                    <h3 id={`brief-stock-${team}`} className="sticky top-0 flex justify-between gap-2 bg-violet-50 px-4 py-2 text-sm font-bold text-violet-950">
                      {leadTeamLabels[team]} <span className="font-medium text-slate-600">{rows.length} {rows.length === 1 ? "item" : "items"}</span>
                    </h3>
                    <ul className="divide-y divide-violet-100">
                      {rows.map(({ item, status }) => (
                        <li key={item.id}>
                          <button type="button" className="grid w-full grid-cols-[1fr_auto_auto] items-center gap-2 px-4 py-3 text-left text-sm hover:bg-violet-50 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-violet-700" onClick={() => openStock(item.id)}>
                            <span className="min-w-0 wrap-anywhere font-semibold text-violet-950">{item.name}</span>
                            <span className="whitespace-nowrap tabular-nums" aria-label={`${displayQuantity(item.stockQuantity)} on hand, minimum ${item.minimumQuantity ?? "not set"}`}>{displayQuantity(item.stockQuantity)} / {displayQuantity(item.minimumQuantity)}</span>
                            <span className={`rounded-md px-1.5 py-0.5 text-xs font-bold ${stockStatuses[status].pill}`}>{stockStatuses[status].label}</span>
                          </button>
                        </li>
                      ))}
                    </ul>
                  </section>
                );
              })}
            </div>
          )}
          {checkedAt && <p className="border-t border-violet-100 px-4 py-2 text-xs text-slate-600">Stock checked <time dateTime={checkedAt}>{new Date(checkedAt).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}</time></p>}
        </section>
      </div>

      <dialog ref={stockDialog} aria-labelledby="brief-item-name" className="m-auto w-[calc(100%-2rem)] max-w-md rounded-xl border border-violet-100 bg-white p-5 text-violet-950 shadow-xl backdrop:bg-violet-950/60">
        <h2 id="brief-item-name" className="text-lg font-bold">{selectedItem?.item.name ?? "Stock details"}</h2>
        {selectedItem ? (
          <dl className="my-4 grid grid-cols-[1fr_auto] gap-x-4 gap-y-2 text-sm">
            <dt>Team</dt><dd className="font-semibold">{leadTeamLabels[selectedItem.item.team]}</dd>
            <dt>Status</dt><dd className="font-semibold">{stockStatuses[selectedItem.status].label}</dd>
            <dt>On hand</dt><dd className="font-semibold">{displayQuantity(selectedItem.item.stockQuantity)} {selectedItem.item.stockUnit ?? selectedItem.item.uom}</dd>
            <dt>Minimum</dt><dd className="font-semibold">{selectedItem.item.minimumQuantity ?? "Not set"}</dd>
          </dl>
        ) : <p className="my-4 text-sm text-slate-600">This item is no longer listed as a stock exception.</p>}
        <form method="dialog"><button className={actionClass}>Close</button></form>
      </dialog>
    </div>
  );
}
