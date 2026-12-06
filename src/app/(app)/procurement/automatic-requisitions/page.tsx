"use client";

import { useCallback, useEffect, useMemo, useState } from "react";

type Cadence = "monthly" | "quarterly";
type Nest = { nest_id: number; nest_key: string | null; nest_name: string; country: string | null };
type Item = { item_id: string; item_code: string | null; product_name: string; team: string; unit: string; unit_cost: number | string | null; currency_code: string | null; country: string };
type Line = { requisition_line_id?: string; item_id: string; quantity: number; unit: string; source?: "recurring" | "one_off"; line_status?: string; item: Item | null };
type Template = { template_id: string; nest_id: number; frequency: Cadence; is_active: boolean; updated_at: string; lines: Line[]; nest: Nest | null };
type Requisition = { requisition_id: string; nest_id: number; frequency: Cadence; period_key: string; status: string; currency_code: string; decision_note: string | null; purchase_request_id: string | null; lines: Line[]; nest: Nest | null };
type Data = { countries: string[]; nests: Nest[]; items: Item[]; templates: Template[]; requisitions: Requisition[]; permissions: { canManageTemplates: boolean; canReview: boolean; canPurchase: boolean; canRequestOneOff: boolean } };
type DraftLine = { itemId: string; quantity: number };

const inputClass = "h-11 w-full rounded-xl border border-slate-300 bg-white px-3 text-sm text-slate-950 outline-none transition focus:border-violet-500 focus:ring-4 focus:ring-violet-100";
const buttonPrimary = "inline-flex items-center justify-center rounded-xl bg-violet-800 px-4 py-2.5 text-sm font-bold text-white shadow-sm transition hover:bg-violet-900 disabled:cursor-not-allowed disabled:opacity-50";
const buttonSecondary = "inline-flex items-center justify-center rounded-xl border border-slate-300 bg-white px-4 py-2.5 text-sm font-bold text-slate-700 transition hover:border-violet-300 hover:bg-violet-50 hover:text-violet-900 disabled:opacity-50";

function nestLabel(nest: Nest | null) {
  if (!nest) return "Nest";
  const match = nest.nest_key?.trim().match(/^([a-z]+)[-_\s]?(\d+)$/i);
  const code = match ? `${match[1]}-${match[2]}`.toUpperCase() : nest.nest_key?.toUpperCase();
  return `${code || `Nest ${nest.nest_id}`} · ${nest.nest_name}`;
}

function cadenceLabel(value: string) {
  return value === "quarterly" ? "Quarterly" : "Monthly";
}

function statusLabel(value: string) {
  return value.replaceAll("_", " ");
}

