"use client";

import Image from "next/image";
import { useRef, useState } from "react";
import styles from "./FuelApprovalWorkspace.module.css";

type PhotoKind = "receipt" | "pump";
type Point = { x: number; y: number };
type Crop = {
  lens: { left: number; top: number; width: number; height: number };
  backgroundSize: string;
  backgroundPosition: string;
};

const photoLabels: Record<PhotoKind, string> = {
  receipt: "Receipt",
  pump: "Pump reading",
};
const center = { x: 0.5, y: 0.5 };
const controlClass = "inline-flex min-h-9 items-center justify-center gap-1.5 rounded-lg border border-violet-200 bg-white px-2.5 text-xs font-semibold text-violet-950 hover:bg-violet-50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-violet-600 disabled:cursor-not-allowed disabled:opacity-45";

function clamp(value: number, lower: number, upper: number) {
  return Math.min(upper, Math.max(lower, value));
}

function PhotoInspector({ url, label, expanded = false }: { url: string; label: string; expanded?: boolean }) {
  const imageRef = useRef<HTMLImageElement>(null);
  const magnifiedRef = useRef<HTMLDivElement>(null);
  const point = useRef<Point>(center);
  const [zoom, setZoom] = useState(2.8);
  const [crop, setCrop] = useState<Crop | null>(null);
  const [failed, setFailed] = useState(false);

  function inspect(position: Point, scale = zoom) {
    const image = imageRef.current?.getBoundingClientRect();
    const window = magnifiedRef.current?.getBoundingClientRect();
    if (!image?.width || !image.height || !window?.width) return;

    const x = clamp(position.x, 0, 1);
    const y = clamp(position.y, 0, 1);
    point.current = { x, y };

    const width = Math.min(image.width, window.width / scale);
    const height = Math.min(image.height, window.height / scale);
    const left = clamp(x * image.width - width / 2, 0, image.width - width);
    const top = clamp(y * image.height - height / 2, 0, image.height - height);
    setCrop({
      lens: { top, left, width, height },
      backgroundSize: `${image.width * scale}px ${image.height * scale}px`,
      backgroundPosition: `${-left * scale}px ${-top * scale}px`,
    });
  }

  function inspectPointer(clientX: number, clientY: number) {
    const image = imageRef.current?.getBoundingClientRect();
    if (!image?.width || !image.height) return;
    inspect({ x: (clientX - image.left) / image.width, y: (clientY - image.top) / image.height });
  }

  function adjustZoom(change: number) {
    const next = clamp(Math.round((zoom + change) * 10) / 10, 1.6, 5.2);
    setZoom(next);
    inspect(point.current, next);
  }

  return (
    <>
      <div className={`${styles.preview} ${expanded ? styles.fullPreview : ""}`}>
        {failed ? (
          <p role="status" className="text-sm text-slate-600">This photo could not be loaded. Refresh the review queue to get a new preview link.</p>
        ) : (
          <div
            className={`${styles.photo} shadow-lg focus-visible:outline-2 focus-visible:outline-violet-600`}
            tabIndex={0}
            role="group"
            aria-label={`${label} photo. Press Enter to magnify, then use arrow keys to move.`}
            onPointerMove={(event) => {
              if (event.pointerType !== "touch") inspectPointer(event.clientX, event.clientY);
            }}
            onPointerLeave={(event) => {
              if (event.pointerType !== "touch") setCrop(null);
            }}
            onPointerUp={(event) => {
              if (event.pointerType === "touch") inspectPointer(event.clientX, event.clientY);
            }}
            onBlur={() => setCrop(null)}
            onKeyDown={(event) => {
              const steps: Partial<Record<string, Point>> = {
                ArrowLeft: { x: -0.08, y: 0 },
                ArrowRight: { x: 0.08, y: 0 },
                ArrowUp: { x: 0, y: -0.08 },
                ArrowDown: { x: 0, y: 0.08 },
                Enter: { x: 0, y: 0 },
                " ": { x: 0, y: 0 },
              };
              if (event.key === "Escape" && crop) {
                event.preventDefault();
                setCrop(null);
              }
              const step = steps[event.key];
              if (step) {
                event.preventDefault();
                inspect({ x: point.current.x + step.x, y: point.current.y + step.y });
              }
            }}
          >
            <Image
              ref={imageRef}
              src={url}
              alt={`${label} photo`}
              width={1000}
              height={1300}
              unoptimized
              draggable={false}
              onError={() => { setFailed(true); setCrop(null); }}
            />
            {crop && <div aria-hidden="true" className={styles.lens} style={crop.lens} />}
          </div>
        )}
        <div className={`${styles.magnifier} ${crop ? styles.active : ""}`} aria-hidden="true">
          <div className="flex items-center justify-between gap-2 bg-violet-50 px-2.5 py-2 text-xs font-bold text-violet-950">
            <span>Magnified detail</span><span>{zoom.toFixed(1)}×</span>
          </div>
          <div
            ref={magnifiedRef}
            className={styles.crop}
            style={crop ? {
              backgroundImage: `url("${url}")`,
              backgroundSize: crop.backgroundSize,
              backgroundPosition: crop.backgroundPosition,
            } : undefined}
          />
        </div>
      </div>
      <div className="flex flex-wrap items-center justify-between gap-2 border-t border-violet-100 px-3 py-2.5">
        <p className="text-xs text-slate-600">Hover or tap the photo to inspect details.</p>
        <div className="flex gap-1.5" role="group" aria-label="Zoom controls">
          <button type="button" aria-label="Decrease magnification" className={controlClass} onClick={() => adjustZoom(-0.4)} disabled={failed || zoom <= 1.6}>−</button>
          <button type="button" aria-label="Increase magnification" className={controlClass} onClick={() => adjustZoom(0.4)} disabled={failed || zoom >= 5.2}>+</button>
        </div>
        {expanded && <a className="text-xs font-semibold text-violet-800 underline" href={url} target="_blank" rel="noreferrer">Open original photo</a>}
      </div>
    </>
  );
}

