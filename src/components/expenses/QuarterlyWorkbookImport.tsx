"use client";

import { useState } from "react";

type CatalogItem = {
  item_id: string;
  item_code: string | null;
  product_name: string;
  team: string;
  unit: string;
  unit_cost: number | string | null;
};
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
  warnings: string[];
};
type NestPreview = {
  nestId: number;
  nestCode: string;
  nestName: string;
  country: string;
  cycleId: string;
  cycleLabel: string;
  cycleStatus: string;
  currencyCode: string;
  sourceSheet: string;
  rows: PreviewRow[];
  items: CatalogItem[];
  allocations: Array<{ key: string; name: string; quarterlyAmount: number; monthlyAmounts: number[]; spendType: string; glCode: string }>;
  reconciliation: Array<{ spendType: string; detailTotal: number; summaryTotal: number | null; variance: number | null; status: string; sourceSheet: string | null }>;
  warnings: string[];
  missingMappings: number[];
  canImport: boolean;
};
type Preview = {
  source: { fileName: string; fileHash: string; period: string; periodSource: string | null; periodWarnings: string[]; summarySheet: string | null };
  nestCount: number;
  totalLines: number;
  plannedTotalsByCurrency: Record<string, number>;
  nests: NestPreview[];
  canImport: boolean;
  error?: string;
};
type QuarterSetup = {
  period: string;
  isPastQuarter: boolean;
  missingCycles: string[];
  openCycleIds: Record<string, string>;
};

