import type { ExpenseCategory } from "@shared/types";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type RefObject } from "react";
import { useEventCallback } from "usehooks-ts";
import type { useExpenseJournal } from "../features/expenses/useExpenseJournal.ts";
import type { GarageSheetsState } from "./useGarageSheets.ts";
import { useTabScroll, type TabFilters, type TabId } from "../lib/tab-memory.ts";
import { captureAnchor } from "../lib/motion/sharedElement.ts";
import { syncTelegramBackButton } from "../lib/telegram.ts";
import { usePageEscape } from "../ui/usePageEscape.ts";
import type { MobilePage, MobileWorkspace, Setting, WorkspaceNavigation } from "../mobile/context.ts";
import { legacyToolsPage, mobilePage, routeForPage, scrollKey, workspaceTab, type MobileRoute } from "../mobile/navigation.ts";
import { useWorkspaceHistory } from "./useWorkspaceHistory.ts";

interface NavigationOptions {
  tab: TabId;
  setTab: (tab: TabId) => void;
  scrollRef: RefObject<HTMLElement | null>;
  journal: Pick<ReturnType<typeof useExpenseJournal>, "month" | "setHistoryOpen" | "setMonth" | "setJournalCategory" | "setLinkedExpenseId">;
  sheets: Pick<GarageSheetsState, "anySheetOpen" | "setLinkedItemId" | "rememberSheetOpener">;
  tgReadyTick: number;
  inMiniApp: boolean;
}