function AttachmentButtons({ kind, select }: { kind: PhotoKind; select: (value: PhotoKind) => void }) {
  return (
    <div className="flex gap-0.5 border-b border-violet-100 px-2.5" role="group" aria-label="Evidence attachment">
      {(["receipt", "pump"] as const).map((type) => (
        <button key={type} type="button" aria-pressed={kind === type} onClick={() => select(type)}
          className={`min-h-10 border-b-2 px-2.5 text-sm font-semibold focus-visible:outline-2 focus-visible:outline-violet-600 ${kind === type ? "border-violet-700 text-violet-900" : "border-transparent text-slate-600 hover:text-violet-900"}`}>
          {photoLabels[type]}
        </button>
      ))}
    </div>
  );
}

export function ReceiptEvidenceViewer({ receiptUrl, pumpUrl }: { receiptUrl: string | null; pumpUrl: string | null }) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const openButton = useRef<HTMLButtonElement>(null);
  const [kind, setKind] = useState<PhotoKind>(!receiptUrl && pumpUrl ? "pump" : "receipt");
  const [expanded, setExpanded] = useState(false);
  const label = photoLabels[kind];
  const url = kind === "receipt" ? receiptUrl : pumpUrl;
  const body = (isExpanded: boolean) => url
    ? <PhotoInspector key={url} url={url} label={label} expanded={isExpanded} />
    : <div className={styles.preview}><p className="text-sm text-slate-600">{label} photo unavailable.</p></div>;

  return (
    <section aria-labelledby="evidence-viewer-title" className="min-w-0 rounded-xl border border-violet-100 bg-white shadow-sm">
      <div className="flex flex-wrap items-center justify-between gap-2 px-3.5 py-3">
        <h2 id="evidence-viewer-title" className="text-lg font-bold tracking-tight">Evidence viewer</h2>
        <button ref={openButton} type="button" className={controlClass} disabled={!url} onClick={() => {
          setExpanded(true);
          dialogRef.current?.showModal();
        }}>
          <svg className="size-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <path d="M8 4H4v4m12-4h4v4m0 8v4h-4M4 16v4h4" />
          </svg>
          Full screen
        </button>
      </div>
      <AttachmentButtons kind={kind} select={setKind} />
      {body(false)}
      <dialog
        ref={dialogRef}
        aria-labelledby="evidence-dialog-title"
        className="fixed inset-0 m-auto w-[min(56rem,calc(100vw-1.25rem))] max-w-none overflow-auto rounded-xl bg-white text-[#201a2d] shadow-2xl backdrop:bg-[#241734]/75"
        onClose={() => {
          setExpanded(false);
          openButton.current?.focus();
        }}
      >
        <div className="flex items-center justify-between gap-2 px-4 py-3">
          <h2 id="evidence-dialog-title" className="text-lg font-bold">{label} preview</h2>
          <button type="button" className={controlClass} onClick={() => dialogRef.current?.close()}>Close preview</button>
        </div>
        <AttachmentButtons kind={kind} select={setKind} />
        {expanded && body(true)}
      </dialog>
    </section>
  );
}
