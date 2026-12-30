"use client";

import { useEffect, useRef, useState } from "react";
import { ReceiptEvidenceViewer } from "./ReceiptEvidenceViewer";
import styles from "./FuelApprovalWorkspace.module.css";

type FuelSubmission = {
  expenseId: string;
  cycleId: string;
  quarter: string;
  currency: string;
  expenseDate: string;
  description: string | null;
  vendor: string | null;
  receiptNumber: string | null;
  receiptTotal: number | string | null;
  amount: number | string;
  asset: string | null;
  ownSubmission: boolean;
  receiptUrl: string | null;
  pumpUrl: string | null;
};

type Queue = { entries: FuelSubmission[]; canReview: boolean };
type Decision = "approved" | "rejected";

const panelClass = "min-w-0 rounded-xl border border-violet-100 bg-white shadow-sm";
const secondaryButton = "min-h-10 rounded-lg border border-violet-200 bg-white px-3 py-2 text-sm font-semibold text-violet-950 hover:bg-violet-50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-violet-600 disabled:opacity-50";
const primaryButton = "min-h-10 rounded-lg bg-violet-800 px-3 py-2 text-sm font-semibold text-white hover:bg-violet-900 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-violet-600 disabled:opacity-50";

function money(amount: number | string, currency: string) {
  return `${currency} ${Number(amount).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

function totalDiffers(entry: FuelSubmission) {
  return entry.receiptTotal !== null && Math.round(Number(entry.amount) * 100) !== Math.round(Number(entry.receiptTotal) * 100);
}

function needsEvidenceReview(entry: FuelSubmission) {
  return !entry.receiptNumber || entry.receiptTotal === null || !entry.receiptUrl || !entry.pumpUrl || totalDiffers(entry);
}

function ReviewStatus({ entry }: { entry: FuelSubmission }) {
  return entry.ownSubmission
    ? <span className="rounded-full bg-slate-100 px-2 py-1 text-xs font-semibold text-slate-700">Your submission</span>
    : needsEvidenceReview(entry)
      ? <span className="rounded-full bg-amber-100 px-2 py-1 text-xs font-semibold text-amber-950">Check evidence</span>
      : <span className="rounded-full bg-violet-100 px-2 py-1 text-xs font-semibold text-violet-950">Pending</span>;
}

function ReviewDetails({
  entry,
  note,
  setNote,
  review,
  submitting,
}: {
  entry: FuelSubmission;
  note: string;
  setNote: (note: string) => void;
  review: (decision: Decision) => Promise<void>;
  submitting: boolean;
}) {
  const [decision, setDecision] = useState<Decision>("approved");
  const [noteError, setNoteError] = useState("");
  const dialog = useRef<HTMLDialogElement>(null);
  const noteInput = useRef<HTMLTextAreaElement>(null);
  const actionButton = useRef<HTMLButtonElement | null>(null);

  function confirm(next: Decision, button: HTMLButtonElement) {
    if (next === "rejected" && !note.trim()) {
      setNoteError("Add a reason before returning this expense.");
      noteInput.current?.focus();
      return;
    }
    setDecision(next);
    actionButton.current = button;
    dialog.current?.showModal();
  }

  const totalText = entry.receiptTotal === null ? null : money(entry.receiptTotal, entry.currency);
  const fields = [
    ["Expense date", entry.expenseDate],
    ["Quarter", entry.quarter],
    ["Asset", entry.asset],
    ["Receipt number", entry.receiptNumber],
    ["Scanned total", totalText],
  ];

  return (
    <section aria-labelledby="review-details-title" className={`${panelClass} p-3.5`}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 id="review-details-title" className="text-sm font-bold text-violet-950">Review details</h2>
        <ReviewStatus entry={entry} />
      </div>
      <p className="mt-2 text-[1.65rem] font-extrabold tracking-tight tabular-nums">{money(entry.amount, entry.currency)}</p>
      <p className="text-sm font-semibold text-slate-700">{entry.description || "Fuel purchase"}</p>
      {entry.vendor && <p className="mt-0.5 text-sm text-slate-600">{entry.vendor}</p>}
      <dl className="mt-3 space-y-1.5 border-b border-violet-100 pb-3 text-sm">
        {fields.map(([label, value]) => (
          <div key={label} className="flex items-baseline justify-between gap-3">
            <dt className="shrink-0 text-slate-600">{label}</dt>
            <dd className="text-right font-semibold break-all text-slate-800">{value || "Unavailable"}</dd>
          </div>
        ))}
      </dl>
      <h3 className="mt-3 text-sm font-bold">Evidence checks</h3>
      <ul className="mt-1.5 space-y-1 text-sm">
        <li className={entry.receiptTotal === null || totalDiffers(entry) ? "text-amber-900" : "text-emerald-800"}>
          {entry.receiptTotal === null ? "Scanned total unavailable" : totalDiffers(entry) ? "Scanned total differs from the expense" : "Scanned total matches the expense"}
        </li>
        {(!entry.receiptUrl || !entry.pumpUrl) && <li className="text-amber-900">Some photo evidence is unavailable.</li>}
      </ul>

      {entry.ownSubmission ? (
        <p className="mt-4 rounded-lg bg-violet-50 p-3 text-sm text-violet-950">Your submission is waiting for another assigned Nest Lead.</p>
      ) : (
        <>
          <label htmlFor="fuel-review-note" className="mt-4 block text-sm font-bold">Review note</label>
          <textarea
            ref={noteInput}
            id="fuel-review-note"
            aria-describedby={noteError ? "fuel-review-note-error" : "fuel-review-note-help"}
            aria-invalid={noteError ? true : undefined}
            value={note}
            onChange={(event) => { setNote(event.target.value); setNoteError(""); }}
            className="mt-1.5 min-h-17 w-full resize-y rounded-lg border border-violet-200 p-2.5 text-sm focus-visible:outline-2 focus-visible:outline-violet-600"
          />
          <p id="fuel-review-note-help" className="mt-1 text-xs text-slate-600">Required when returning or approving an amount above the monthly balance.</p>
          {noteError && <p id="fuel-review-note-error" role="alert" className="mt-1 text-xs font-semibold text-red-800">{noteError}</p>}
          <div className="mt-3 flex flex-wrap gap-2">
            <button type="button" disabled={submitting} className={secondaryButton} onClick={(event) => confirm("rejected", event.currentTarget)}>Return</button>
            <button type="button" disabled={submitting} className={`${primaryButton} flex-1`} onClick={(event) => confirm("approved", event.currentTarget)}>
              {submitting ? "Saving…" : "Approve expense"}
            </button>
          </div>
          <dialog
            ref={dialog}
            aria-labelledby="confirm-fuel-review-title"
            onClose={() => actionButton.current?.focus()}
            className="fixed inset-0 m-auto w-[min(26rem,calc(100vw-1.5rem))] max-w-none rounded-xl bg-white p-4 text-slate-950 shadow-2xl backdrop:bg-violet-950/60"
          >
            <h2 id="confirm-fuel-review-title" className="text-lg font-bold">{decision === "approved" ? "Approve fuel expense?" : "Return fuel expense?"}</h2>
            <p className="mt-2 text-sm text-slate-600">
              {decision === "approved"
                ? `${money(entry.amount, entry.currency)} will be posted to Finance after approval.`
                : "Your review note will be saved with the returned expense."}
            </p>
            <form method="dialog" className="mt-4 flex flex-wrap justify-end gap-2">
              <button type="submit" className={secondaryButton}>Cancel</button>
              <button type="button" className={primaryButton} disabled={submitting} onClick={() => {
                dialog.current?.close();
                void review(decision);
              }}>{decision === "approved" ? "Confirm approval" : "Confirm return"}</button>
            </form>
          </dialog>
        </>
      )}
    </section>
  );
}

export function FuelApprovalQueue({
  nestId, requestId = "", onReviewed,
}: {
  nestId: string;
  requestId?: string;
  onReviewed?: () => void;
}) {
  const [queue, setQueue] = useState<Queue | null>(null);
  const [loadError, setLoadError] = useState("");
  const [reviewError, setReviewError] = useState("");
  const [message, setMessage] = useState("");
  const [reviewing, setReviewing] = useState("");
  const [revision, setRevision] = useState(0);
  const [selection, setSelection] = useState({ requestId, expenseId: requestId });
  const selectedId = selection.requestId === requestId ? selection.expenseId : requestId;
  const [search, setSearch] = useState("");
  const [filter, setFilter] = useState("all");
  const [notes, setNotes] = useState<Record<string, string>>({});

  useEffect(() => {
    const controller = new AbortController();
    async function loadQueue() {
      try {
        const response = await fetch(`/api/lead/fuel-approvals?nestId=${encodeURIComponent(nestId)}`, {
          cache: "no-store",
          signal: controller.signal,
        });
        const body = await response.json();
        if (!response.ok) throw new Error(body.error || "Unable to load fuel approvals.");
        if (!controller.signal.aborted) {
          setQueue(body);
          setLoadError("");
        }
      } catch (error) {
        if (!controller.signal.aborted) {
          setLoadError(error instanceof Error ? error.message : "Unable to load fuel approvals.");
        }
      }
    }
    void loadQueue();
    return () => controller.abort();
  }, [nestId, revision]);

  async function review(entry: FuelSubmission, decision: Decision) {
    if (entry.ownSubmission || reviewing) return;
    setReviewing(entry.expenseId);
    setReviewError("");
    setMessage("");
    try {
      const response = await fetch("/api/lead/fuel-approvals", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ expenseId: entry.expenseId, cycleId: entry.cycleId, decision, note: notes[entry.expenseId]?.trim() ?? "" }),
      });
      const body = await response.json();
      if (!response.ok) {
        if (response.status === 409) setRevision((value) => value + 1);
        throw new Error(body.error || "Unable to review the submission.");
      }
      setQueue((current) => current && ({
        ...current,
        entries: current.entries.filter((item) => item.expenseId !== entry.expenseId),
      }));
      onReviewed?.();
      setMessage(decision === "approved" ? "Fuel expense approved and posted to Finance." : "Fuel submission returned.");
      setRevision((value) => value + 1);
    } catch (error) {
      setReviewError(error instanceof Error ? error.message : "Unable to review the submission.");
    } finally {
      setReviewing("");
    }
  }

  if (queue?.canReview === false) {
    return <p className={`${panelClass} p-4 text-sm text-slate-700`}>Fuel approvals are available to Nest Leads with an All teams assignment for this nest.</p>;
  }

  const entries = queue?.entries ?? [];
  const query = search.trim().toLowerCase();
  const filtered = entries.filter((entry) =>
    (filter === "all" || (filter === "evidence" && needsEvidenceReview(entry)) || (filter === "own" && entry.ownSubmission)) &&
    [entry.receiptNumber, entry.vendor, entry.description, entry.asset, entry.expenseDate].some((value) => value?.toLowerCase().includes(query)),
  );
  const linkedRequestMissing = !!requestId && selectedId === requestId && !!queue && !entries.some((entry) => entry.expenseId === requestId);
  const current = filtered.find((entry) => entry.expenseId === selectedId) ??
    (linkedRequestMissing ? undefined : filtered[0]);
  const metrics = [
    { label: "Awaiting review", value: entries.length, tone: "bg-violet-100 text-violet-900", icon: "clock" },
    { label: "Check evidence", value: entries.filter(needsEvidenceReview).length, tone: "bg-amber-100 text-amber-950", icon: "flag" },
    { label: "Your submissions", value: entries.filter((entry) => entry.ownSubmission).length, tone: "bg-indigo-100 text-indigo-950", icon: "person" },
  ];

  return (
    <section aria-label="Fuel review workspace" className={styles.workspace}>
      {linkedRequestMissing && (
        <p role="status" className="rounded-xl border border-violet-100 bg-white px-4 py-3 text-sm text-slate-700">
          This fuel expense is no longer available for review.
        </p>
      )}
      {message && <p role="status" className="mb-3 rounded-lg bg-emerald-50 p-3 text-sm font-semibold text-emerald-900">{message}</p>}
      {(loadError || reviewError) && <p role="alert" className="mb-3 rounded-lg bg-red-50 p-3 text-sm font-semibold text-red-800">{loadError || reviewError}</p>}
      <div className="mb-4 grid grid-cols-1 gap-2 min-[440px]:grid-cols-3 sm:gap-3" aria-label="Queue summary">
        {metrics.map(({ label, value, tone, icon }) => (
          <div key={label} className={`${panelClass} flex items-center gap-2.5 px-3 py-2.5 sm:p-3.5`}>
            <span className={`grid size-8 shrink-0 place-items-center rounded-lg ${tone}`}>
              <svg viewBox="0 0 24 24" className="size-4" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                {icon === "clock" ? <><circle cx="12" cy="12" r="8.5" /><path d="M12 7v5l3 2" /></> : icon === "flag" ? <path d="M5 21V4m0 1c5-5 9 4 14 0v9c-5 4-9-4-14 0" /> : <><circle cx="12" cy="8" r="3.5" /><path d="M5 21v-2a7 7 0 0 1 14 0v2" /></>}
              </svg>
            </span>
            <div><p className="text-xl font-extrabold leading-tight">{queue ? value : "—"}</p><p className="text-xs font-medium text-slate-600">{label}</p></div>
          </div>
        ))}
      </div>
      <div className={styles.layout}>
        <section className={`${panelClass} ${styles.queue}`} aria-labelledby="fuel-queue-title">
          <div className="flex flex-wrap items-center justify-between gap-2 px-3.5 pt-3.5">
            <h2 id="fuel-queue-title" className="text-lg font-bold tracking-tight">Review queue</h2>
            <button type="button" className="text-xs font-semibold text-violet-800 underline underline-offset-2 hover:text-violet-950" onClick={() => setRevision((value) => value + 1)}>Refresh</button>
          </div>
          <div className="grid gap-2 px-3 py-3">
            <input type="search" aria-label="Search fuel expenses" placeholder="Search receipt or vendor" value={search} onChange={(event) => { setSearch(event.target.value); setReviewError(""); }}
              className="min-w-0 rounded-lg border border-violet-200 px-2.5 py-2 text-sm focus-visible:outline-2 focus-visible:outline-violet-600" />
            <select aria-label="Filter fuel expenses" value={filter} onChange={(event) => { setFilter(event.target.value); setReviewError(""); }}
              className="min-w-0 rounded-lg border border-violet-200 bg-white px-2.5 py-2 text-sm focus-visible:outline-2 focus-visible:outline-violet-600">
              <option value="all">All pending</option>
              <option value="evidence">Check evidence</option>
              <option value="own">Your submissions</option>
            </select>
          </div>
          {!queue && !loadError && <p role="status" className="px-3.5 pb-4 text-sm text-slate-600">Loading fuel approvals…</p>}
          {queue && entries.length === 0 && <p className="px-3.5 pb-4 text-sm text-slate-600">No fuel submissions awaiting review.</p>}
          {entries.length > 0 && filtered.length === 0 && <p className="px-3.5 pb-4 text-sm text-slate-600">No submissions match your search or filter.</p>}
          {filtered.length > 0 && (
            <ul className="max-h-[24rem] space-y-1 overflow-y-auto px-2.5 pb-3 md:max-h-[35rem]" aria-label="Pending fuel expenses">
              {filtered.map((entry) => (
                <li key={entry.expenseId}>
                  <button type="button" aria-pressed={entry.expenseId === current?.expenseId} onClick={() => {
                    setSelection({ requestId, expenseId: entry.expenseId });
                    setReviewError("");
                  }} className={`grid w-full min-w-0 gap-1 rounded-lg border px-2.5 py-2.5 text-left focus-visible:outline-2 focus-visible:outline-violet-600 ${entry.expenseId === current?.expenseId ? "border-violet-300 bg-violet-50 shadow-[inset_3px_0_#784dbd]" : "border-transparent hover:border-violet-100 hover:bg-violet-50/50"}`}>
                    <span className="flex flex-wrap items-center justify-between gap-1">
                      <span className="text-xs font-semibold text-slate-600">{entry.receiptNumber ?? entry.quarter}</span>
                      <ReviewStatus entry={entry} />
                    </span>
                    <span className="line-clamp-2 text-sm font-bold">{entry.description || "Fuel purchase"}</span>
                    {entry.vendor && <span className="truncate text-xs text-slate-600">{entry.vendor}</span>}
                    <span className="flex flex-wrap items-center justify-between gap-1 text-xs">
                      <span className="text-slate-600">{entry.expenseDate}</span>
                      <strong className="tabular-nums">{money(entry.amount, entry.currency)}</strong>
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </section>

        {current ? (
          <>
            <ReceiptEvidenceViewer key={`evidence-${current.expenseId}`} receiptUrl={current.receiptUrl} pumpUrl={current.pumpUrl} />
            <ReviewDetails
              key={`details-${current.expenseId}`}
              entry={current}
              note={notes[current.expenseId] ?? ""}
              setNote={(note) => setNotes((previous) => ({ ...previous, [current.expenseId]: note }))}
              review={(decision) => review(current, decision)}
              submitting={Boolean(reviewing)}
            />
          </>
        ) : <div className={`${panelClass} grid min-h-52 place-items-center p-5 text-sm text-slate-600`}>Select an expense to review its evidence.</div>}
      </div>
    </section>
  );
}