export function useWorkspaceNavigation({ tab, setTab, scrollRef, journal, sheets, tgReadyTick, inMiniApp }: NavigationOptions) {
  const { month, setHistoryOpen, setMonth, setJournalCategory, setLinkedExpenseId } = journal;
  const { anySheetOpen, setLinkedItemId, rememberSheetOpener } = sheets;
  const [autoOpenMaintenancePlan, setAutoOpenMaintenancePlan] = useState(false);
  const filters = useMemo<Partial<TabFilters>>(() => ({}), []);
  const [routeOverride, setRouteOverride] = useState<MobileRoute | null>(null);
  const journalMemory = useMemo<MobileWorkspace["journalMemory"]>(() => ({}), []);
  const [journalRevision, setJournalRevision] = useState(0);
  const route = useMemo<MobileRoute>(() => routeOverride ?? { page: mobilePage(tab) }, [routeOverride, tab]);
  const { page } = route;
  const routeName = page === "more" || page === "road" || page === "market" ? "trips" : page;
  const { prepareScroll, stopScrollRestore } = useTabScroll(scrollKey(route), scrollRef);
  const returningTo = useRef<string | null>(null);
  useLayoutEffect(() => {
    const pane = scrollRef.current;
    const selector = returningTo.current;
    returningTo.current = null;
    if (!pane || !selector) return;
    const canvas = pane.closest(".app-canvas") ?? pane;
    let revealObserver: ResizeObserver | undefined;
    const stopReveal = () => revealObserver?.disconnect();
    const interactionEvents = ["pointerdown", "touchstart", "wheel", "keydown"];
    const restore = () => {
      if (document.activeElement !== pane && document.activeElement !== document.body) return true;
      const target = canvas.querySelector<HTMLElement>(selector);
      if (!target) return false;
      target.focus({ preventScroll: true });
      if (pane.contains(target)) {
        stopScrollRestore();
        target.scrollIntoView({ block: "center", behavior: "instant" });
        // Lazy content above the opener may still change its position.
        revealObserver = new ResizeObserver(() => {
          if (document.activeElement !== target) return stopReveal();
          const bounds = pane.getBoundingClientRect();
          const row = target.getBoundingClientRect();
          if (row.top < bounds.top || row.bottom > bounds.bottom) target.scrollIntoView({ block: "center", behavior: "instant" });
        });
        revealObserver.observe(pane.firstElementChild ?? pane);
        for (const event of interactionEvents) pane.addEventListener(event, stopReveal, { once: true, passive: true });
      }
      return true;
    };
    const observer = new MutationObserver(() => { if (restore()) observer.disconnect(); });
    if (!restore()) observer.observe(pane, { childList: true, subtree: true });
    return () => {
      observer.disconnect();
      stopReveal();
      for (const event of interactionEvents) pane.removeEventListener(event, stopReveal);
    };
  }, [route, scrollRef, stopScrollRestore]);
  const handleTabChange = useCallback((nextTab: TabId, reset = false, destination?: MobileRoute) => {
    const normalizedTab: TabId = nextTab === "car" ? "overview" : nextTab;
    const next = destination ?? { page: mobilePage(normalizedTab) };
    setHistoryOpen(next.detail?.kind === "history");
    if (normalizedTab !== "maintenance") {
      setAutoOpenMaintenancePlan(false);
    }
    if (reset) {
      if (normalizedTab === "journal") {
        delete filters.history;
        delete journalMemory.period;
        delete journalMemory.query;
        delete journalMemory.jobsOnly;
        setJournalRevision(n => n + 1);
      }
    }
    if (routeOverride?.detail?.kind === "vehicle" && next.page === "garage" && !next.detail) {
      const stage = scrollRef.current?.querySelector<HTMLElement>(".car-hero .garage-stage");
      if (stage) captureAnchor("vehicle-photo", stage);
    }
    const active = document.activeElement;
    const fromSearch = active?.closest(".workspace-search");
    const opener = fromSearch ? "search" : active instanceof HTMLElement ? active.dataset.routeOpener : undefined;
    if (fromSearch) rememberSheetOpener(scrollRef.current);
    const source = opener ?? next.returnFocus ?? (next.page === "profile" ? "profile" : undefined);
    setRouteOverride(next.previous && source && !returningTo.current ? { ...next, returnFocus: source } : next);
    prepareScroll(scrollKey(next), reset);
    setLinkedItemId(null);
    setLinkedExpenseId(null);
    setTab(normalizedTab);
  }, [filters, journalMemory, prepareScroll, rememberSheetOpener, routeOverride, scrollRef, setLinkedExpenseId, setLinkedItemId, setTab, setHistoryOpen]);

  const navigate = useCallback((next: MobilePage) => {
    const destination = routeForPage(next, route);
    handleTabChange(workspaceTab(destination), page === "journal" && next === "expenses", destination);
  }, [handleTabChange, page, route]);

  const openSetting = useCallback((setting?: Setting) => {
    const destination = { ...routeForPage("profile", route), setting };
    if (route.page === "profile") setRouteOverride(destination);
    else handleTabChange(workspaceTab(destination), false, destination);
  }, [handleTabChange, route]);

  const back = useCallback(() => {
    const previous = route.previous ?? { page: page === "journal" ? "expenses" : page === "road" || page === "market" ? "more" : page };
    setAutoOpenMaintenancePlan(false);
    returningTo.current = route.detail?.kind === "history" && previous.page === "journal" ? "[data-history-opener]"
      : route.returnFocus ? `[data-route-opener="${CSS.escape(route.returnFocus)}"]` : null;
    handleTabChange(workspaceTab(previous), false, previous);
    scrollRef.current?.focus({ preventScroll: true });
  }, [handleTabChange, page, route, scrollRef]);

  const canGoBack = !anySheetOpen &&
    (!!route.previous || page === "journal");
  useWorkspaceHistory(!inMiniApp, route, back, target => {
    scrollRef.current?.focus({ preventScroll: true });
    handleTabChange(workspaceTab(target), false, target);
  });
  usePageEscape(canGoBack ? back : undefined);
  useEffect(() => {
    if (canGoBack) return syncTelegramBackButton(true, back);
  }, [canGoBack, back, tgReadyTick]);

  const openHistory = useCallback(() => {
    handleTabChange("journal", false, {
      page: "journal", detail: { kind: "history" }, previous: route,
      returnFocus: route.detail?.kind === "vehicle" ? "vehicle-history" : undefined,
    });
    scrollRef.current?.focus({ preventScroll: true });
  }, [handleTabChange, route, scrollRef]);

  const openImportedJournal = useCallback((latestMonth: string) => {
    setMonth(latestMonth);
    setJournalCategory(undefined);
    handleTabChange("journal", true, { page: "journal", previous: { page: "expenses" } });
    journalMemory.period = latestMonth;
  }, [handleTabChange, journalMemory, setJournalCategory, setMonth]);

  const openJournal = useCallback((category?: ExpenseCategory) => {
    handleTabChange("journal", category !== undefined, routeForPage("journal", route));
    if (category !== undefined) {
      setJournalCategory(category);
      journalMemory.period = month;
    }
  }, [handleTabChange, route, setJournalCategory, journalMemory, month]);

  const openLinkedTools = useEventCallback(() => {
    const url = new URL(window.location.href);
    const destination = legacyToolsPage(url.searchParams.get("tools"));
    if (!destination) return;
    url.searchParams.delete("tools");
    window.history.replaceState(window.history.state, "", url);
    navigate(destination);
  });
  useLayoutEffect(() => {
    openLinkedTools();
    window.addEventListener("popstate", openLinkedTools);
    return () => window.removeEventListener("popstate", openLinkedTools);
  }, [openLinkedTools]);

  const openVehicleView = useCallback<WorkspaceNavigation["openVehicleView"]>((view, zone) => {
    const previous = route.detail?.kind === "vehicle" ? route.previous : route;
    handleTabChange("overview", true, { page: "garage", detail: { kind: "vehicle", view, zone }, previous });
  }, [handleTabChange, route]);

  return useMemo(() => ({
    page, routeName, detail: route.detail, filters, journalMemory, journalRevision,
    journalOrigin: page === "journal" ? route.previous?.page : undefined,
    navigate, back, handleTabChange, openHistory, openJournal, openImportedJournal,
    setting: route.setting, openSetting, openVehicleView,
    autoOpenMaintenancePlan, setAutoOpenMaintenancePlan,
  }), [
    page, route, routeName, filters, journalMemory, journalRevision,
    navigate, back, handleTabChange, openHistory, openJournal, openImportedJournal, openSetting,
    openVehicleView, autoOpenMaintenancePlan,
  ]);
}