export default function AutomaticRequisitionsPage() {
  const [data, setData] = useState<Data | null>(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [country, setCountry] = useState("");
  const [nestId, setNestId] = useState("");
  const [frequency, setFrequency] = useState<Cadence>("monthly");
  const [draft, setDraft] = useState<{ key: string; isActive: boolean; lines: DraftLine[] } | null>(null);
  const [selectedItemId, setSelectedItemId] = useState("");
  const [reviewNote, setReviewNote] = useState<Record<string, string>>({});

  const load = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      const response = await fetch("/api/automatic-requisitions", { cache: "no-store" });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error ?? "Unable to load automatic requisitions.");
      const next = result as Data;
      setData(next);
      setCountry((current) => current && next.countries.includes(current) ? current : next.countries[0] ?? "");
      const firstNest = next.nests[0];
      setNestId((current) => current && next.nests.some((nest) => String(nest.nest_id) === current) ? current : firstNest ? String(firstNest.nest_id) : "");
    } catch (loadError) {
      setError(loadError instanceof Error ? loadError.message : "Unable to load automatic requisitions.");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    const timer = window.setTimeout(() => { void load(); }, 0);
    return () => window.clearTimeout(timer);
  }, [load]);

  const nests = useMemo(() => (data?.nests ?? []).filter((nest) => !country || nest.country === country), [data, country]);
  const selectedNest = nests.find((nest) => String(nest.nest_id) === nestId) ?? null;
  const template = data?.templates.find((row) => row.nest_id === Number(nestId) && row.frequency === frequency) ?? null;
  const draftKey = `${nestId}:${frequency}`;
  const draftLines = draft?.key === draftKey
    ? draft.lines
    : (template?.lines ?? []).map((line) => ({ itemId: line.item_id, quantity: Number(line.quantity) }));
  const isActive = draft?.key === draftKey ? draft.isActive : template?.is_active ?? true;
  const catalog = useMemo(() => (data?.items ?? []).filter((item) => item.country === selectedNest?.country), [data, selectedNest]);
  const shownRequisitions = useMemo(() => (data?.requisitions ?? []).filter((row) => !country || row.nest?.country === country), [data, country]);

  function updateDraft(update: (current: DraftLine[]) => DraftLine[]) {
    setDraft((current) => ({
      key: draftKey,
      isActive: current?.key === draftKey ? current.isActive : template?.is_active ?? true,
      lines: update(current?.key === draftKey ? current.lines : draftLines),
    }));
  }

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
      setNotice("Automatic requisitions updated.");
      if (body.action === "save_template") setDraft(null);
      await load();
    } catch (postError) {
      setError(postError instanceof Error ? postError.message : "The requisition could not be updated.");
    } finally {
      setSaving(false);
    }
  }

  function addDraftItem() {
    const item = catalog.find((row) => row.item_id === selectedItemId);
    if (!item) return;
    if (draftLines.some((line) => line.itemId === item.item_id)) {
      setNotice(`${item.product_name} is already in this recurring list.`);
      return;
    }
    updateDraft((lines) => [...lines, { itemId: item.item_id, quantity: 1 }]);
    setSelectedItemId("");
  }

  async function saveTemplate() {
    if (!nestId || draftLines.length === 0) {
      setError("Choose a nest and add at least one recurring item.");
      return;
    }
    await post({ action: "save_template", nestId, frequency, isActive, lines: draftLines });
  }

  async function decide(requisitionId: string, decision: "approve" | "reject") {
    await post({ action: "decide", requisitionId, decision, note: reviewNote[requisitionId] ?? "" });
  }

  if (loading && !data) {
    return <div className="mx-auto max-w-7xl rounded-2xl border border-slate-200 bg-white p-8 text-sm text-slate-500">Loading recurring requisitions…</div>;
  }

  return (
    <div className="mx-auto max-w-7xl space-y-6 pb-10">
      <header className="overflow-hidden rounded-3xl bg-gradient-to-br from-violet-950 via-violet-900 to-indigo-900 p-6 text-white shadow-xl sm:p-8">
        <p className="text-xs font-bold uppercase tracking-[0.18em] text-violet-200">Procurement workspace</p>
        <h1 className="mt-2 text-3xl font-bold tracking-tight sm:text-4xl">Automatic requisitions</h1>
        <p className="mt-3 max-w-3xl text-sm leading-6 text-violet-100 sm:text-base">
          Maintain each nest’s monthly and quarterly standing item lists, review requests from nests, and send approved requisitions into the existing purchasing and receipt flow.
        </p>
      </header>

      {(error || notice) && <div role={error ? "alert" : "status"} className={`rounded-xl border px-4 py-3 text-sm font-medium ${error ? "border-rose-200 bg-rose-50 text-rose-800" : "border-violet-200 bg-violet-50 text-violet-900"}`}>{error || notice}</div>}

      <section className="grid gap-4 rounded-2xl border border-slate-200 bg-white p-5 shadow-sm md:grid-cols-2">
        <label className="grid gap-1.5 text-xs font-bold uppercase tracking-wide text-slate-600">Country
          <select className={inputClass} value={country} onChange={(event) => {
            const nextCountry = event.target.value;
            setCountry(nextCountry);
            const nextNest = data?.nests.find((nest) => nest.country === nextCountry);
            setNestId(nextNest ? String(nextNest.nest_id) : "");
          }}>
            {(data?.countries ?? []).map((value) => <option key={value} value={value}>{value}</option>)}
          </select>
        </label>
        <label className="grid gap-1.5 text-xs font-bold uppercase tracking-wide text-slate-600">Nest
          <select className={inputClass} value={nestId} onChange={(event) => setNestId(event.target.value)}>
            {nests.map((nest) => <option key={nest.nest_id} value={String(nest.nest_id)}>{nestLabel(nest)}</option>)}
          </select>
        </label>
      </section>

      {data?.permissions.canManageTemplates && (
        <section className="rounded-2xl border border-violet-200 bg-white p-5 shadow-sm sm:p-6">
          <div className="flex flex-wrap items-start justify-between gap-4">
            <div>
              <p className="text-xs font-bold uppercase tracking-[0.15em] text-violet-800">Standing list</p>
              <h2 className="mt-1 text-xl font-bold text-slate-950">Build the nest’s recurring items</h2>
              <p className="mt-1 text-sm text-slate-600">Monthly lists generate each month. Quarterly lists generate once at the start of each quarter.</p>
            </div>
            <span className={`rounded-full px-3 py-1.5 text-xs font-bold ${template?.is_active ? "bg-emerald-50 text-emerald-800" : "bg-slate-100 text-slate-600"}`}>
              {template ? (template.is_active ? "Active list" : "Paused") : "New list"}
            </span>
          </div>

          <div className="mt-5 grid gap-4 sm:grid-cols-2">
            <label className="grid gap-1.5 text-xs font-bold uppercase tracking-wide text-slate-600">Frequency
              <select className={inputClass} value={frequency} onChange={(event) => setFrequency(event.target.value as Cadence)}>
                <option value="monthly">Monthly</option>
                <option value="quarterly">Quarterly</option>
              </select>
            </label>
            <label className="flex items-center gap-3 self-end rounded-xl border border-slate-200 px-3 py-3 text-sm font-semibold text-slate-700">
              <input type="checkbox" className="h-4 w-4 accent-violet-800" checked={isActive} onChange={(event) => setDraft({ key: draftKey, isActive: event.target.checked, lines: draftLines })} />
              Generate this list automatically
            </label>
            <div className="flex items-end gap-2">
              <select className={inputClass} aria-label="Select catalogue item" value={selectedItemId} onChange={(event) => setSelectedItemId(event.target.value)}>
                <option value="">Add an item from the catalogue</option>
                {catalog.map((item) => <option key={item.item_id} value={item.item_id}>{item.product_name}{item.item_code ? ` · ${item.item_code}` : ""}</option>)}
              </select>
              <button type="button" className={buttonSecondary} onClick={addDraftItem} disabled={!selectedItemId}>Add</button>
            </div>
          </div>

          <div className="mt-5 overflow-x-auto rounded-xl border border-slate-200">
            <table className="min-w-full divide-y divide-slate-200 text-left text-sm">
              <thead className="bg-slate-50 text-xs uppercase tracking-wide text-slate-500"><tr><th className="px-4 py-3">Item</th><th className="px-4 py-3">Team</th><th className="px-4 py-3">Unit</th><th className="px-4 py-3">Quantity each cycle</th><th className="px-4 py-3"> </th></tr></thead>
              <tbody className="divide-y divide-slate-100">
                {draftLines.map((line) => {
                  const item = catalog.find((row) => row.item_id === line.itemId);
                  if (!item) return null;
                  return <tr key={line.itemId}>
                    <td className="px-4 py-3 font-semibold text-slate-900">{item.product_name}<span className="ml-2 text-xs font-normal text-slate-500">{item.item_code}</span></td>
                    <td className="px-4 py-3 text-slate-600 capitalize">{item.team}</td>
                    <td className="px-4 py-3 text-slate-600">{item.unit}</td>
                    <td className="w-44 px-4 py-3"><input className={inputClass} type="number" min="1" step="1" value={line.quantity} onChange={(event) => updateDraft((rows) => rows.map((row) => row.itemId === line.itemId ? { ...row, quantity: Number(event.target.value) } : row))} /></td>
                    <td className="px-4 py-3 text-right"><button type="button" className="text-sm font-bold text-rose-700 hover:text-rose-900" onClick={() => updateDraft((rows) => rows.filter((row) => row.itemId !== line.itemId))}>Remove</button></td>
                  </tr>;
                })}
                {draftLines.length === 0 && <tr><td colSpan={5} className="px-4 py-10 text-center text-sm text-slate-500">No items in this recurring list yet.</td></tr>}
              </tbody>
            </table>
          </div>
          <div className="mt-4 flex flex-wrap items-center justify-between gap-3">
            <p className="text-xs text-slate-500">A generated requisition is created for this nest and period. It remains separate from future periods unless this template is changed.</p>
            <button type="button" className={buttonPrimary} onClick={() => void saveTemplate()} disabled={saving || draftLines.length === 0}>{saving ? "Saving…" : "Save recurring list"}</button>
          </div>
        </section>
      )}

      <section className="space-y-4">
        <div className="flex flex-wrap items-end justify-between gap-3">
          <div>
            <p className="text-xs font-bold uppercase tracking-[0.15em] text-violet-800">Period requisitions</p>
            <h2 className="mt-1 text-xl font-bold text-slate-950">Review, approve, and purchase</h2>
          </div>
          <button type="button" className={buttonSecondary} onClick={() => void load()} disabled={loading}>Refresh</button>
        </div>
        {shownRequisitions.length === 0 && <div className="rounded-2xl border border-dashed border-slate-300 bg-white p-8 text-center text-sm text-slate-500">No generated requisitions are available for this country yet. Active lists generate automatically at the start of their period.</div>}
        <div className="grid gap-4">
          {shownRequisitions.map((requisition) => (
            <article key={requisition.requisition_id} className="overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-sm">
              <div className="flex flex-wrap items-start justify-between gap-4 border-b border-slate-100 bg-slate-50/70 p-5">
                <div>
                  <div className="flex flex-wrap items-center gap-2">
                    <h3 className="font-bold text-slate-950">{nestLabel(requisition.nest)} · {requisition.period_key}</h3>
                    <span className="rounded-full bg-violet-100 px-2.5 py-1 text-[11px] font-bold uppercase text-violet-900">{cadenceLabel(requisition.frequency)}</span>
                    <span className="rounded-full bg-slate-200 px-2.5 py-1 text-[11px] font-bold capitalize text-slate-700">{statusLabel(requisition.status)}</span>
                  </div>
                  <p className="mt-1 text-xs text-slate-500">{requisition.lines.length} item lines · {requisition.currency_code}{requisition.purchase_request_id ? ` · Purchase ${requisition.purchase_request_id}` : ""}</p>
                </div>
                <div className="flex flex-wrap gap-2">
                  {data?.permissions.canReview && requisition.status === "pending_approval" && <>
                    <button className={buttonSecondary} type="button" onClick={() => void decide(requisition.requisition_id, "reject")} disabled={saving}>Return for changes</button>
                    <button className={buttonPrimary} type="button" onClick={() => void decide(requisition.requisition_id, "approve")} disabled={saving}>Approve requisition</button>
                  </>}
                  {data?.permissions.canPurchase && requisition.status === "approved" && <button className={buttonPrimary} type="button" onClick={() => void post({ action: "mark_purchased", requisitionId: requisition.requisition_id })} disabled={saving}>Submit purchased items to nest</button>}
                  {data?.permissions.canManageTemplates && requisition.status === "rejected" && <button className={buttonSecondary} type="button" onClick={() => void post({ action: "reopen", requisitionId: requisition.requisition_id })} disabled={saving}>Reopen for edits</button>}
                </div>
              </div>
              {requisition.decision_note && <p className="border-b border-amber-100 bg-amber-50 px-5 py-3 text-sm text-amber-900"><strong>Review note:</strong> {requisition.decision_note}</p>}
              {data?.permissions.canReview && requisition.status === "pending_approval" && <div className="border-b border-slate-100 px-5 py-3"><label className="grid gap-1 text-xs font-semibold text-slate-600">Review note<textarea className="min-h-20 rounded-xl border border-slate-300 p-3 text-sm text-slate-900 outline-none focus:border-violet-500 focus:ring-4 focus:ring-violet-100" value={reviewNote[requisition.requisition_id] ?? ""} onChange={(event) => setReviewNote((notes) => ({ ...notes, [requisition.requisition_id]: event.target.value }))} placeholder="Required if returning the requisition for changes" /></label></div>}
              <div className="overflow-x-auto">
                <table className="min-w-full divide-y divide-slate-100 text-left text-sm"><thead className="text-xs uppercase tracking-wide text-slate-500"><tr><th className="px-5 py-3">Item</th><th className="px-5 py-3">Team</th><th className="px-5 py-3">Quantity</th><th className="px-5 py-3">Source</th><th className="px-5 py-3">Line state</th></tr></thead><tbody className="divide-y divide-slate-100">
                  {requisition.lines.map((line) => <tr key={line.requisition_line_id}>
                    <td className="px-5 py-3 font-semibold text-slate-900">{line.item?.product_name ?? "Inactive catalogue item"}<span className="ml-2 text-xs font-normal text-slate-500">{line.item?.item_code}</span></td>
                    <td className="px-5 py-3 capitalize text-slate-600">{line.item?.team ?? "—"}</td>
                    <td className="px-5 py-3 text-slate-700">{line.quantity} {line.unit}</td>
                    <td className="px-5 py-3 text-slate-600">{line.source === "one_off" ? "One-off request" : "Recurring list"}</td>
                    <td className="px-5 py-3"><span className={`rounded-full px-2 py-1 text-xs font-semibold ${line.line_status === "pending_approval" ? "bg-amber-100 text-amber-900" : line.line_status === "rejected" ? "bg-rose-100 text-rose-900" : "bg-emerald-50 text-emerald-800"}`}>{statusLabel(line.line_status ?? "included")}</span></td>
                  </tr>)}
                  {requisition.lines.length === 0 && <tr><td colSpan={5} className="px-5 py-8 text-center text-slate-500">There are no item lines in this requisition.</td></tr>}
                </tbody></table>
              </div>
            </article>
          ))}
        </div>
      </section>
    </div>
  );
}
