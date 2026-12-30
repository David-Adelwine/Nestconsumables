"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useId, useRef, useState } from "react";
import { getAccountIdentity, type AccountIdentity } from "@/lib/auth/account-identity";
import { createClient } from "@/lib/supabase/client";

const itemClass = "flex min-h-10 w-full items-center gap-2.5 rounded-lg px-3 py-2 text-left text-sm font-semibold text-slate-800 hover:bg-violet-50 focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-violet-700";

function AccountIcon({ name }: { name: "profile" | "password" | "sign-out" }) {
  const path = {
    profile: "M20 21v-2a5 5 0 0 0-5-5H9a5 5 0 0 0-5 5v2m12-14a4 4 0 1 1-8 0 4 4 0 0 1 8 0Z",
    password: "M7 10V8a5 5 0 1 1 10 0v2m-5 4v3M6 10h12a2 2 0 0 1 2 2v7a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2v-7a2 2 0 0 1 2-2Z",
    "sign-out": "M10 4H5a1 1 0 0 0-1 1v14a1 1 0 0 0 1 1h5m5-12 4 4-4 4m-6-4h10",
  };

  return (
    <svg aria-hidden="true" viewBox="0 0 24 24" className="size-[1.125rem] shrink-0" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round">
      <path d={path[name]} />
    </svg>
  );
}

export function AccountMenu({ account }: { account: AccountIdentity }) {
  const router = useRouter();
  const menuId = useId();
  const root = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const [isSigningOut, setIsSigningOut] = useState(false);
  const [errorMessage, setErrorMessage] = useState("");
  const { displayName, email, name, initials } = getAccountIdentity(account);

  useEffect(() => {
    if (!open) return;

    function closeOutside(event: Event) {
      if (event.target instanceof Node && root.current && !root.current.contains(event.target)) {
        setOpen(false);
      }
    }

    function closeOnEscape(event: KeyboardEvent) {
      if (event.key === "Escape") {
        event.preventDefault();
        setOpen(false);
        trigger.current?.focus();
      }
    }

    document.addEventListener("pointerdown", closeOutside);
    document.addEventListener("focusin", closeOutside);
    document.addEventListener("keydown", closeOnEscape);
    return () => {
      document.removeEventListener("pointerdown", closeOutside);
      document.removeEventListener("focusin", closeOutside);
      document.removeEventListener("keydown", closeOnEscape);
    };
  }, [open]);

  async function handleSignOut() {
    if (isSigningOut) return;
    setErrorMessage("");
    setIsSigningOut(true);

    try {
      const { error } = await createClient().auth.signOut();
      if (error) throw error;
      router.replace("/login");
      router.refresh();
    } catch {
      setErrorMessage("Could not sign out. Please try again.");
      setIsSigningOut(false);
    }
  }

  return (
    <div ref={root} className="relative shrink-0">
      <button
        ref={trigger}
        type="button"
        aria-label={`Account menu for ${displayName}`}
        aria-expanded={open}
        aria-controls={menuId}
        onClick={() => setOpen((current) => !current)}
        className={`flex min-h-10 items-center gap-2 rounded-xl border px-1.5 py-1 text-left hover:border-violet-200 hover:bg-violet-50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-violet-700 sm:px-2 ${open ? "border-violet-200 bg-violet-50" : "border-slate-200 bg-white"}`}
      >
        <span aria-hidden="true" className="grid size-7 shrink-0 place-items-center rounded-lg bg-violet-100 text-[11px] font-extrabold text-violet-950">
          {initials}
        </span>
        <span className="hidden max-w-44 truncate text-sm font-bold text-slate-900 sm:block" title={displayName}>
          {displayName}
        </span>
        <svg aria-hidden="true" viewBox="0 0 20 20" className={`size-3.5 shrink-0 text-violet-800 transition-transform ${open ? "rotate-180" : ""}`} fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">
          <path d="m5 8 5 5 5-5" />
        </svg>
      </button>

      <div
        id={menuId}
        hidden={!open}
        className="absolute right-0 top-full z-50 mt-2 w-72 max-w-[calc(100vw-1.5rem)] overflow-hidden rounded-xl border border-violet-100 bg-white shadow-xl shadow-violet-950/10"
      >
        <div className="border-b border-violet-100 bg-violet-50/75 px-4 py-3">
          <p className="text-sm font-bold break-words text-slate-950">{displayName}</p>
          {name && email && <p className="mt-0.5 text-xs break-all text-slate-600">{email}</p>}
        </div>
        <div className="space-y-0.5 p-1.5">
          <Link href="/profile" className={itemClass} onClick={() => setOpen(false)}>
            <AccountIcon name="profile" /> My profile
          </Link>
          <Link href="/forgot-password" className={itemClass} onClick={() => setOpen(false)}>
            <AccountIcon name="password" /> Reset password
          </Link>
        </div>
        <div className="border-t border-violet-100 p-1.5">
          <button
            type="button"
            onClick={() => void handleSignOut()}
            disabled={isSigningOut}
            className={`${itemClass} text-red-800 hover:bg-red-50 disabled:opacity-55`}
          >
            <AccountIcon name="sign-out" /> {isSigningOut ? "Signing out…" : "Sign out"}
          </button>
          {errorMessage && <p role="alert" className="px-3 pb-2 text-xs font-medium text-red-800">{errorMessage}</p>}
        </div>
      </div>
    </div>
  );
}
