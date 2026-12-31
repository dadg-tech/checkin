import type { ExpenseCategory, ServiceZone } from "@shared/types";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type RefObject } from "react";
import type { useExpenseJournal } from "../features/expenses/useExpenseJournal.ts";
import type { GarageSheetsState } from "../features/garage/useGarageSheets.ts";
import { useTabScroll, type TabFilters, type TabId } from "../lib/tab-memory.ts";
import { captureAnchor } from "../lib/motion/sharedElement.ts";
import { syncTelegramBackButton } from "../lib/telegram.ts";
import { usePageEscape } from "../ui/usePageEscape.ts";
import type { MobilePage, MobileWorkspace, Setting, ToolsPage } from "../mobile/context.ts";
import { mobilePage, routeForPage, scrollKey, workspaceTab, type MobileRoute } from "../mobile/navigation.ts";
import type { PrimaryTabId } from "./WorkspaceChrome.tsx";
import { useWorkspaceHistory } from "./useWorkspaceHistory.ts";

interface NavigationOptions {
  tab: TabId;
  primaryTab: PrimaryTabId;
  setTab: (tab: TabId) => void;
  scrollRef: RefObject<HTMLElement | null>;
  journal: Pick<ReturnType<typeof useExpenseJournal>, "month" | "showHistory" | "setHistoryOpen" | "setMonth" | "setJournalCategory" | "setLinkedExpenseId">;
  sheets: Pick<GarageSheetsState, "anySheetOpen" | "serviceBookOpen" | "setLinkedItemId" | "rememberSheetOpener">;
  anySheetOpen: boolean;
  tgReadyTick: number;
  inMiniApp: boolean;
}

