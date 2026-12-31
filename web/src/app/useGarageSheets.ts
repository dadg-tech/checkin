import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type RefObject, type SetStateAction } from "react";
import type { CarNote, ServiceLog } from "@shared/types";
import type { ExpenseSheetState } from "../features/expenses/ExpenseSheet.tsx";
import type { useExpenseJournal } from "../features/expenses/useExpenseJournal.ts";
import type { useGarageMaintenance } from "../features/maintenance/useGarageMaintenance.ts";
import type { CarSheetFocus, useCarDetails } from "../features/garage/useCarDetails.ts";
import type { TabId } from "../lib/tab-memory.ts";
import type { WrappedPhoto } from "../lib/draw-wrapped.ts";
import type { WrappedCard } from "../lib/wrapped.ts";
import { syncTelegramBackButton } from "../lib/telegram.ts";

type PrimaryTab = Exclude<TabId, "journal" | "car">;
export type ServiceBookOrigin = "car" | "service";

type OnboardingStep = "setup" | "aha" | "tour";
type BankSession = { month?: string };

type ActiveGarageSheet =
  | { kind: "expense"; state: ExpenseSheetState }
  | { kind: "voice"; mode: "manual" | "capture" }
  | { kind: "serviceLog"; log: ServiceLog }
  | { kind: "note"; note: CarNote }
  | { kind: "onboarding"; step: OnboardingStep }
  | { kind: "queue" }
  | { kind: "csv" }
  | { kind: "bank"; session: BankSession }
  | { kind: "profile" }
  | { kind: "wrapped"; card: WrappedCard; photo: WrappedPhoto | null }
  | { kind: "serviceBook"; origin: ServiceBookOrigin }
  | { kind: "cheatSheet" };

interface GarageSheetOptions {
  details: ReturnType<typeof useCarDetails>;
  journal: ReturnType<typeof useExpenseJournal>;
  maintenance: ReturnType<typeof useGarageMaintenance>;
  primaryTab: PrimaryTab;
  tabRefs: RefObject<Partial<Record<PrimaryTab, HTMLButtonElement | null>>>;
  scrollRef: RefObject<HTMLElement | null>;
  sheetOpenerRef: RefObject<HTMLElement | null>;
  tgReadyTick: number;
  hasRegisteredSheet: boolean;
}

