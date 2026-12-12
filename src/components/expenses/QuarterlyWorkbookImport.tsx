"use client";

import { useMemo, useState } from "react";

type Nest = { id: string | number; code?: string; name: string };
type OpenCycle = { cycleId: string; label: string; currencyCode: string; fiscalYear: number; quarter: number };
type PreviewRow = {
  sourceRow: number;
  sourceSheet: string;
  department: string;
  spendType: string;
  glCode: string;
  lineType: string;
  description: string;
  unit: string;
  quantity: number | null;
  unitCost: number | null;
  amount: number | null;
  itemId: string | null;
  itemName: string | null;
  itemCode: string;
  team: string | null;
  isPurchase: boolean;
  isOrderable: boolean;
  warnings: string[];
};
type CatalogItem = { item_id: string; item_code: string | null; product_name: string; team: string; unit: string; unit_cost: number | string | null };
type Preview = {
  error?: string;
  alreadyImported?: boolean;
  source: { fileName: string; fileHash: string; period: string; sheet: string; summarySheet: string | null };
  currencyCode: string;
  rows: PreviewRow[];
  items: CatalogItem[];
  lineMappings: Record<string, string>;
  allocations: Array<{ key: string; name: string; quarterlyAmount: number; monthlyAmounts: number[]; spendType: string; glCode: string }>;
  reconciliation: Array<{ spendType: string; detailTotal: number; summaryTotal: number | null; variance: number | null; status: string; sourceSheet: string | null }>;
  warnings: string[];
  canImport: boolean;
};

const inputClass = "w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900";

