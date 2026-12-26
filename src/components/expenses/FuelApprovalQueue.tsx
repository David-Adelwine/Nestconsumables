"use client";

import { useEffect, useState } from "react";
import { ExpenseEvidenceReview } from "./ExpenseEvidenceReview";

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

export function FuelApprovalQueue({ nestId }: { nestId: string }) {
  const [queue, setQueue] = useState<Queue | null>(null);
  const [loadError, setLoadError] = useState("");
  const [reviewError, setReviewError] = useState("");
  const [message, setMessage] = useState("");
  const [reviewing, setReviewing] = useState("");
  const [revision, setRevision] = useState(0);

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

  async function review(entry: FuelSubmission, decision: "approved" | "rejected", note: string) {
    setReviewing(entry.expenseId);
    setReviewError("");
    setMessage("");
    try {
      const response = await fetch("/api/lead/fuel-approvals", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ expenseId: entry.expenseId, cycleId: entry.cycleId, decision, note }),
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
      setMessage(decision === "approved" ? "Fuel expense approved and posted to Finance." : "Fuel submission returned.");
      setRevision((value) => value + 1);
    } catch (error) {
      setReviewError(error instanceof Error ? error.message : "Unable to review the submission.");
    } finally {
      setReviewing("");
    }
  }

  if (queue?.canReview === false) return null;

  return (
    <section aria-labelledby="fuel-approval-title" className="mt-5 rounded-2xl border border-violet-200 bg-white p-5 shadow-sm sm:p-6">
      <h2 id="fuel-approval-title" className="text-lg font-bold text-slate-950">Fuel approvals</h2>
      <p className="mt-1 text-sm text-slate-600">Compare the scanned receipt number and total with the receipt photo, then review the pump reading.</p>
      {message && <p role="status" className="mt-3 text-sm font-semibold text-emerald-800">{message}</p>}
      {(loadError || reviewError) && <p role="alert" className="mt-3 text-sm font-semibold text-red-800">{loadError || reviewError}</p>}
      {!queue && !loadError && <p role="status" className="mt-3 text-sm text-slate-600">Loading fuel approvals…</p>}
      {queue?.entries.length === 0 && <p className="mt-3 text-sm text-slate-600">No fuel submissions awaiting review.</p>}
      {Boolean(queue?.entries.length) && (
        <ul className="mt-4 divide-y divide-slate-200 rounded-xl border border-slate-200">
          {queue?.entries.map((entry) => (
            <li key={entry.expenseId} className="grid gap-4 p-4 lg:grid-cols-2">
              <div>
                <p className="text-sm font-semibold text-slate-950">
                  {entry.description || "Fuel purchase"} · {entry.currency} {Number(entry.amount).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                </p>
                <p className="mt-1 text-sm text-slate-600">
                  {[entry.expenseDate, entry.quarter, entry.asset, entry.vendor].filter(Boolean).join(" · ")}
                </p>
                <div className="mt-2">
                  {entry.receiptUrl || entry.pumpUrl || entry.receiptNumber ? (
                    <ExpenseEvidenceReview
                      receiptNumber={entry.receiptNumber}
                      receiptTotal={entry.receiptTotal == null ? null : `${entry.currency} ${Number(entry.receiptTotal).toFixed(2)}`}
                      receiptUrl={entry.receiptUrl}
                      pumpUrl={entry.pumpUrl}
                    />
                  ) : <p className="text-xs text-amber-800">Receipt number and photos unavailable.</p>}
                </div>
              </div>
              {entry.ownSubmission ? (
                <p className="text-sm text-slate-600">Your submission is awaiting review by another assigned nest lead.</p>
              ) : (
                <form onSubmit={(event) => {
                  event.preventDefault();
                  const submitter = (event.nativeEvent as SubmitEvent).submitter;
                  const decision = submitter?.getAttribute("value") === "rejected" ? "rejected" : "approved";
                  const note = String(new FormData(event.currentTarget).get("note") ?? "").trim();
                  void review(entry, decision, note);
                }}>
                  <label className="block text-sm font-semibold text-slate-800">
                    Review note
                    <input name="note" className="mt-1 block w-full rounded-lg border border-slate-300 px-3 py-2 font-normal" />
                  </label>
                  <p className="mt-1 text-xs text-slate-600">Required when returning a submission or approving an amount above the monthly balance.</p>
                  <div className="mt-3 flex gap-2">
                    <button value="approved" type="submit" disabled={Boolean(reviewing)} className="rounded-lg bg-violet-800 px-3 py-2 text-sm font-semibold text-white disabled:opacity-50">
                      {reviewing === entry.expenseId ? "Saving…" : "Approve"}
                    </button>
                    <button value="rejected" type="submit" disabled={Boolean(reviewing)} className="rounded-lg border border-slate-300 px-3 py-2 text-sm font-semibold text-slate-800 disabled:opacity-50">Return</button>
                  </div>
                </form>
              )}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