export function useGarageSheets({
  details, journal, maintenance, primaryTab, tabRefs, scrollRef, sheetOpenerRef, tgReadyTick, hasRegisteredSheet,
}: GarageSheetOptions) {
  const { carSheetOpen, closeCarSheet, openCarSheet } = details;
  const { templatesSheetOpen, closeTemplates, setLinkedExpenseId } = journal;
  const { maintenanceSheet, setMaintenanceSheet } = maintenance;
  const expenseBack = useRef<(() => void) | null>(null);
  const voiceBack = useRef<(() => void) | null>(null);
  const [activeSheet, setActiveSheet] = useState<ActiveGarageSheet | null>(null);
  const [serviceLogEverOpened, setServiceLogEverOpened] = useState(false);
  const [linkedItemId, setLinkedItemId] = useState<number | null>(null);

  const serviceBookOpenerRef = useRef<HTMLElement | null>(null);
  const serviceBookReturnScrollRef = useRef<number | null>(null);
  const serviceBook = activeSheet?.kind === "serviceBook" ? activeSheet : null;
  const expenseSheet = activeSheet?.kind === "expense" ? activeSheet.state : null;
  const bankSession = activeSheet?.kind === "bank" ? activeSheet.session : null;
  const csvOpen = activeSheet?.kind === "csv";
  const hasGarageSheet = activeSheet !== null || carSheetOpen || templatesSheetOpen || maintenanceSheet !== null;
  const anySheetOpen = hasGarageSheet || hasRegisteredSheet;

  const dismissSheet = useCallback((kind: ActiveGarageSheet["kind"]) => {
    setActiveSheet(current => current?.kind === kind ? null : current);
  }, []);

  const setExpenseSheet = useCallback((action: SetStateAction<ExpenseSheetState | null>) => {
    setActiveSheet(current => {
      const expense = current?.kind === "expense" ? current.state : null;
      const next = typeof action === "function" ? action(expense) : action;
      if (next === expense) return current;
      return next === null ? null : { kind: "expense", state: next };
    });
  }, []);

  const setOnboarding = useCallback((step: OnboardingStep | null) => {
    if (step === null) dismissSheet("onboarding");
    else setActiveSheet({ kind: "onboarding", step });
  }, [dismissSheet]);

  const setBankSession = useCallback((session: BankSession | null) => {
    if (session === null) dismissSheet("bank");
    else setActiveSheet({ kind: "bank", session });
  }, [dismissSheet]);

  const setCsvOpen = useCallback((open: boolean) => {
    if (open) setActiveSheet({ kind: "csv" });
    else dismissSheet("csv");
  }, [dismissSheet]);

  const setQueueOpen = useCallback((open: boolean) => {
    if (open) setActiveSheet({ kind: "queue" });
    else dismissSheet("queue");
  }, [dismissSheet]);

  const rememberSheetOpener = useCallback((active: Element | null = document.activeElement) => {
    if (active instanceof HTMLElement && active.closest(".app-canvas")) {
      sheetOpenerRef.current = active;
    }
  }, [sheetOpenerRef]);

  const restoreOpenerFocus = useCallback((ref: { current: HTMLElement | null }) => {
    const opener = ref.current;
    if (!opener) return undefined;
    ref.current = null;
    const target = opener.isConnected ? opener : tabRefs.current[primaryTab];
    target?.focus({ preventScroll: true });
    // WebKit can clear focus when the dismissed lazy fallback leaves the tree.
    const frame = requestAnimationFrame(() => {
      if (document.activeElement === document.body) target?.focus({ preventScroll: true });
    });
    return () => cancelAnimationFrame(frame);
  }, [primaryTab, tabRefs]);

  useLayoutEffect(() => {
    if (anySheetOpen) return;
    return restoreOpenerFocus(sheetOpenerRef);
  }, [anySheetOpen, restoreOpenerFocus, sheetOpenerRef]);

  useEffect(() => {
    if (serviceBook) return;
    if (scrollRef.current && serviceBookReturnScrollRef.current !== null) {
      scrollRef.current.scrollTop = serviceBookReturnScrollRef.current;
      serviceBookReturnScrollRef.current = null;
    }
    return restoreOpenerFocus(serviceBookOpenerRef);
  }, [serviceBook, restoreOpenerFocus, scrollRef]);

  const handleCloseSheets = useCallback(() => {
    setActiveSheet(null);
    closeCarSheet();
    setMaintenanceSheet(null);
    closeTemplates();
    setLinkedItemId(null);
    setLinkedExpenseId(null);
  }, [closeCarSheet, closeTemplates, setLinkedExpenseId, setMaintenanceSheet]);

  const openGarageSheet = useCallback((sheet: ActiveGarageSheet) => {
    rememberSheetOpener();
    handleCloseSheets();
    setActiveSheet(sheet);
  }, [handleCloseSheets, rememberSheetOpener]);

  const handleOpenCheatSheet = useCallback(() => openGarageSheet({ kind: "cheatSheet" }), [openGarageSheet]);
  const handleCloseServiceBook = useCallback(() => dismissSheet("serviceBook"), [dismissSheet]);

  // Import, onboarding, and service book screens register their own back actions.
  const sheetKind = activeSheet?.kind;
  useEffect(() => {
    if (!hasGarageSheet || sheetKind === "serviceBook" || sheetKind === "onboarding" || sheetKind === "bank" || sheetKind === "csv") return;
    return syncTelegramBackButton(true, () => {
      if (sheetKind === "voice" && voiceBack.current) voiceBack.current();
      else if (sheetKind === "expense" && expenseBack.current) expenseBack.current();
      else handleCloseSheets();
    });
  }, [hasGarageSheet, sheetKind, handleCloseSheets, tgReadyTick]);

  const handleOpenCarSheet = useCallback((focus: CarSheetFocus = "odometer", resume?: () => void, abandon?: () => void) => {
    rememberSheetOpener();
    handleCloseSheets();
    openCarSheet(focus, resume, abandon);
  }, [handleCloseSheets, openCarSheet, rememberSheetOpener]);

  const handleOpenProfile = useCallback(() => openGarageSheet({ kind: "profile" }), [openGarageSheet]);

  const handleOpenServiceLog = useCallback((log: ServiceLog) => {
    setServiceLogEverOpened(true);
    openGarageSheet({ kind: "serviceLog", log });
  }, [openGarageSheet]);

  const handleOpenNote = useCallback((note: CarNote) => openGarageSheet({ kind: "note", note }), [openGarageSheet]);

  const handleOpenServiceBook = useCallback(
    (opener: HTMLElement, origin: ServiceBookOrigin = "service") => {
      serviceBookOpenerRef.current = opener;
      serviceBookReturnScrollRef.current = scrollRef.current?.scrollTop ?? null;
      sheetOpenerRef.current = null;
      handleCloseSheets();
      setActiveSheet({ kind: "serviceBook", origin });
    },
    [handleCloseSheets, scrollRef, sheetOpenerRef],
  );

  const handleOpenQueue = useCallback(() => openGarageSheet({ kind: "queue" }), [openGarageSheet]);
  const handleOpenVoice = useCallback((mode: "capture" | "manual" = "manual") => {
    openGarageSheet({ kind: "voice", mode });
  }, [openGarageSheet]);

  const car = details.car;
  const handleOpenWrapped = useCallback((card: WrappedCard) => {
    const photo = car?.coverShareUrl
      ? { url: car.coverShareUrl, focalY: car.photoFocalY, custom: car.coverSource === "custom" }
      : null;
    openGarageSheet({ kind: "wrapped", card, photo });
  }, [openGarageSheet, car]);

  return useMemo(() => ({
    activeSheet, anySheetOpen, dismissSheet, rememberSheetOpener, sheetOpenerRef, handleCloseSheets,
    expenseBack, expenseSheet, setExpenseSheet, voiceBack, handleOpenVoice,
    linkedItemId, setLinkedItemId,
    serviceLogEverOpened, handleOpenServiceLog, handleOpenNote,
    serviceBook, handleOpenServiceBook, handleCloseServiceBook,
    handleOpenCheatSheet, setOnboarding, bankSession, setBankSession, csvOpen, setCsvOpen,
    handleOpenProfile, setQueueOpen, handleOpenQueue, handleOpenWrapped, handleOpenCarSheet,
  }), [
    activeSheet, anySheetOpen, dismissSheet, rememberSheetOpener, sheetOpenerRef, handleCloseSheets,
    expenseSheet, setExpenseSheet, handleOpenVoice, linkedItemId,
    serviceLogEverOpened, handleOpenServiceLog, handleOpenNote,
    serviceBook, handleOpenServiceBook, handleCloseServiceBook,
    handleOpenCheatSheet, setOnboarding, bankSession, setBankSession, csvOpen, setCsvOpen,
    handleOpenProfile, setQueueOpen, handleOpenQueue, handleOpenWrapped, handleOpenCarSheet,
  ]);
}

export type GarageSheetsState = ReturnType<typeof useGarageSheets>;