export function QuarterlyWorkbookImport({
  cycles,
  nests,
  currencyCode,
  initialNestId,
  onImported,
}: {
  cycles: OpenCycle[];
  nests: Nest[];
  currencyCode: string;
  initialNestId: string;
  onImported: () => void;
}) {
  const [cycleId, setCycleId] = useState("");
  const nestId = initialNestId;
  const [file, setFile] = useState<File | null>(null);
  const [preview, setPreview] = useState<Preview | null>(null);
  const [mapping, setMapping] = useState<Record<string, string>>({});
  const [months, setMonths] = useState<Record<string, number[]>>({});
  const [acknowledge, setAcknowledge] = useState(false);
  const [monthlySplitConfirmed, setMonthlySplitConfirmed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");

  const usableNests = useMemo(() => nests.filter((nest) => nest.id !== ""), [nests]);
  const selectedNest = usableNests.find((nest) => String(nest.id) === nestId);
  const selectedCycle = cycles.find((cycle) => cycle.cycleId === cycleId);
  const selectedCurrency = selectedCycle?.currencyCode || currencyCode;
  const monthLabels = selectedCycle ? [0, 1, 2].map((offset) => {
    const month = new Date(Date.UTC(selectedCycle.fiscalYear, (selectedCycle.quarter - 1) * 3 + offset, 1));
    return new Intl.DateTimeFormat(undefined, { month: "long", year: "numeric", timeZone: "UTC" }).format(month);
  }) : [];

  async function request(mode: "preview" | "import") {
    if (!file || !nestId || !cycleId) {
      setError("Choose an open quarter, nest, and Excel workbook first.");
      return;
    }
    setBusy(true);
    setError("");
    setMessage("");
    try {
      const body = new FormData();
      body.set("mode", mode);
      body.set("cycleId", cycleId);
      body.set("nestId", nestId);
      body.set("workbook", file);
      body.set("lineMappings", JSON.stringify(mapping));
      body.set("monthOverrides", JSON.stringify(months));
      body.set("acknowledgeReconciliation", String(acknowledge));
      const response = await fetch("/api/expenses/workbook-import", { method: "POST", body, cache: "no-store" });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error ?? "Workbook processing failed.");
      if (mode === "preview") {
        setPreview(result as Preview);
        setMapping(result.lineMappings ?? {});
        setMonths(Object.fromEntries((result.allocations ?? []).map((row: Preview["allocations"][number]) => [row.key, row.monthlyAmounts])));
        setAcknowledge(false);
        setMonthlySplitConfirmed(false);
        setMessage("Workbook preview is ready. Review mappings, monthly split and reconciliation before importing.");
      } else {
        setMessage(`Imported ${result.lineCount} detail rows and ${result.allocationCount} allocation categories. Purchase lines will remain out of stock until receipt.`);
        setPreview(null);
        setFile(null);
        onImported();
      }
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Workbook processing failed.");
    } finally {
      setBusy(false);
    }
  }

  const hasReconciliationExceptions = Boolean(preview && (preview.reconciliation.some((row) => row.status !== "matched") || preview.rows.some((row) => !row.glCode || !row.spendType || row.amount === null)));
  const hasMissingItemMappings = Boolean(preview?.rows.some((row) => row.isOrderable && !mapping[String(row.sourceRow)] && !row.itemId));
  const monthlyTotalsValid = Boolean(preview?.allocations.every((allocation) => {
    const values = months[allocation.key] ?? allocation.monthlyAmounts;
    return values.length === 3 && values.every((value) => Number.isFinite(Number(value)) && Number(value) >= 0) &&
      Math.abs(values.reduce((sum, value) => sum + Number(value), 0) - allocation.quarterlyAmount) < 0.011;
  }));

  return (
    <section className="rounded-2xl border border-violet-200 bg-white p-5 shadow-sm">
      <div className="mb-4">
        <p className="text-xs font-bold uppercase tracking-[0.14em] text-violet-800">Consolidated workbook</p>
        <h2 className="mt-1 text-lg font-bold text-slate-950">Import quarterly plan and nest purchase lines</h2>
        <p className="mt-1 text-sm leading-6 text-slate-600">Upload the approved consolidated workbook here. Once imported, its quarterly categories and nest purchase lines become available to the expense workspace and Procurement flow.</p>
      </div>
      <div className="grid gap-3 md:grid-cols-[minmax(12rem,0.7fr)_minmax(12rem,0.7fr)_minmax(16rem,1fr)_auto] md:items-end">
        <label className="grid gap-1 text-xs font-semibold text-slate-700">Open quarter
          <select className={inputClass} value={cycleId} onChange={(event) => { setCycleId(event.target.value); setPreview(null); }}>
            <option value="">Select an open quarter</option>
            {cycles.map((cycle) => <option key={cycle.cycleId} value={cycle.cycleId}>{cycle.label}</option>)}
          </select>
        </label>
        <div className="grid gap-1 text-xs font-semibold text-slate-700">Nest destination
          <div className="flex min-h-10 items-center rounded-lg border border-slate-200 bg-slate-50 px-3 text-sm font-medium text-slate-800">{selectedNest ? `${selectedNest.code ? `${selectedNest.code} · ` : ""}${selectedNest.name}` : "Select a nest on the Procurement dashboard"}</div>
        </div>
        <label className="grid gap-1 text-xs font-semibold text-slate-700">Excel workbook (.xlsx)
          <input className={inputClass} type="file" accept=".xlsx,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" onChange={(event) => { setFile(event.target.files?.[0] ?? null); setPreview(null); }} />
        </label>
        <button type="button" disabled={busy || !file || !nestId || !cycleId} onClick={() => void request("preview")} className="rounded-lg bg-violet-800 px-4 py-2.5 text-sm font-bold text-white disabled:cursor-not-allowed disabled:opacity-50">{busy ? "Processing…" : "Validate and preview"}</button>
      </div>
      <p className="mt-2 text-xs text-slate-500">Expected currency: {selectedCurrency}. Only a single approved workbook can be imported per nest and quarter; identical reuploads are detected.</p>
      {error && <p role="alert" className="mt-4 rounded-lg border border-rose-200 bg-rose-50 p-3 text-sm text-rose-800">{error}</p>}
      {message && <p role="status" className="mt-4 rounded-lg border border-emerald-200 bg-emerald-50 p-3 text-sm text-emerald-900">{message}</p>}
      {preview && <div className="mt-5 space-y-5">
        <div className="flex flex-wrap gap-x-6 gap-y-2 rounded-xl bg-slate-50 p-3 text-sm"><span><b>Period:</b> {preview.source.period}</span><span><b>Detail tab:</b> {preview.source.sheet}</span><span><b>Currency:</b> {preview.currencyCode}</span><span><b>Rows:</b> {preview.rows.length}</span><span><b>Quarter total:</b> {new Intl.NumberFormat(undefined, { style: "currency", currency: preview.currencyCode }).format(preview.rows.reduce((sum, row) => sum + Number(row.amount ?? 0), 0))}</span></div>
        {preview.warnings.length > 0 && <ul className="list-disc space-y-1 rounded-xl border border-amber-200 bg-amber-50 p-4 pl-8 text-sm text-amber-950">{preview.warnings.map((warning, index) => <li key={index}>{warning}</li>)}</ul>}
        <div>
          <h3 className="mb-2 font-bold text-slate-900">Detail rows and item mapping</h3>
          <div className="max-h-[26rem] overflow-auto rounded-xl border border-slate-200">
            <table className="min-w-[900px] w-full text-left text-xs">
              <thead className="sticky top-0 bg-slate-100 text-slate-700"><tr>{["Source", "Spend type / GL", "Description", "Qty / unit", "Amount", "Mapped stock item"].map((label) => <th className="px-3 py-2" key={label}>{label}</th>)}</tr></thead>
              <tbody>{preview.rows.map((row) => <tr className="border-t border-slate-100" key={`${row.sourceSheet}-${row.sourceRow}`}>
                <td className="px-3 py-2">{row.sourceSheet} · {row.sourceRow}</td><td className="px-3 py-2">{row.spendType || "Unclassified"}<br/><span className="text-slate-500">{row.glCode || "Missing GL"} · {row.lineType || "Type missing"} · {row.department || "No department"}</span></td><td className="max-w-72 px-3 py-2">{row.description}<br/>{row.warnings.map((warning) => <span className="block text-amber-800" key={warning}>{warning}</span>)}</td><td className="px-3 py-2">{row.quantity ?? "—"} {row.unit}</td><td className="px-3 py-2">{row.amount === null ? "—" : new Intl.NumberFormat(undefined, { style: "currency", currency: preview.currencyCode }).format(row.amount)}</td><td className="px-3 py-2">{row.isOrderable ? <select className="min-w-64 rounded border border-slate-300 p-2" value={mapping[String(row.sourceRow)] ?? row.itemId ?? ""} onChange={(event) => setMapping((current) => ({ ...current, [String(row.sourceRow)]: event.target.value }))}><option value="">Select active catalog item</option>{preview.items.map((item) => <option key={item.item_id} value={item.item_id}>{item.item_code ? `${item.item_code} · ` : ""}{item.product_name} ({item.team})</option>)}</select> : <span className="text-slate-500">{row.isPurchase ? "Zero quantity · not queued" : "Not a stock purchase"}</span>}</td>
              </tr>)}</tbody>
            </table>
          </div>
        </div>
        <div>
          <h3 className="mb-2 font-bold text-slate-900">Monthly allocation splits <span className="font-normal text-slate-500">({preview.currencyCode})</span></h3>
          <p className="mb-2 text-xs text-slate-600">Monthly values must add up to each workbook category total. Update the split to match the source plan.</p>
          <div className="space-y-2">{preview.allocations.map((allocation) => { const total = (months[allocation.key] ?? allocation.monthlyAmounts).reduce((sum, value) => sum + Number(value), 0); const inBalance = Math.abs(total - allocation.quarterlyAmount) < 0.011; return <div key={allocation.key} className="grid gap-2 rounded-xl bg-slate-50 p-3 md:grid-cols-[minmax(12rem,1fr)_repeat(3,minmax(7rem,0.55fr))_auto] md:items-end"><div><p className="text-sm font-semibold text-slate-900">{allocation.name}</p><p className="text-xs text-slate-500">Quarter: {new Intl.NumberFormat(undefined, { style: "currency", currency: preview.currencyCode }).format(allocation.quarterlyAmount)}</p></div>{(months[allocation.key] ?? allocation.monthlyAmounts).map((value, index) => <label className="grid gap-1 text-xs text-slate-600" key={index}>{monthLabels[index] ?? `Month ${index + 1}`}<input className={inputClass} type="number" min="0" step="0.01" value={value} onChange={(event) => setMonths((current) => ({ ...current, [allocation.key]: (current[allocation.key] ?? allocation.monthlyAmounts).map((amount, i) => i === index ? Number(event.target.value) : amount) }))}/></label>)}<span className={`text-xs font-bold ${inBalance ? "text-emerald-700" : "text-rose-700"}`}>Sum: {total.toFixed(2)}</span></div>; })}</div>
          <label className="mt-3 flex gap-2 text-sm text-slate-700"><input type="checkbox" checked={monthlySplitConfirmed} onChange={(event) => setMonthlySplitConfirmed(event.target.checked)} /><span>I reviewed these three monthly allocations. The source workbook provides quarter totals only, so the monthly values above must be confirmed against the approved plan.</span></label>
        </div>
        <div>
          <h3 className="mb-2 font-bold text-slate-900">Summary reconciliation</h3>
          <div className="overflow-x-auto rounded-xl border border-slate-200"><table className="w-full min-w-[550px] text-left text-sm"><thead className="bg-slate-100 text-slate-600"><tr><th className="p-2">Spend type</th><th className="p-2">Detail total</th><th className="p-2">Summary total</th><th className="p-2">Variance</th><th className="p-2">Result</th></tr></thead><tbody>{preview.reconciliation.map((row) => <tr key={row.spendType} className="border-t"><td className="p-2">{row.spendType}</td><td className="p-2">{row.detailTotal.toFixed(2)}</td><td className="p-2">{row.summaryTotal?.toFixed(2) ?? "Not mapped"}</td><td className="p-2">{row.variance?.toFixed(2) ?? "—"}</td><td className="p-2 font-semibold">{row.status}</td></tr>)}</tbody></table></div>
          {hasReconciliationExceptions && <label className="mt-3 flex gap-2 text-sm text-slate-700"><input type="checkbox" checked={acknowledge} onChange={(event) => setAcknowledge(event.target.checked)} /><span>I reviewed these reconciliation exceptions and want them recorded with this import.</span></label>}
        </div>
        <div className="flex flex-wrap items-center justify-between gap-3 border-t border-slate-200 pt-4"><p className="text-xs text-slate-600">Purchase lines are added to the nest’s Procurement queue only. Stock changes after the nest confirms receipt.</p><button type="button" disabled={busy || hasMissingItemMappings || !monthlyTotalsValid || !monthlySplitConfirmed || (hasReconciliationExceptions && !acknowledge) || !preview.canImport} onClick={() => void request("import")} className="rounded-lg bg-emerald-700 px-4 py-2.5 text-sm font-bold text-white disabled:cursor-not-allowed disabled:opacity-50">{busy ? "Importing…" : "Import approved workbook"}</button></div>
      </div>}
    </section>
  );
}
