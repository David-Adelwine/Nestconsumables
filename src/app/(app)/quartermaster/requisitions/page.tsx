"use client";

import { useCallback, useEffect, useMemo, useState } from "react";

type Nest = { nest_id: number; nest_key: string | null; nest_name: string; country: string | null };
type Item = { item_id: string; item_code: string | null; product_name: string; team: string; unit: string; unit_cost: number | string | null; currency_code: string | null; country: string };
type Line = { requisition_line_id: string; item_id: string; quantity: number; unit: string; source: string; line_status: string; review_note: string | null; item: Item | null };
type Requisition = { requisition_id: string; nest_id: number; frequency: string; period_key: string; status: string; currency_code: string; decision_note: string | null; lines: Line[]; nest: Nest | null };
type Data = { nests: Nest[]; availableNests?: Nest[]; items: Item[]; requisitions: Requisition[]; permissions: { canRequestOneOff: boolean } };

const buttonPrimary = "inline-flex items-center justify-center rounded-xl bg-violet-800 px-4 py-2.5 text-sm font-bold text-white shadow-sm transition hover:bg-violet-900 disabled:cursor-not-allowed disabled:opacity-50";
const buttonSecondary = "inline-flex items-center justify-center rounded-xl border border-slate-300 bg-white px-4 py-2.5 text-sm font-bold text-slate-700 transition hover:border-violet-300 hover:bg-violet-50 hover:text-violet-900 disabled:opacity-50";
const fieldClass = "h-11 w-full rounded-xl border border-slate-300 bg-white px-3 text-sm text-slate-950 outline-none transition focus:border-violet-500 focus:ring-4 focus:ring-violet-100";

function nestLabel(nest: Nest | null) {
  if (!nest) return "Nest";
  const match = nest.nest_key?.trim().match(/^([a-z]+)[-_\s]?(\d+)$/i);
  const code = match ? `${match[1]}-${match[2]}`.toUpperCase() : nest.nest_key;
  return `${code ?? `Nest ${nest.nest_id}`} · ${nest.nest_name}`;
}

function readableStatus(status: string) {
  return status.replaceAll("_", " ");
}

