"use client";

import { useEffect, useRef, useState } from "react";
import type { AppTeam } from "@/lib/auth/get-user-context";
import {
  getStockStatus, leadTeamLabels, stockStatuses, summarizeStock,
  type LeadInventoryItem, type LeadInventoryMovement, type StockStatus,
} from "@/lib/lead/inventory";
import styles from "./LeadInventory.module.css";

const itemsPerPage = 40;
const cardClass = "min-w-0 rounded-xl border border-violet-100 bg-white shadow-sm";
const buttonClass = "rounded-lg border border-violet-200 bg-white px-2.5 py-1.5 text-xs font-semibold text-violet-950 hover:bg-violet-50 focus-visible:outline-2 focus-visible:outline-violet-600 disabled:cursor-not-allowed disabled:opacity-45";
const fieldClass = "min-h-9 min-w-0 rounded-lg border border-violet-200 bg-white px-2.5 text-sm text-slate-800 focus-visible:outline-2 focus-visible:outline-violet-600";
const alertRank: Record<StockStatus, number> = { out: 0, low: 1, ok: 2, untracked: 3 };
const stockFilters = [
  { value: "all", label: "All items" },
  { value: "attention", label: "Needs attention" },
  { value: "out", label: "Out of stock" },
  { value: "untracked", label: "Not tracked" },
] as const;

type StockFilter = (typeof stockFilters)[number]["value"];
type TeamFilter = AppTeam | "all";
type Sort = "attention" | "name" | "updated";
type Icon = "stock" | "attention" | "out" | "untracked" | AppTeam;

const teamTones: Record<AppTeam, string> = {
  flight: "bg-violet-100 text-violet-900",
  fulfilment: "bg-blue-100 text-blue-900",
  facilities: "bg-emerald-100 text-emerald-900",
};

function InventoryIcon({ name }: { name: Icon }) {
  const paths: Record<Icon, React.ReactNode> = {
    stock: <path d="m3 7 9-4 9 4-9 4zm0 0v10l9 4 9-4V7m-9 4v10M8 5l9 4" />,
    attention: <path d="M12 3 2 20h20zM12 10v4m0 3h.01" />,
    out: <><circle cx="12" cy="12" r="8" /><path d="m6.4 6.4 11.2 11.2" /></>,
    untracked: <><rect x="4" y="5" width="16" height="14" rx="2" /><path d="M8 12h8" /></>,
    flight: <path d="m3 12 18-8-8 17-2-7zM11 14l10-10" />,
    fulfilment: <path d="m3 7 9-4 9 4-9 4zm0 0v10l9 4 9-4V7m-9 4v10M8 5l9 4" />,
    facilities: <path d="M14 6a5 5 0 0 0-6 6l-5 5a2.2 2.2 0 0 0 3 3l5-5a5 5 0 0 0 6-6l-3 3-2-2z" />,
  };
  return (
    <svg aria-hidden="true" viewBox="0 0 24 24" className="size-4" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round">
      {paths[name]}
    </svg>
  );
}

function formatQuantity(quantity: number | null, unit?: string | null) {
  if (quantity === null) return "—";
  return [quantity.toLocaleString(), unit].filter(Boolean).join(" ");
}

function formatDate(value: string | null) {
  if (!value) return "Unavailable";
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? "Unavailable" : new Intl.DateTimeFormat(undefined, {
    dateStyle: "medium", timeStyle: "short",
  }).format(date);
}

function StockBadge({ item }: { item: LeadInventoryItem }) {
  const { label, pill } = stockStatuses[getStockStatus(item)];
  return <span className={`inline-block rounded-full px-2 py-1 text-xs font-semibold whitespace-nowrap ${pill}`}>{label}</span>;
}

