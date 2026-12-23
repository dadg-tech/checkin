import { useEffect, useState } from "react";

export type WorkspaceViewportSize = "compact" | "tablet" | "desktop";

export function useWorkspaceViewport(inMiniApp: boolean) {
  const [viewportSize, setViewportSize] = useState<WorkspaceViewportSize>(() => {
    if (typeof window === "undefined" || typeof window.matchMedia !== "function") return "tablet";
    if (window.matchMedia("(min-width: 1024px)").matches) return "desktop";
    return window.matchMedia("(max-width: 767px)").matches ? "compact" : "tablet";
  });

  useEffect(() => {
    if (typeof window === "undefined" || typeof window.matchMedia !== "function") {
      return;
    }
    const compact = window.matchMedia("(max-width: 767px)");
    const desktop = window.matchMedia("(min-width: 1024px)");
    const updateViewport = () => setViewportSize(desktop.matches ? "desktop" : compact.matches ? "compact" : "tablet");
    updateViewport();
    compact.addEventListener("change", updateViewport);
    desktop.addEventListener("change", updateViewport);
    return () => {
      compact.removeEventListener("change", updateViewport);
      desktop.removeEventListener("change", updateViewport);
    };
  }, []);

  return {
    viewportSize,
    useBottomNav: inMiniApp || viewportSize === "compact",
    useDesktopSidebar: !inMiniApp && viewportSize === "desktop",
  };
}

interface TabChunkLoaders {
  loadJournal: () => Promise<unknown>;
  loadMaintenance: () => Promise<unknown>;
  loadExpenses: () => Promise<unknown>;
}

// Warm lazy tab chunks when the main thread is idle so tab switches feel instantaneous.
export function useIdleTabWarmup(
  { loadJournal, loadMaintenance, loadExpenses }: TabChunkLoaders,
  addingFromGarage: boolean,
) {
  useEffect(() => {
    const warm = () => {
      void loadJournal().catch(() => {});
      void loadMaintenance().catch(() => {});
      void loadExpenses().catch(() => {});
    };
    const w = window as Window & {
      requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => number;
      cancelIdleCallback?: (id: number) => void;
    };
    if (typeof w.requestIdleCallback === "function") {
      const id = w.requestIdleCallback(warm, { timeout: 1800 });
      return () => w.cancelIdleCallback?.(id);
    }
    const timer = window.setTimeout(warm, 700);
    return () => window.clearTimeout(timer);
  }, [loadJournal, loadMaintenance, loadExpenses]);

  // Warm only the screen code during entry. Reads stay scoped to the active tab and car.
  useEffect(() => {
    if (!addingFromGarage) return;
    const timer = window.setTimeout(() => void loadJournal().catch(() => {}), 100);
    return () => window.clearTimeout(timer);
  }, [addingFromGarage, loadJournal]);
}