const inputClass = "w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900";
const money = (amount: number, currency: string) => new Intl.NumberFormat(undefined, { style: "currency", currency, minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(amount);
const lineKey = (nestId: number, row: number) => `${nestId}:${row}`;
const monthKey = (nestId: number, key: string) => `${nestId}::${key}`;

function selectedMapping(row: PreviewRow, override?: string) {
  return override ?? row.itemId ?? (row.isPurchase ? "" : "non_stock");
}

function monthsFor(nest: NestPreview) {
  const quarter = Number(nest.cycleLabel.match(/Q([1-4])/)?.[1] ?? 1);
  const year = Number(nest.cycleLabel.match(/20\d{2}/)?.[0] ?? new Date().getFullYear());
  return [0, 1, 2].map((offset) => new Intl.DateTimeFormat(undefined, { month: "long", year: "numeric", timeZone: "UTC" }).format(new Date(Date.UTC(year, (quarter - 1) * 3 + offset, 1))));
}

export function QuarterlyWorkbookImport({ onImported }: { onImported: () => void }) {
  const [file, setFile] = useState<File | null>(null);
  const [preview, setPreview] = useState<Preview | null>(null);
  const [mapping, setMapping] = useState<Record<string, string>>({});
  const [months, setMonths] = useState<Record<string, number[]>>({});
  const [acknowledge, setAcknowledge] = useState(false);
  const [monthlySplitConfirmed, setMonthlySplitConfirmed] = useState(false);
  const [applyHistorical, setApplyHistorical] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const [quarterSetup, setQuarterSetup] = useState<QuarterSetup | null>(null);
  const [existingHistorical, setExistingHistorical] = useState<{ period: string; nestCount: number } | null>(null);

  async function request(mode: "preview" | "import" | "historical") {
    if (!file) {
      setError("Choose the consolidated Excel workbook first.");
      return;
    }
    setBusy(true);
    setError("");
    setMessage("");
    setQuarterSetup(null);
    if (mode !== "historical") setExistingHistorical(null);
    try {
      const body = new FormData();
      body.set("mode", mode);
      body.set("workbook", file);
      body.set("lineMappings", JSON.stringify(mapping));
      body.set("monthOverrides", JSON.stringify(months));
      body.set("acknowledgeReconciliation", String(acknowledge));
      body.set("monthlySplitConfirmed", String(monthlySplitConfirmed));
      body.set("applyHistorical", String(applyHistorical));
      const response = await fetch("/api/expenses/workbook-import", { method: "POST", body, cache: "no-store" });
      const result = await response.json();
      if (!response.ok) {
        if (mode === "preview" && result.existingHistorical) {
          setExistingHistorical(result.existingHistorical);
          setApplyHistorical(false);
          return;
        }
        if (mode === "preview" && response.status === 409 && result.period) {
          const missingCycles = Array.isArray(result.missingCycles) ? result.missingCycles.map(String) : [];
          const openCycleIds = result.openPastQuarterCycleIds && typeof result.openPastQuarterCycleIds === "object"
            ? Object.fromEntries(Object.entries(result.openPastQuarterCycleIds).map(([country, cycleId]) => [country, String(cycleId)]))
            : {};
          if (missingCycles.length || Object.keys(openCycleIds).length) {
            const periodMatch = String(result.period).match(/^(20\d{2})-Q([1-4])$/);
            const isPastQuarter = periodMatch
              ? Date.UTC(Number(periodMatch[1]), Number(periodMatch[2]) * 3, 1) <= Date.now()
              : false;
            setQuarterSetup({ period: String(result.period), isPastQuarter, missingCycles, openCycleIds });
          }
        }
        throw new Error(result.error ?? "Workbook processing failed.");
      }
      if (mode === "historical") {
        setMessage(`Historical spend applied for ${result.existingHistorical.nestCount} nests. Stock receipts posted: ${result.historical.posted}. Stock lines needing review: ${result.historical.needsReview}.`);
        setExistingHistorical(null);
        setApplyHistorical(false);
        onImported();
      } else if (mode === "preview") {
        const next = result as Preview;
        setPreview(next);
        setMapping({});
        setMonths(Object.fromEntries(next.nests.flatMap((nest) => nest.allocations.map((allocation) => [monthKey(nest.nestId, allocation.key), allocation.monthlyAmounts]))));
        setAcknowledge(false);
        setMonthlySplitConfirmed(false);
        setApplyHistorical(false);
        setMessage(`Preview ready: ${next.nestCount} nests and ${next.totalLines} detail rows were recognized.`);
      } else {
        const historicalResult = result.historical
          ? ` Historical receipts posted: ${result.historical.posted}. Stock lines needing review: ${result.historical.needsReview}.`
          : "";
        setMessage(`Imported ${result.lineCount} detail rows for ${result.nestCount} nests.${historicalResult} Open-quarter stock updates when the nest confirms receipt.`);
        setPreview(null);
        setFile(null);
        setMapping({});
        setMonths({});
        onImported();
      }
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Workbook processing failed.");
    } finally {
      setBusy(false);
    }
  }

  async function prepareQuarterWorkspaces() {
    if (!quarterSetup) return;
    const periodMatch = quarterSetup.period.match(/^(20\d{2})-Q([1-4])$/);
    if (!periodMatch) {
      setError("The workbook period could not be used to create its quarter workspaces.");
      return;
    }

    const fiscalYear = Number(periodMatch[1]);
    const quarter = Number(periodMatch[2]);
    const isPastQuarter = Date.UTC(fiscalYear, quarter * 3, 1) <= Date.now();
    const currencyByCountry: Record<string, string> = { GH: "GHS", RW: "RWF", NG: "NGN", CI: "XOF", KE: "KES" };
    const sendQuarterAction = async (values: Record<string, unknown>) => {
      const response = await fetch("/api/expenses/quarterly", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(values),
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error ?? "Unable to prepare the quarterly workspace.");
      return result;
    };

    setBusy(true);
    setError("");
    setMessage("");
    try {
      for (const [country, cycleId] of Object.entries(quarterSetup.openCycleIds)) {
        await sendQuarterAction({ action: "set_cycle_status", country, cycleId, status: "closed" });
      }

      for (const country of quarterSetup.missingCycles) {
        const currencyCode = currencyByCountry[country];
        if (!currencyCode) throw new Error(`No currency is configured for ${country}.`);
        const created = await fetch("/api/expenses/quarterly", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ action: "create_cycle", country, fiscalYear, quarter, currencyCode }),
        });
        const result = await created.json();
        if (!created.ok) {
          if (created.status === 409) continue;
          throw new Error(result.error ?? `Unable to create the ${country} quarter.`);
        }

        const cycleId = String(result.cycle?.cycle_id ?? "");
        if (!cycleId) throw new Error(`The ${country} quarter was created without returning its ID.`);
        let status = String(result.cycle?.status ?? "open");
        if (status === "draft") {
          await sendQuarterAction({ action: "set_cycle_status", country, cycleId, status: "open" });
          status = "open";
        }
        if (isPastQuarter && status === "open") {
          await sendQuarterAction({ action: "set_cycle_status", country, cycleId, status: "closed" });
        } else if (!isPastQuarter && status !== "open") {
          throw new Error(`${country} quarter was created with status ${status}; open it before importing a live plan.`);
        }
      }

      setQuarterSetup(null);
      await request("preview");
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Unable to prepare the quarterly workspace.");
    } finally {
      setBusy(false);
    }
  }

  const hasExceptions = Boolean(preview && (preview.source.periodWarnings.length > 0 || preview.nests.some((nest) => nest.reconciliation.some((row) => row.status !== "matched") || nest.rows.some((row) => !row.glCode || !row.spendType || row.amount === null))));
  const missingMappingCount = preview?.nests.reduce((total, nest) => total + (nest.cycleStatus === "open" ? nest.rows.filter((row) => Number(row.quantity) > 0 && selectedMapping(row, mapping[lineKey(nest.nestId, row.sourceRow)]) === "").length : 0), 0) ?? 0;
  const hasMissingMappings = missingMappingCount > 0;
  const hasHistoricalQuarters = preview?.nests.some((nest) => nest.cycleStatus !== "open");
  const monthlyTotalsValid = Boolean(preview?.nests.every((nest) => nest.allocations.every((allocation) => {
    const values = months[monthKey(nest.nestId, allocation.key)] ?? allocation.monthlyAmounts;
    return values.length === 3 && values.every((value) => Number.isFinite(Number(value)) && Number(value) >= 0) && Math.abs(values.reduce((sum, value) => sum + Number(value), 0) - allocation.quarterlyAmount) < 0.011;
  })));
  const canSubmitImport = Boolean(preview && preview.nestCount > 0 && preview.totalLines > 0 && !hasMissingMappings && monthlyTotalsValid && monthlySplitConfirmed && (!hasExceptions || acknowledge));
  return (
    <section className="rounded-2xl border border-violet-200 bg-white p-5 shadow-sm">
      <div className="mb-4">
        <p className="text-xs font-bold uppercase tracking-[0.14em] text-violet-800">Consolidated workbook · one upload</p>
        <h2 className="mt-1 text-lg font-bold text-slate-950">Import Africa quarterly plans</h2>
        <p className="mt-1 max-w-4xl text-sm leading-6 text-slate-600">Upload the entire approved workbook once. The main financial summary sets the quarter for every nest. Nest tab labels are checked and any stale quarter labels are flagged for review; the approved main-sheet quarter is applied consistently.</p>
      </div>
      <div className="grid gap-3 md:grid-cols-[minmax(16rem,1fr)_auto] md:items-end">
        <label className="grid gap-1 text-xs font-semibold text-slate-700">Consolidated Excel workbook (.xlsx)
          <input className={inputClass} type="file" accept=".xlsx,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" onChange={(event) => { setFile(event.target.files?.[0] ?? null); setPreview(null); setMapping({}); setMonths({}); setQuarterSetup(null); setExistingHistorical(null); setApplyHistorical(false); }} />
        </label>
        <button type="button" disabled={busy || !file} onClick={() => void request("preview")} className="rounded-lg bg-violet-800 px-4 py-2.5 text-sm font-bold text-white disabled:cursor-not-allowed disabled:opacity-50">{busy ? "Processing…" : "Validate all nest tabs"}</button>
      </div>
      {existingHistorical && (
        <div className="mt-3 space-y-3 rounded-xl border border-amber-200 bg-amber-50 p-4 text-sm text-slate-800">
          <p>The {existingHistorical.period} workbook is already imported. Apply its saved costs and receipts for {existingHistorical.nestCount} eligible nests.</p>
          <label className="flex gap-2">
            <input type="checkbox" checked={applyHistorical} onChange={(event) => setApplyHistorical(event.target.checked)} />
            <span>I confirm the historical purchases were received and the unposted quantities are missing from nest stock.</span>
          </label>
          <button type="button" disabled={!applyHistorical || busy} onClick={() => void request("historical")}
            className="rounded-lg bg-violet-800 px-4 py-2 font-semibold text-white disabled:opacity-50">
            {busy ? "Applying…" : "Apply saved workbook as purchased and received"}
          </button>
        </div>
      )}
      <p className="mt-2 text-xs text-slate-500">Create the matching quarterly expense workspaces first. The workbook attaches each nest to its country’s quarter for the period shown above. Open quarters feed allocations into Activities &amp; Expenses; closed or approved quarters are historical-only. The uploader needs Procurement or Business Ops access in every represented country.</p>
      {error && <p role="alert" className="mt-4 rounded-lg border border-rose-200 bg-rose-50 p-3 text-sm text-rose-800">{error}</p>}
      {quarterSetup && <div className="mt-4 rounded-xl border border-violet-200 bg-violet-50 p-4 text-sm text-violet-950"><p className="font-bold">Prepare quarterly expense workspaces for {quarterSetup.period}</p><p className="mt-1">{quarterSetup.missingCycles.length ? `Create missing country quarters: ${quarterSetup.missingCycles.join(", ")}.` : `Close the ended quarters in ${Object.keys(quarterSetup.openCycleIds).join(", ")} for historical-only use.`} {quarterSetup.isPastQuarter && "Ended quarters will be closed so no new activities or purchases can be recorded."}</p><button type="button" disabled={busy} onClick={() => void prepareQuarterWorkspaces()} className="mt-3 rounded-lg bg-violet-800 px-4 py-2.5 text-sm font-bold text-white disabled:cursor-not-allowed disabled:opacity-50">{busy ? "Preparing quarters…" : "Prepare quarters and continue"}</button></div>}
      {message && <p role="status" className="mt-4 rounded-lg border border-emerald-200 bg-emerald-50 p-3 text-sm text-emerald-900">{message}</p>}
      {preview && <div className="mt-5 space-y-5">
        <div className="flex flex-wrap gap-x-6 gap-y-2 rounded-xl bg-slate-50 p-3 text-sm"><span><b>File:</b> {preview.source.fileName}</span><span><b>Period:</b> {preview.source.period}</span><span><b>Period source:</b> {preview.source.periodSource ?? "Not identified"}</span><span><b>Nests:</b> {preview.nestCount}</span><span><b>Detail rows:</b> {preview.totalLines}</span><span><b>Planned totals:</b> {Object.entries(preview.plannedTotalsByCurrency).map(([currency, amount]) => `${money(amount, currency)}`).join(" · ")}</span><span><b>Summary:</b> {preview.source.summarySheet ?? "Not found"}</span></div>
        {preview.source.periodWarnings.length > 0 && <div role="status" className="rounded-xl border border-amber-300 bg-amber-50 p-4 text-sm text-amber-950"><p className="font-bold">Nest tab quarter labels differ from the consolidated quarter.</p><p className="mt-1">The app will use {preview.source.period} from {preview.source.periodSource} for every nest. Review the affected tabs below and acknowledge this exception before importing.</p><ul className="mt-2 list-disc space-y-1 pl-5">{preview.source.periodWarnings.map((warning) => <li key={warning}>{warning}</li>)}</ul></div>}
        {preview.nests.map((nest) => {
          const isHistorical = nest.cycleStatus !== "open";
          const unmappedCount = nest.rows.filter((row) =>
            Number(row.quantity) > 0 && selectedMapping(row, mapping[lineKey(nest.nestId, row.sourceRow)]) === "",
          ).length;
          const mappingCount = isHistorical ? 0 : unmappedCount;
          const historicalUnmappedCount = isHistorical ? unmappedCount : 0;
          const nestTotal = nest.rows.reduce((sum, row) => sum + Number(row.amount ?? 0), 0);
          const labels = monthsFor(nest);
          return <details key={nest.nestId} className="overflow-hidden rounded-xl border border-slate-200 bg-white" open={preview.nests.length <= 3}>
            <summary className="flex cursor-pointer list-none flex-wrap items-center gap-3 bg-slate-50 px-4 py-3"><span className="min-w-40 flex-1"><strong className="text-slate-950">{nest.nestCode} · {nest.nestName}</strong><span className="ml-2 text-xs text-slate-500">Workbook tab {nest.sourceSheet} → {nest.nestCode} · {nest.country} · {nest.cycleLabel} · {nest.cycleStatus.replaceAll("_", " ")} · {nest.rows.length} rows</span></span><span className="text-sm font-bold text-slate-900">{money(nestTotal, nest.currencyCode)}</span><span className={`rounded-full px-2.5 py-1 text-xs font-bold ${mappingCount ? "bg-amber-100 text-amber-900" : isHistorical ? "bg-slate-200 text-slate-700" : "bg-emerald-100 text-emerald-800"}`}>{mappingCount ? `${mappingCount} item mappings needed` : isHistorical ? (historicalUnmappedCount ? `Historical · ${historicalUnmappedCount} mappings optional` : "Historical plan") : "Mapped"}</span></summary>
            <div className="space-y-5 border-t p-4">
              {nest.warnings.length > 0 && <ul className="list-disc space-y-1 rounded-lg border border-amber-200 bg-amber-50 p-3 pl-7 text-xs text-amber-950">{nest.warnings.map((warning) => <li key={warning}>{warning}</li>)}</ul>}
              <div>
                <h3 className="mb-2 text-sm font-bold text-slate-900">Source detail rows and item mapping</h3>
                <div className="max-h-[24rem] overflow-auto rounded-lg border border-slate-200">
                  <table className="min-w-[900px] w-full text-left text-xs">
                    <thead className="sticky top-0 bg-slate-100 text-slate-700">
                      <tr>{["Source tab/row", "Spend type / GL / department", "Description", "Quantity", "Amount", "Stock item or expense"].map((label) => (
                        <th className="px-3 py-2" key={label}>{label}</th>
                      ))}</tr>
                    </thead>
                    <tbody>{nest.rows.map((row) => {
                      const key = lineKey(nest.nestId, row.sourceRow);
                      return (
                        <tr className="border-t border-slate-100" key={key}>
                          <td className="px-3 py-2">{row.sourceSheet} · {row.sourceRow}</td>
                          <td className="px-3 py-2">
                            {row.spendType}<br />
                            <span className="text-slate-500">{row.glCode || "Missing GL"} · {row.lineType} · {row.department || "No department"}</span>
                          </td>
                          <td className="max-w-72 px-3 py-2">
                            {row.description}
                            {row.warnings.map((warning) => <span className="block text-amber-800" key={warning}>{warning}</span>)}
                          </td>
                          <td className="px-3 py-2">{row.quantity ?? "—"} {row.unit}</td>
                          <td className="px-3 py-2">{row.amount === null ? "—" : money(row.amount, nest.currencyCode)}</td>
                          <td className="px-3 py-2">
                            <select className="min-w-64 rounded border border-slate-300 p-2"
                              aria-label={`Stock item or expense for ${row.description}, row ${row.sourceRow}`}
                              value={selectedMapping(row, mapping[key])}
                              onChange={(event) => setMapping((current) => ({ ...current, [key]: event.target.value }))}>
                              <option value="">Stock item · needs mapping</option>
                              <option value="non_stock">Service, activity or other non-stock cost</option>
                              {nest.items.map((item) => (
                                <option key={item.item_id} value={item.item_id}>
                                  {item.item_code ? `${item.item_code} · ` : ""}{item.product_name} ({item.team})
                                </option>
                              ))}
                            </select>
                          </td>
                        </tr>
                      );
                    })}</tbody>
                  </table>
                </div>
              </div>
              <div>
                <h3 className="mb-1 text-sm font-bold text-slate-900">Monthly allocations · {nest.currencyCode}</h3>
                <p className="mb-2 text-xs text-slate-600">Monthly amounts must add up to each category’s quarter total. The source workbook gives quarter totals only.</p>
                <div className="space-y-2">{nest.allocations.map((allocation) => { const key = monthKey(nest.nestId, allocation.key); const values = months[key] ?? allocation.monthlyAmounts; const total = values.reduce((sum, value) => sum + Number(value), 0); const balanced = Math.abs(total - allocation.quarterlyAmount) < 0.011; return <div key={key} className="grid gap-2 rounded-lg bg-slate-50 p-3 md:grid-cols-[minmax(12rem,1fr)_repeat(3,minmax(7rem,0.55fr))_auto] md:items-end"><div><p className="text-sm font-semibold text-slate-900">{allocation.name}</p><p className="text-xs text-slate-500">Quarter: {money(allocation.quarterlyAmount, nest.currencyCode)}</p></div>{values.map((value, index) => <label className="grid gap-1 text-xs text-slate-600" key={index}>{labels[index]}<input className={inputClass} type="number" min="0" step="0.01" value={value} onChange={(event) => setMonths((current) => ({ ...current, [key]: (current[key] ?? allocation.monthlyAmounts).map((amount, i) => i === index ? Number(event.target.value) : amount) }))}/></label>)}<span className={`text-xs font-bold ${balanced ? "text-emerald-700" : "text-rose-700"}`}>Sum: {total.toFixed(2)}</span></div>; })}</div>
              </div>
              <div><h3 className="mb-2 text-sm font-bold text-slate-900">Summary reconciliation</h3><div className="overflow-x-auto rounded-lg border border-slate-200"><table className="w-full min-w-[520px] text-left text-xs"><thead className="bg-slate-100 text-slate-600"><tr><th className="p-2">Spend type</th><th className="p-2">Detail</th><th className="p-2">Summary</th><th className="p-2">Variance</th><th className="p-2">Result</th></tr></thead><tbody>{nest.reconciliation.map((row) => <tr key={row.spendType} className="border-t"><td className="p-2">{row.spendType}</td><td className="p-2">{money(row.detailTotal, nest.currencyCode)}</td><td className="p-2">{row.summaryTotal === null ? "Not mapped" : money(row.summaryTotal, nest.currencyCode)}</td><td className="p-2">{row.variance === null ? "—" : money(row.variance, nest.currencyCode)}</td><td className="p-2 font-semibold">{row.status}</td></tr>)}</tbody></table></div></div>
            </div>
          </details>;
        })}
        {hasExceptions && <label className="flex gap-2 rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm text-slate-800"><input type="checkbox" checked={acknowledge} onChange={(event) => setAcknowledge(event.target.checked)} /><span>I reviewed the quarter-label, source-row and reconciliation exceptions across these nests and want them recorded with the import.</span></label>}
        <label className="flex gap-2 rounded-lg border border-violet-200 bg-violet-50 p-3 text-sm text-slate-800"><input type="checkbox" checked={monthlySplitConfirmed} onChange={(event) => setMonthlySplitConfirmed(event.target.checked)} /><span>I reviewed the monthly allocation values for all nests. The workbook has quarter totals only; monthly values must match the approved plan.</span></label>
        {hasMissingMappings && <p role="status" className="rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm text-amber-900">Map the {missingMappingCount} remaining positive-quantity purchase line(s) to active catalog items. Open each nest card and choose an item in the Stock item column.</p>}
        {hasHistoricalQuarters && (
          <label className="flex gap-2 rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm text-slate-800">
            <input type="checkbox" checked={applyHistorical} onChange={(event) => setApplyHistorical(event.target.checked)} />
            <span><strong>Import closed and approved quarters as purchased and received.</strong>{" "}
              This reports the workbook as historical spend and adds eligible quantities to current nest stock. Select it when these receipts are missing from stock. Unmapped items and invalid quantities need review.</span>
          </label>
        )}
        {!monthlyTotalsValid && <p role="status" className="rounded-lg border border-rose-200 bg-rose-50 p-3 text-sm text-rose-800">One or more monthly category splits do not add up to the quarter allocation shown. Correct the red sums before importing.</p>}
        <div className="flex flex-wrap items-center justify-between gap-3 border-t border-slate-200 pt-4"><p className="text-xs text-slate-600">This creates nest-specific quarter plans from one workbook. For open quarters, stock updates after the nest acknowledges receipt.</p><button type="button" disabled={busy || !canSubmitImport} onClick={() => void request("import")} className="rounded-lg bg-emerald-700 px-4 py-2.5 text-sm font-bold text-white disabled:cursor-not-allowed disabled:opacity-50">{busy ? "Importing all nests…" : `Import for ${preview.nestCount} nests`}</button></div>
      </div>}
    </section>
  );
}