function MovementHistory({ nestId, itemId, checkedAt }: { nestId: string; itemId: string; checkedAt: string | null }) {
  const [result, setResult] = useState<{ movements: LeadInventoryMovement[] } | { error: string } | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    async function load() {
      try {
        const params = new URLSearchParams({ nestId, itemId });
        const response = await fetch(`/api/lead/dashboard?${params}`, { cache: "no-store", signal: controller.signal });
        const data = await response.json();
        if (!response.ok) throw new Error(data.error || "Unable to load movement history.");
        if (!controller.signal.aborted) setResult({ movements: data.movements });
      } catch (error) {
        if (!controller.signal.aborted) {
          setResult({ error: error instanceof Error ? error.message : "Unable to load movement history." });
        }
      }
    }
    void load();
    return () => controller.abort();
  }, [nestId, itemId, checkedAt]);

  return (
    <div className="mt-4 border-t border-violet-100 pt-3">
      <h3 className="text-sm font-bold">Recent movements</h3>
      {!result ? (
        <p role="status" className="mt-2 text-xs text-slate-600">Loading movements…</p>
      ) : "error" in result ? (
        <p role="status" className="mt-2 text-xs text-slate-600">{result.error}</p>
      ) : result.movements.length === 0 ? (
        <p className="mt-2 text-xs text-slate-600">No movement records available for this item.</p>
      ) : (
        <ul className="mt-2 max-h-56 divide-y divide-violet-100 overflow-y-auto">
          {result.movements.map((movement, index) => (
            <li key={`${movement.createdAt}-${index}`} className="flex items-start justify-between gap-2 py-2 text-xs">
              <div className="min-w-0">
                <p className="font-semibold text-slate-800 capitalize">{movement.type.replaceAll("_", " ")}</p>
                {movement.reference && <p className="mt-0.5 wrap-anywhere text-slate-600">{movement.reference}</p>}
              </div>
              <div className="shrink-0 text-right">
                <p className="font-bold tabular-nums">{movement.quantity > 0 ? "+" : ""}{formatQuantity(movement.quantity, movement.unit)}</p>
                <p className="mt-0.5 text-slate-600">{formatDate(movement.createdAt)}</p>
              </div>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function ItemDetails({ item, nestId, checkedAt, detailsRef }: {
  item: LeadInventoryItem;
  nestId: string;
  checkedAt: string | null;
  detailsRef: React.RefObject<HTMLElement | null>;
}) {
  const unit = item.stockUnit ?? item.uom;
  const deficit = item.stockQuantity !== null && item.minimumQuantity !== null
    ? item.minimumQuantity - item.stockQuantity
    : 0;
  const fields = [
    ["Item code", item.code || "Unavailable"],
    ["Team", leadTeamLabels[item.team]],
    ["Category", item.category || "Unassigned"],
    ["Location", item.storageLocation || "Unavailable"],
    ["Stock updated", formatDate(item.stockUpdatedAt)],
  ];

  return (
    <section ref={detailsRef} tabIndex={-1} aria-labelledby="inventory-details-title" className={`${cardClass} ${styles.itemDetails} scroll-mt-4 p-3.5 focus-visible:outline-2 focus-visible:outline-violet-700`}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 id="inventory-details-title" className="text-sm font-bold text-violet-950">Item details</h2>
        <StockBadge item={item} />
      </div>
      <p className="mt-1.5 text-lg leading-tight font-extrabold tracking-tight wrap-anywhere">{item.name}</p>
      <p className="mt-1 text-xs text-slate-600">{[item.code, leadTeamLabels[item.team]].filter(Boolean).join(" · ")}</p>
      <dl className="mt-3 grid grid-cols-2 gap-2 rounded-lg border border-violet-100 bg-violet-50/70 p-2.5">
        <div><dt className="text-xs text-slate-600">On hand</dt><dd className="mt-0.5 text-base font-extrabold wrap-anywhere tabular-nums">{formatQuantity(item.stockQuantity, unit)}</dd></div>
        <div><dt className="text-xs text-slate-600">Minimum</dt><dd className="mt-0.5 text-base font-extrabold wrap-anywhere tabular-nums">{formatQuantity(item.minimumQuantity, unit)}</dd></div>
        {deficit > 0 && <div className="col-span-2 text-xs font-medium text-amber-950"><dt className="sr-only">Stock shortage</dt><dd>{formatQuantity(deficit, unit)} below minimum</dd></div>}
        {item.stockQuantity === null && <div className="col-span-2 text-xs text-slate-600"><dt className="sr-only">Balance status</dt><dd>No stock balance recorded.</dd></div>}
      </dl>
      <dl className="mt-3 space-y-1.5 text-xs">
        {fields.map(([label, value]) => (
          <div key={label} className="flex justify-between gap-2">
            <dt className="shrink-0 text-slate-600">{label}</dt>
            <dd className="text-right font-semibold wrap-anywhere text-slate-800">{value}</dd>
          </div>
        ))}
      </dl>
      <MovementHistory key={`${nestId}:${item.id}`} nestId={nestId} itemId={item.id} checkedAt={checkedAt} />
    </section>
  );
}

export function LeadInventory({
  items, teams, nestId, checkedAt, refreshing, onRefresh,
}: {
  items: LeadInventoryItem[];
  teams: AppTeam[];
  nestId: string;
  checkedAt: string | null;
  refreshing: boolean;
  onRefresh: () => void;
}) {
  const [team, setTeam] = useState<TeamFilter>("all");
  const [stockFilter, setStockFilter] = useState<StockFilter>("all");
  const [category, setCategory] = useState("");
  const [search, setSearch] = useState("");
  const [sort, setSort] = useState<Sort>("attention");
  const [page, setPage] = useState(1);
  const [selectedId, setSelectedId] = useState("");
  const inventoryRef = useRef<HTMLDivElement>(null);
  const detailsRef = useRef<HTMLElement>(null);

  const counts = summarizeStock(items);
  const teamItems = team === "all" ? items : items.filter((item) => item.team === team);
  const categories = [...new Set(teamItems.map((item) => item.category || "Unassigned"))].sort();
  const query = search.trim().toLowerCase();
  const filtered = teamItems.filter((item) => {
    const status = getStockStatus(item);
    return (!category || category === (item.category || "Unassigned")) &&
      (stockFilter === "all" || stockFilter === status || stockFilter === "attention" && (status === "out" || status === "low")) &&
      (!query || [item.name, item.code, item.category ?? "Unassigned", leadTeamLabels[item.team], item.uom, item.storageLocation]
        .some((value) => value?.toLowerCase().includes(query)));
  }).sort((a, b) => {
    if (sort === "attention") {
      const rank = alertRank[getStockStatus(a)] - alertRank[getStockStatus(b)];
      if (rank) return rank;
    }
    if (sort === "updated") {
      const recency = (b.stockUpdatedAt ?? "").localeCompare(a.stockUpdatedAt ?? "");
      if (recency) return recency;
    }
    return a.name.localeCompare(b.name) || a.id.localeCompare(b.id);
  });

  const pageCount = Math.max(1, Math.ceil(filtered.length / itemsPerPage));
  const currentPage = Math.min(page, pageCount);
  const start = (currentPage - 1) * itemsPerPage;
  const rows = filtered.slice(start, start + itemsPerPage);
  const selected = filtered.find((item) => item.id === selectedId) ?? rows[0];

  const metrics = [
    { value: "all", label: "Catalog items", count: items.length, icon: "stock", tone: "bg-violet-100 text-violet-900" },
    { value: "attention", label: "Need attention", count: counts.out + counts.low, icon: "attention", tone: "bg-amber-100 text-amber-950" },
    { value: "out", label: "Out of stock", count: counts.out, icon: "out", tone: "bg-rose-100 text-rose-950" },
    { value: "untracked", label: "Not tracked", count: counts.untracked, icon: "untracked", tone: "bg-slate-100 text-slate-700" },
  ] as const;

  function selectTeam(next: TeamFilter) {
    setTeam(next === team ? "all" : next);
    setCategory("");
    setPage(1);
  }

  function selectItem(id: string) {
    setSelectedId(id);
    if ((inventoryRef.current?.clientWidth ?? 0) < 864) {
      requestAnimationFrame(() => {
        detailsRef.current?.scrollIntoView({ block: "nearest" });
        detailsRef.current?.focus({ preventScroll: true });
      });
    }
  }

  return (
    <div ref={inventoryRef} className={styles.inventory}>
      <section aria-label="Nest stock summary" className="mb-5 grid grid-cols-2 gap-2 md:grid-cols-4">
        {metrics.map((metric) => (
          <button key={metric.value} type="button" aria-pressed={stockFilter === metric.value && team === "all"}
            className={`${cardClass} flex min-h-16 items-center gap-2.5 px-2.5 py-2 text-left hover:border-violet-300 hover:bg-violet-50/50 focus-visible:outline-2 focus-visible:outline-violet-700 sm:px-3.5`}
            onClick={() => { setTeam("all"); setSearch(""); setCategory(""); setStockFilter(metric.value); setPage(1); }}>
            <span className={`grid size-8 shrink-0 place-items-center rounded-lg ${metric.tone}`}><InventoryIcon name={metric.icon} /></span>
            <span><strong className="block text-xl leading-none font-extrabold tabular-nums">{metric.count.toLocaleString()}</strong><span className="mt-1 block text-xs text-slate-600">{metric.label}</span></span>
          </button>
        ))}
      </section>

      <section aria-labelledby="inventory-team-title" className="mb-5">
        <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
          <h2 id="inventory-team-title" className="text-xl font-bold tracking-tight">Stock by team</h2>
          {team !== "all" && <button type="button" onClick={() => selectTeam("all")} className={buttonClass}>Show all teams</button>}
        </div>
        <div className="grid gap-2 sm:grid-cols-3">
          {teams.map((name) => {
            const teamCatalog = items.filter((item) => item.team === name);
            const tally = summarizeStock(teamCatalog);
            return (
              <button key={name} type="button" aria-pressed={team === name} onClick={() => selectTeam(name)}
                className={`${cardClass} grid gap-2 px-3 py-2.5 text-left hover:border-violet-300 focus-visible:outline-2 focus-visible:outline-violet-700 ${team === name ? "border-violet-300 bg-violet-50 ring-1 ring-violet-200" : ""}`}>
                <span className="flex flex-wrap items-center gap-2">
                  <span className={`grid size-7 shrink-0 place-items-center rounded-lg ${teamTones[name]}`}><InventoryIcon name={name} /></span>
                  <strong className="text-sm">{leadTeamLabels[name]}</strong>
                  <span className="ml-auto text-xs text-slate-600">{teamCatalog.length} catalog items</span>
                </span>
                <span className="flex h-1.5 overflow-hidden rounded-full bg-slate-100" aria-hidden="true">
                  {(["ok", "low", "out", "untracked"] as const).map((status) => tally[status] > 0 && (
                    <span key={status} className={stockStatuses[status].bar} style={{ width: `${tally[status] / teamCatalog.length * 100}%` }} />
                  ))}
                </span>
                <span className="flex flex-wrap items-center justify-between gap-1 text-xs text-slate-600">
                  <span>{teamCatalog.length - tally.untracked} tracked</span><span className="font-semibold text-amber-950">{tally.low + tally.out} need attention</span>
                </span>
              </button>
            );
          })}
        </div>
      </section>

      <div className={styles.catalogLayout}>
        <section aria-labelledby="inventory-catalog-title" className={cardClass}>
          <div className="flex flex-wrap items-start justify-between gap-2 px-3.5 pt-3.5 pb-2">
            <div><h2 id="inventory-catalog-title" className="text-lg font-bold tracking-tight">Inventory catalog</h2><p className="text-xs text-slate-600">{team === "all" ? "All assigned teams" : leadTeamLabels[team]}</p></div>
            <div className="flex flex-wrap items-center gap-2">
              <p aria-live="polite" className="rounded-lg bg-violet-50 px-2 py-1 text-xs font-semibold text-violet-950">{filtered.length.toLocaleString()} {filtered.length === 1 ? "item" : "items"}</p>
              <button
                type="button"
                disabled={refreshing}
                className={`${buttonClass} inline-flex min-h-9 items-center gap-1.5`}
                onClick={() => {
                  if (selected) setSelectedId(selected.id);
                  onRefresh();
                }}
              >
                <svg aria-hidden="true" viewBox="0 0 24 24" className={`size-4 ${refreshing ? "motion-safe:animate-spin" : ""}`} fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round">
                  <path d="M20 7v5h-5M4 17v-5h5m-4.2-3A7.5 7.5 0 0 1 17.5 6L20 9m-16 6 2.5 3a7.5 7.5 0 0 0 12.7-3" />
                </svg>
                {refreshing ? "Refreshing…" : "Refresh stock"}
              </button>
            </div>
            <p role="status" className="w-full text-xs text-slate-600">
              {checkedAt && <>Last checked <time dateTime={checkedAt}>{formatDate(checkedAt)}</time></>}
            </p>
          </div>
          <div className="grid grid-cols-2 gap-2 px-3 pb-2 lg:grid-cols-[minmax(0,1.55fr)_minmax(0,1fr)_minmax(0,1fr)]">
            <input type="search" placeholder="Search item, code or location" aria-label="Search inventory" className={`${fieldClass} col-span-2 lg:col-span-1`} value={search} onChange={(event) => { setSearch(event.target.value); setPage(1); }} />
            <select aria-label="Filter by category" value={category} className={fieldClass} onChange={(event) => { setCategory(event.target.value); setPage(1); }}>
              <option value="">All categories</option>
              {categories.map((value) => <option key={value} value={value}>{value}</option>)}
            </select>
            <select aria-label="Sort inventory" value={sort} className={fieldClass} onChange={(event) => { setSort(event.target.value as Sort); setPage(1); }}>
              <option value="attention">Attention first</option>
              <option value="name">Item name A–Z</option>
              <option value="updated">Recently updated</option>
            </select>
          </div>
          <div className="flex flex-wrap gap-x-1 border-y border-violet-100 px-2.5" role="group" aria-label="Stock status filters">
            {stockFilters.map(({ value, label }) => (
              <button key={value} type="button" aria-pressed={stockFilter === value}
                onClick={() => { setStockFilter(value); setPage(1); }}
                className={`border-b-2 px-1.5 py-2 text-xs font-semibold focus-visible:outline-2 focus-visible:outline-violet-700 ${stockFilter === value ? "border-violet-700 text-violet-950" : "border-transparent text-slate-600 hover:text-violet-950"}`}>{label}</button>
            ))}
          </div>
          <div className="max-h-[32rem] overflow-auto">
            <table className="w-full min-w-[33rem] text-left text-xs">
              <thead className="sticky top-0 z-1 bg-[#f8f6fb] text-[0.68rem] tracking-wide text-slate-700 uppercase">
                <tr>{["Item", "Team", "On hand", "Minimum", "Status"].map((label) => <th key={label} scope="col" className="px-2.5 py-2 first:pl-3.5">{label}</th>)}</tr>
              </thead>
              <tbody className="divide-y divide-violet-100">
                {rows.map((item) => (
                  <tr key={item.id} onClick={() => selectItem(item.id)}
                    className={`cursor-pointer ${selected?.id === item.id ? "bg-violet-100/70 shadow-[inset_3px_0_#784dbd]" : "hover:bg-violet-50"}`}>
                    <td className="px-2.5 py-2.5 pl-3.5">
                      <button type="button" aria-pressed={selected?.id === item.id} className="text-left text-sm leading-tight font-bold text-violet-950 focus-visible:outline-2 focus-visible:outline-violet-700">{item.name}</button>
                      <span className="mt-0.5 block text-xs text-slate-600">{[item.code, item.category || "Unassigned"].filter(Boolean).join(" · ")}</span>
                    </td>
                    <td className="px-2.5 py-2.5 text-slate-700">{leadTeamLabels[item.team]}</td>
                    <td className="px-2.5 py-2.5 font-bold whitespace-nowrap tabular-nums">{formatQuantity(item.stockQuantity, item.stockUnit ?? item.uom)}</td>
                    <td className="px-2.5 py-2.5 tabular-nums">{formatQuantity(item.minimumQuantity)}</td>
                    <td className="px-2.5 py-2.5"><StockBadge item={item} /></td>
                  </tr>
                ))}
                {rows.length === 0 && <tr><td colSpan={5} className="px-3 py-6 text-center text-sm text-slate-600">{items.length ? "No items match your search or filters." : "No catalog items are available for your assigned teams."}</td></tr>}
              </tbody>
            </table>
          </div>
          {filtered.length > 0 && (
            <nav aria-label="Inventory pages" className="flex flex-wrap items-center justify-between gap-2 border-t border-violet-100 px-3 py-2 text-xs text-slate-600">
              <p>{start + 1}–{start + rows.length} of {filtered.length.toLocaleString()} items</p>
              <div className="flex gap-1.5">
                <button type="button" className={buttonClass} disabled={currentPage === 1} onClick={() => { setSelectedId(""); setPage(currentPage - 1); }}>Previous</button>
                <button type="button" className={buttonClass} disabled={currentPage === pageCount} onClick={() => { setSelectedId(""); setPage(currentPage + 1); }}>Next</button>
              </div>
            </nav>
          )}
        </section>

        {selected
          ? <ItemDetails item={selected} nestId={nestId} checkedAt={checkedAt} detailsRef={detailsRef} />
          : <section className={`${cardClass} p-4 text-sm text-slate-600`}>Select an item to see its stock details.</section>}
      </div>
    </div>
  );
}