export default function QuartermasterRequisitionsPage() {
  const [data, setData] = useState<Data | null>(null);
  const [selectedNestId, setSelectedNestId] = useState("");
  const [selectedRequisitionId, setSelectedRequisitionId] = useState("");
  const [selectedItemId, setSelectedItemId] = useState("");
  const [quantity, setQuantity] = useState("1");
  const [oneOffDrafts, setOneOffDrafts] = useState<Record<string, string>>({});
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

  const load = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      const response = await fetch("/api/automatic-requisitions", { cache: "no-store" });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error ?? "Unable to load your requisitions.");
      const next = result as Data;
      setData(next);
      setSelectedNestId((current) => current && next.nests.some((nest) => String(nest.nest_id) === current) ? current : next.nests[0] ? String(next.nests[0].nest_id) : "");
      setSelectedRequisitionId((current) => current && next.requisitions.some((req) => req.requisition_id === current) ? current : next.requisitions.find((req) => req.status === "open")?.requisition_id ?? next.requisitions[0]?.requisition_id ?? "");
    } catch (loadError) {
      setError(loadError instanceof Error ? loadError.message : "Unable to load your requisitions.");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    const timer = window.setTimeout(() => { void load(); }, 0);
    return () => window.clearTimeout(timer);
  }, [load]);

  const nests = data?.availableNests ?? data?.nests ?? [];
  const requisitions = useMemo(() => (data?.requisitions ?? []).filter((row) => String(row.nest_id) === selectedNestId), [data, selectedNestId]);
  const selectedRequisition = requisitions.find((row) => row.requisition_id === selectedRequisitionId) ?? null;
  const recurringLines = selectedRequisition?.lines.filter((line) => line.source === "recurring") ?? [];
  const oneOffLines = selectedRequisition?.lines.filter((line) => line.source === "one_off") ?? [];
  const itemOptions = (data?.items ?? []).filter((item) => !selectedRequisition?.lines.some((line) => line.item_id === item.item_id && line.source === "one_off"));

  async function post(body: Record<string, unknown>) {
    setSaving(true);
    setError("");
    setNotice("");
    try {
      const response = await fetch("/api/automatic-requisitions", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error ?? "The requisition could not be updated.");
      setNotice("Your requisition was updated.");
      await load();
    } catch (postError) {
      setError(postError instanceof Error ? postError.message : "The requisition could not be updated.");
    } finally {
      setSaving(false);
    }
  }

  function changeNest(nextNestId: string) {
    setSelectedNestId(nextNestId);
    setSelectedRequisitionId("");
    setSelectedItemId("");
  }

  if (loading && !data) {
    return <div className="mx-auto max-w-7xl rounded-2xl border border-slate-200 bg-white p-8 text-sm text-slate-500">Loading nest requisitions…</div>;
  }

  return (
    <div className="mx-auto max-w-7xl space-y-6 pb-10">
      <header className="overflow-hidden rounded-3xl bg-gradient-to-br from-violet-950 via-violet-900 to-indigo-900 p-6 text-white shadow-xl sm:p-8">
        <p className="text-xs font-bold uppercase tracking-[0.18em] text-violet-200">Nest workspace</p>
        <h1 className="mt-2 text-3xl font-bold tracking-tight sm:text-4xl">My automatic requisitions</h1>
        <p className="mt-3 max-w-3xl text-sm leading-6 text-violet-100 sm:text-base">Review the monthly or quarterly items planned for your nest. Add a one-off item when needed, then submit the full list for approval.</p>
      </header>

      {(error || notice) && <div role={error ? "alert" : "status"} className={`rounded-xl border px-4 py-3 text-sm font-medium ${error ? "border-rose-200 bg-rose-50 text-rose-800" : "border-violet-200 bg-violet-50 text-violet-900"}`}>{error || notice}</div>}

      <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
        <label className="grid max-w-xl gap-1.5 text-xs font-bold uppercase tracking-wide text-slate-600">Assigned nest
          <select className={fieldClass} value={selectedNestId} onChange={(event) => changeNest(event.target.value)}>
            {nests.map((nest) => <option key={nest.nest_id} value={String(nest.nest_id)}>{nestLabel(nest)}</option>)}
          </select>
        </label>
      </section>

      {requisitions.length === 0 && <div className="rounded-2xl border border-dashed border-slate-300 bg-white p-8 text-center text-sm text-slate-500">No requisition has been generated for this nest yet. Active monthly and quarterly lists appear automatically at the start of their period.</div>}

      {requisitions.length > 0 && <section className="grid items-start gap-5 xl:grid-cols-[minmax(0,1.35fr)_minmax(320px,0.8fr)]">
        <div className="space-y-4">
          <label className="grid gap-1.5 text-xs font-bold uppercase tracking-wide text-slate-600">Choose a period
            <select className={fieldClass} value={selectedRequisitionId} onChange={(event) => setSelectedRequisitionId(event.target.value)}>
              {requisitions.map((req) => <option key={req.requisition_id} value={req.requisition_id}>{req.period_key} · {req.frequency} · {readableStatus(req.status)}</option>)}
            </select>
          </label>

          {selectedRequisition && <article className="overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-sm">
            <div className="flex flex-wrap items-start justify-between gap-3 border-b border-slate-100 bg-slate-50/70 p-5">
              <div>
                <h2 className="text-lg font-bold text-slate-950">{selectedRequisition.period_key} · {selectedRequisition.frequency} list</h2>
                <p className="mt-1 text-sm text-slate-600">Status: <span className="font-semibold capitalize">{readableStatus(selectedRequisition.status)}</span></p>
              </div>
              {selectedRequisition.status === "open" && <button type="button" className={buttonPrimary} onClick={() => void post({ action: "submit_for_approval", requisitionId: selectedRequisition.requisition_id })} disabled={saving || selectedRequisition.lines.length === 0}>Submit for approval</button>}
              {selectedRequisition.status === "rejected" && <button type="button" className={buttonSecondary} onClick={() => void post({ action: "reopen", requisitionId: selectedRequisition.requisition_id })} disabled={saving}>Reopen to edit</button>}
            </div>

            {selectedRequisition.decision_note && <p className="border-b border-amber-100 bg-amber-50 px-5 py-3 text-sm text-amber-900"><strong>Reviewer note:</strong> {selectedRequisition.decision_note}</p>}

            <div className="p-5">
              <h3 className="font-bold text-slate-950">Expected recurring items</h3>
              <div className="mt-3 space-y-2">
                {recurringLines.map((line) => <div key={line.requisition_line_id} className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-slate-100 p-3">
                  <div><p className="font-semibold text-slate-900">{line.item?.product_name ?? "Catalogue item"}</p><p className="text-xs capitalize text-slate-500">{line.item?.team} · {line.source}</p></div>
                  <span className="rounded-lg bg-violet-50 px-3 py-1.5 text-sm font-bold text-violet-900">{line.quantity} {line.unit}</span>
                </div>)}
                {recurringLines.length === 0 && <p className="rounded-xl bg-slate-50 p-4 text-sm text-slate-500">There are no recurring items on this requisition.</p>}
              </div>

              <h3 className="mt-6 font-bold text-slate-950">One-off requests</h3>
              <div className="mt-3 space-y-2">
                {oneOffLines.map((line) => <div key={line.requisition_line_id} className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-slate-100 p-3">
                  <div><p className="font-semibold text-slate-900">{line.item?.product_name ?? "Catalogue item"}</p><p className="text-xs capitalize text-slate-500">{line.item?.team} · {readableStatus(line.line_status)}</p></div>
                  {selectedRequisition.status === "open" && line.line_status === "pending_approval" ? <div className="flex items-center gap-2">
                    <input className="h-10 w-24 rounded-lg border border-slate-300 px-2 text-sm text-slate-900" aria-label={`Quantity for ${line.item?.product_name ?? "item"}`} type="number" min="1" step="1" value={oneOffDrafts[line.requisition_line_id] ?? String(line.quantity)} onChange={(event) => setOneOffDrafts((drafts) => ({ ...drafts, [line.requisition_line_id]: event.target.value }))} />
                    <span className="text-xs text-slate-500">{line.unit}</span>
                    <button type="button" className="text-xs font-bold text-violet-800" disabled={saving || !Number.isSafeInteger(Number(oneOffDrafts[line.requisition_line_id])) || Number(oneOffDrafts[line.requisition_line_id]) <= 0} onClick={() => void post({ action: "update_one_off", requisitionId: selectedRequisition.requisition_id, lineId: line.requisition_line_id, quantity: Number(oneOffDrafts[line.requisition_line_id]) })}>Save</button>
                    <button type="button" className="text-xs font-bold text-rose-700" disabled={saving} onClick={() => void post({ action: "remove_one_off", requisitionId: selectedRequisition.requisition_id, lineId: line.requisition_line_id })}>Remove</button>
                  </div> : <span className="rounded-lg bg-amber-50 px-3 py-1.5 text-sm font-bold text-amber-900">{line.quantity} {line.unit}</span>}
                </div>)}
                {oneOffLines.length === 0 && <p className="rounded-xl bg-slate-50 p-4 text-sm text-slate-500">No one-off items requested.</p>}
              </div>
            </div>
          </article>}
        </div>

        <aside className="rounded-2xl border border-violet-200 bg-white p-5 shadow-sm sm:p-6">
          <p className="text-xs font-bold uppercase tracking-[0.15em] text-violet-800">Request an extra item</p>
          <h2 className="mt-1 text-xl font-bold text-slate-950">One-off addition</h2>
          <p className="mt-2 text-sm leading-6 text-slate-600">This item is for the selected period only. Once the requisition is approved, it joins the purchasing list for this nest.</p>
          <div className="mt-5 space-y-4">
            <label className="grid gap-1.5 text-xs font-bold uppercase tracking-wide text-slate-600">Item
              <select className={fieldClass} value={selectedItemId} onChange={(event) => setSelectedItemId(event.target.value)} disabled={selectedRequisition?.status !== "open"}>
                <option value="">Choose an item from your team catalogue</option>
                {itemOptions.map((item) => <option key={item.item_id} value={item.item_id}>{item.product_name}{item.item_code ? ` · ${item.item_code}` : ""} · {item.team}</option>)}
              </select>
            </label>
            <label className="grid gap-1.5 text-xs font-bold uppercase tracking-wide text-slate-600">Quantity
              <input className={fieldClass} type="number" min="1" step="1" value={quantity} onChange={(event) => setQuantity(event.target.value)} disabled={selectedRequisition?.status !== "open"} />
            </label>
            <button type="button" className={`${buttonPrimary} w-full`} disabled={saving || !selectedRequisition || selectedRequisition.status !== "open" || !selectedItemId || !Number.isSafeInteger(Number(quantity)) || Number(quantity) <= 0} onClick={() => {
              if (!selectedRequisition) return;
              void post({ action: "request_one_off", requisitionId: selectedRequisition.requisition_id, itemId: selectedItemId, quantity: Number(quantity) });
              setSelectedItemId("");
              setQuantity("1");
            }}>{saving ? "Adding…" : "Add one-off request"}</button>
            {selectedRequisition?.status !== "open" && <p className="text-xs text-slate-500">One-off requests are available while the nest review is open.</p>}
          </div>
        </aside>
      </section>}
    </div>
  );
}
