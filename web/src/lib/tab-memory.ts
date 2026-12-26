import { createContext, useCallback, useContext, useLayoutEffect, useRef, useState, type RefObject } from "react";
import type { ExpenseCategory, ExpenseSummaryPeriod, ServiceZone } from "@shared/types";
import type { ComparePreset, computePresetRanges } from "./date-ranges.ts";
import type { HistoryFilter } from "./car-history.ts";

export type TabId = "overview" | "car" | "maintenance" | "journal" | "expenses";

export interface TabFilters {
  studioLights: boolean;
  garageView: "overview" | "diagram" | "xray" | "list";
  garageZone: ServiceZone | null;
  search: string;
  jobsOnly: boolean;
  history: HistoryFilter;
  maintenanceView: "plan" | "issues" | "history";
  period: ExpenseSummaryPeriod;
  costMode: "cash" | "ownership";
  includeMarket: boolean;
  trend: 6 | 12;
  trendYoY: boolean;
  comparison: ComparePreset;
  customRange: ReturnType<typeof computePresetRanges>;
  comparisonCategory: ExpenseCategory | "";
}

// A separate instance belongs to each mounted car. Keep inactive panels unmounted
// so their queries and large lists don't stay live just to preserve a filter.
export const TabFiltersContext = createContext<Partial<TabFilters> | null>(null);

export function useTabFilter<K extends keyof TabFilters>(key: K, initial: TabFilters[K] | (() => TabFilters[K])) {
  const filters = useContext(TabFiltersContext);
  const [value, setValue] = useState<TabFilters[K]>(() =>
    filters?.[key] ?? (typeof initial === "function" ? initial() : initial)
  );
  useLayoutEffect(() => {
    if (filters) filters[key] = value;
  }, [filters, key, value]);
  return [value, setValue] as const;
}

export function useTabScroll<Key extends string>(tab: Key, scrollRef: RefObject<HTMLElement | null>) {
  const positions = useRef<Partial<Record<Key, number>>>({});
  const active = useRef(tab);
  // A freshly mounted scroll pane starts at zero. Writing scrollTop forces layout.
  const alreadyAtTop = useRef<Key | null>(tab);
  const pending = useRef<ResizeObserver | null>(null);

  useLayoutEffect(() => {
    const atTop = alreadyAtTop.current === tab;
    alreadyAtTop.current = null;
    active.current = tab;
    const pane = scrollRef.current;
    const content = pane?.firstElementChild;
    if (!pane || !content) return;
    const top = positions.current[tab] ?? 0;
    if (top === 0 && atTop) return;
    pane.scrollTop = top;
    if (top === 0 || top <= pane.scrollTop + 1) return;

    // Lazy tabs and search results may initially be shorter than the saved position.
    const stop = () => pending.current?.disconnect();
    const observer = new ResizeObserver(() => {
      pane.scrollTop = top;
      if (pane.scrollTop + 1 >= top) stop();
    });
    pending.current = observer;
    observer.observe(content);
    const events = ["pointerdown", "touchstart", "wheel", "keydown"];
    for (const name of events) pane.addEventListener(name, stop, { passive: true });
    return () => {
      observer.disconnect();
      pending.current = null;
      for (const name of events) pane.removeEventListener(name, stop);
    };
  }, [tab, scrollRef]);

  return useCallback((next: Key, reset: boolean) => {
    pending.current?.disconnect();
    const pane = scrollRef.current;
    if (!pane) return;
    positions.current[active.current] = pane.scrollTop;
    alreadyAtTop.current = positions.current[active.current] === 0 ? next : null;
    if (reset || active.current === next) {
      positions.current[next] = 0;
      if (active.current === next) pane.scrollTop = 0;
    }
    return (positions.current[next] ?? 0) > 12;
  }, [scrollRef]);
}
