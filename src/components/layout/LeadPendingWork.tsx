"use client";

import { createContext, useContext, useEffect, useState, type Dispatch, type ReactNode, type SetStateAction } from "react";

type PendingWork = {
  access: number | null;
  fuel: number | null;
};

const PendingWorkContext = createContext<PendingWork | null>(null);
const SetPendingWorkContext = createContext<Dispatch<SetStateAction<PendingWork | null>> | null>(null);

export function LeadPendingWorkProvider({ children }: { children: ReactNode }) {
  const [counts, setCounts] = useState<PendingWork | null>(null);

  return (
    <SetPendingWorkContext.Provider value={setCounts}>
      <PendingWorkContext.Provider value={counts}>{children}</PendingWorkContext.Provider>
    </SetPendingWorkContext.Provider>
  );
}

export function useLeadPendingWork() {
  return useContext(PendingWorkContext);
}

export function useRefreshLeadPendingWork(nestId: string, revision: number) {
  const setCounts = useContext(SetPendingWorkContext);

  useEffect(() => () => setCounts?.(null), [nestId, setCounts]);

  useEffect(() => {
    if (!setCounts || !nestId) return;
    const controller = new AbortController();
    let loading = false;

    async function refresh() {
      if (!setCounts || loading || controller.signal.aborted || document.hidden) return;
      loading = true;

      try {
        const params = new URLSearchParams({ nestId, pendingCounts: "1" });
        const response = await fetch(`/api/lead/dashboard?${params}`, {
          cache: "no-store",
          signal: controller.signal,
        });
        const counts = response.ok ? (await response.json()) as PendingWork : null;
        if (!controller.signal.aborted) setCounts(counts);
      } catch {
        if (!controller.signal.aborted) setCounts(null);
      } finally {
        loading = false;
      }
    }

    void refresh();
    const interval = window.setInterval(refresh, 60_000);
    document.addEventListener("visibilitychange", refresh);

    return () => {
      controller.abort();
      window.clearInterval(interval);
      document.removeEventListener("visibilitychange", refresh);
    };
  }, [nestId, revision, setCounts]);
}
