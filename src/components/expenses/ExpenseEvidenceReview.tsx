"use client";

import Image from "next/image";
import { useState } from "react";

export function EvidencePhoto({ label, url }: { label: string; url: string }) {
  return (
    <figure className="min-w-0">
      <a
        href={url}
        target="_blank"
        rel="noreferrer"
        className="block rounded-lg focus-visible:outline-2 focus-visible:outline-violet-700"
        aria-label={`Open ${label.toLowerCase()} at full size in a new tab`}
      >
        <Image
          src={url}
          alt={label}
          width={640}
          height={480}
          unoptimized
          className="h-48 w-full rounded-lg border border-slate-200 bg-slate-50 object-contain"
        />
        <span className="mt-1 block text-xs font-semibold text-violet-800 underline">
          Open {label.toLowerCase()} at full size
        </span>
      </a>
    </figure>
  );
}

export function ExpenseEvidenceReview({
  receiptNumber,
  receiptTotal,
  receiptUrl,
  pumpUrl,
}: {
  receiptNumber?: string | null;
  receiptTotal?: string | null;
  receiptUrl?: string | null;
  pumpUrl?: string | null;
}) {
  const [open, setOpen] = useState(false);
  const hasPhotos = Boolean(receiptUrl || pumpUrl);
  if (!receiptNumber && !hasPhotos) return <span className="text-slate-400">—</span>;

  return (
    <div className="min-w-32 space-y-2 text-sm">
      <p className="text-xs text-slate-600">
        {receiptNumber
          ? <>Receipt number <strong className="break-words text-slate-900">{receiptNumber}</strong></>
          : "Receipt number unavailable"}
      </p>
      {receiptTotal && (
        <p className="text-xs text-slate-600">Scanned total <strong className="text-slate-900">{receiptTotal}</strong></p>
      )}
      {hasPhotos && (
        <details onToggle={(event) => setOpen(event.currentTarget.open)}>
          <summary className="w-fit cursor-pointer font-semibold text-violet-800">
            Review photos
          </summary>
          {open && (
            <div className="mt-2 grid gap-3 sm:grid-cols-2">
              {receiptUrl
                ? <EvidencePhoto label="Receipt photo" url={receiptUrl} />
                : <p className="text-xs text-slate-600">Receipt photo unavailable.</p>}
              {pumpUrl
                ? <EvidencePhoto label="Pump reading photo" url={pumpUrl} />
                : <p className="text-xs text-slate-600">Pump reading photo unavailable.</p>}
            </div>
          )}
        </details>
      )}
      {!hasPhotos && <p className="text-xs text-slate-600">Photos unavailable.</p>}
    </div>
  );
}