export function useWorkspaceNavigation({ tab, primaryTab, setTab, scrollRef, journal, sheets, anySheetOpen, tgReadyTick, inMiniApp }: NavigationOptions) {
  const { month, showHistory, setHistoryOpen, setMonth, setJournalCategory, setLinkedExpenseId } = journal;
  const { serviceBookOpen, setLinkedItemId, rememberSheetOpener } = sheets;
  const [autoOpenMaintenancePlan, setAutoOpenMaintenancePlan] = useState(false);
  const [pendingScrollTires, setPendingScrollTires] = useState(false);
  const filters = useMemo<Partial<TabFilters>>(() => ({}), []);
  const [routeOverride, setRouteOverride] = useState<MobileRoute | null>(null);
  const journalMemory = useMemo<MobileWorkspace["journalMemory"]>(() => ({}), []);
  const [journalRevision, setJournalRevision] = useState(0);
  const route = useMemo<MobileRoute>(() => routeOverride ?? { page: mobilePage(tab) }, [routeOverride, tab]);
  const { page } = route;
  const routeName = page === "more" || page === "road" || page === "market" ? "trips" : page;
  const prepareScroll = useTabScroll(showHistory ? "history" : scrollKey(route), scrollRef);
  const returningTo = useRef<string | null>(null);
  useLayoutEffect(() => {
    const pane = scrollRef.current;
    const selector = returningTo.current;
    returningTo.current = null;
    if (!pane || !selector) return;
    const canvas = pane.closest(".app-canvas") ?? pane;
    const restore = () => {
      if (document.activeElement !== pane && document.activeElement !== document.body) return true;
      const target = canvas.querySelector<HTMLElement>(selector);
      target?.focus({ preventScroll: true });
      return !!target;
    };
    if (restore()) return;
    // A lazy page can mount its opener after its scroll position is restored.
    const observer = new MutationObserver(() => { if (restore()) observer.disconnect(); });
    observer.observe(pane, { childList: true, subtree: true });
    return () => observer.disconnect();
  }, [route, scrollRef]);
  const handleTabChange = useCallback((nextTab: TabId, reset = false, destination?: MobileRoute, history = false) => {
    const normalizedTab: TabId = nextTab === "car" ? "overview" : nextTab;
    setHistoryOpen(history);
    if (normalizedTab !== "maintenance") {
      setAutoOpenMaintenancePlan(false);
    }
    if (reset) {
      if (normalizedTab === "journal") {
        delete filters.search;
        delete filters.jobsOnly;
        delete filters.history;
        delete journalMemory.period;
        delete journalMemory.query;
        setJournalRevision(n => n + 1);
      }
      if (normalizedTab === "expenses") delete filters.period;
      if (normalizedTab === "maintenance") delete filters.maintenanceView;
    }
    const next = destination ?? { page: mobilePage(normalizedTab) };
    if (routeOverride?.vehicleFirst && next.page === "garage" && !next.tools) {
      const stage = scrollRef.current?.querySelector<HTMLElement>(".mobile-tool-content .garage-stage");
      if (stage) captureAnchor("vehicle-photo", stage);
    }
    const active = document.activeElement;
    const fromSearch = active?.closest(".workspace-search");
    const opener = fromSearch ? "search" : active instanceof HTMLElement ? active.dataset.routeOpener : undefined;
    if (fromSearch) rememberSheetOpener(scrollRef.current);
    const source = opener ?? next.returnFocus ?? (next.page === "profile" ? "profile" : undefined);
    setRouteOverride(next.previous && source && !returningTo.current ? { ...next, returnFocus: source } : next);
    prepareScroll(history ? "history" : scrollKey(next), reset || history);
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

  const showTools = Boolean(route.tools || showHistory || pendingScrollTires || autoOpenMaintenancePlan);
  const back = useCallback(() => {
    const previous = route.previous ?? { page: page === "journal" ? "expenses" : page === "road" || page === "market" ? "more" : page };
    setAutoOpenMaintenancePlan(false);
    setPendingScrollTires(false);
    returningTo.current = showHistory ? "[data-history-opener], .journal-history-open"
      : route.returnFocus ? `[data-route-opener="${CSS.escape(route.returnFocus)}"]` : null;
    handleTabChange(workspaceTab(previous), false, previous);
    scrollRef.current?.focus({ preventScroll: true });
  }, [handleTabChange, page, route, scrollRef, showHistory]);

  const canGoBack = !anySheetOpen && !sheets.anySheetOpen && !serviceBookOpen &&
    (!!route.previous || showTools || page === "journal");
  useWorkspaceHistory(!inMiniApp, route, showHistory, back, (target, history) => {
    scrollRef.current?.focus({ preventScroll: true });
    handleTabChange(workspaceTab(target), false, target, history);
  });
  usePageEscape(canGoBack ? back : undefined);
  useEffect(() => {
    if (canGoBack) return syncTelegramBackButton(true, back);
  }, [canGoBack, back, tgReadyTick]);

  const openHistory = useCallback(() => {
    handleTabChange("journal", false, { page: "journal", previous: route }, true);
    scrollRef.current?.focus({ preventScroll: true });
  }, [handleTabChange, route, scrollRef]);

  const openMaintenanceView = useCallback((view: "plan" | "issues") => {
    filters.maintenanceView = view;
    setAutoOpenMaintenancePlan(false);
    handleTabChange("maintenance", false, { page: "service", tools: "maintenance", previous: { page: "service" } });
  }, [filters, handleTabChange]);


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

  const openTools = useCallback((tools: ToolsPage) => {
    handleTabChange(tools, false, { page: mobilePage(tools), tools, previous: route });
  }, [handleTabChange, route]);

  const openSeasonalTires = useCallback(() => {
    if (route.tools !== "overview") openTools("overview");
    setPendingScrollTires(true);
  }, [openTools, route.tools]);

  useEffect(() => {
    function openLinkedTools() {
      const url = new URL(window.location.href);
      const tools = url.searchParams.get("tools");
      if (tools !== "overview" && tools !== "maintenance" && tools !== "expenses" && tools !== "journal") return;
      url.searchParams.delete("tools");
      window.history.replaceState(window.history.state, "", url);
      openTools(tools);
    }
    openLinkedTools();
    window.addEventListener("popstate", openLinkedTools);
    return () => window.removeEventListener("popstate", openLinkedTools);
  }, [openTools]);

  const openVehicleView = useCallback((view: "xray" | "diagram", zone: ServiceZone | null) => {
    filters.garageView = view;
    filters.garageZone = zone;
    handleTabChange("overview", true, { page: "garage", tools: "overview", vehicleFirst: true, previous: route });
  }, [filters, handleTabChange, route]);

  useEffect(() => {
    if (pendingScrollTires && primaryTab !== "overview") setPendingScrollTires(false);
  }, [pendingScrollTires, primaryTab]);
  const clearPendingScrollTires = useCallback(() => setPendingScrollTires(false), []);

  return useMemo(() => ({
    page, routeName, filters, journalMemory, journalRevision, showTools,
    journalOrigin: page === "journal" ? route.previous?.page : undefined,
    vehicleFirst: route.vehicleFirst,
    navigate, back, handleTabChange, openHistory, openJournal, openImportedJournal, setting: route.setting, openSetting,
    openMaintenanceView, openTools, openVehicleView, autoOpenMaintenancePlan,
    setAutoOpenMaintenancePlan, pendingScrollTires, openSeasonalTires, clearPendingScrollTires,
  }), [
    page, route, routeName, filters, journalMemory, journalRevision, showTools,
    navigate, back, handleTabChange, openHistory, openJournal, openImportedJournal, openSetting,
    openMaintenanceView, openTools, openVehicleView, autoOpenMaintenancePlan,
    pendingScrollTires, openSeasonalTires, clearPendingScrollTires,
  ]);
}
