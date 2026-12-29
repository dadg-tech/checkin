import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type RefObject } from "react";
import type { CarNote, ServiceLog } from "@shared/types";
import type { ExpenseSheetState } from "../../components/ExpenseSheet.tsx";
import type { useExpenseJournal } from "../expenses/useExpenseJournal.ts";
import type { useGarageMaintenance } from "../maintenance/useGarageMaintenance.ts";
import type { CarSheetFocus, useCarDetails } from "./useCarDetails.ts";
import type { TabId } from "../../lib/tab-memory.ts";
import type { WrappedPhoto } from "../../lib/draw-wrapped.ts";
import type { WrappedCard } from "../../lib/wrapped.ts";
import { syncTelegramBackButton } from "../../lib/telegram.ts";

type PrimaryTab = Exclude<TabId, "journal" | "car">;
export type ServiceBookOrigin = "car" | "service";

interface GarageSheetOptions {
  details: ReturnType<typeof useCarDetails>;
  journal: ReturnType<typeof useExpenseJournal>;
  maintenance: ReturnType<typeof useGarageMaintenance>;
  primaryTab: PrimaryTab;
  tabRefs: RefObject<Partial<Record<PrimaryTab, HTMLButtonElement | null>>>;
  scrollRef: RefObject<HTMLElement | null>;
  tgReadyTick: number;
  hasOpenSheet: boolean;
}

export function useGarageSheets({
  details, journal, maintenance, primaryTab, tabRefs, scrollRef, tgReadyTick, hasOpenSheet,
}: GarageSheetOptions) {
  const { carSheetOpen, closeCarSheet, openCarSheet } = details;
  const { templatesSheetOpen, closeTemplates, showHistory, setHistoryOpen, setLinkedExpenseId } = journal;
  const { maintenanceSheet, setMaintenanceSheet } = maintenance;
  const expenseBack = useRef<(() => void) | null>(null);
  const voiceBack = useRef<(() => void) | null>(null);
  const [expenseSheet, setExpenseSheet] = useState<ExpenseSheetState | null>(null);
  const [voiceSheetOpen, setVoiceSheetOpen] = useState<false | "manual" | "capture">(false);
  const [serviceLogSheet, setServiceLogSheet] = useState<ServiceLog | null>(null);
  const [serviceLogEverOpened, setServiceLogEverOpened] = useState(false);
  const [noteSheet, setNoteSheet] = useState<CarNote | null>(null);
  const [linkedItemId, setLinkedItemId] = useState<number | null>(null);
  const [onboarding, setOnboarding] = useState<"setup" | "aha" | "tour" | null>(null);
  const [queueOpen, setQueueOpen] = useState(false);
  const [csvOpen, setCsvOpen] = useState(false);
  const [bankSession, setBankSession] = useState<{ month?: string } | null>(null);
  const bankOpen = bankSession !== null;
  const [profileOpen, setProfileOpen] = useState(false);
  const [wrapped, setWrapped] = useState<{ card: WrappedCard; photo: WrappedPhoto | null } | null>(null);
  const [serviceBookOpen, setServiceBookOpen] = useState(false);
  const [serviceBookOrigin, setServiceBookOrigin] = useState<ServiceBookOrigin>("service");
  const [cheatSheetOpen, setCheatSheetOpen] = useState(false);

  const sheetOpenerRef = useRef<HTMLElement | null>(null);
  const serviceBookOpenerRef = useRef<HTMLElement | null>(null);
  const serviceBookReturnScrollRef = useRef<number | null>(null);

  const anySheetOpen =
    onboarding !== null ||
    expenseSheet !== null ||
    !!voiceSheetOpen ||
    carSheetOpen ||
    queueOpen ||
    csvOpen ||
    bankOpen ||
    profileOpen ||
    wrapped !== null ||
    maintenanceSheet !== null ||
    serviceLogSheet !== null ||
    noteSheet !== null ||
    templatesSheetOpen ||
    cheatSheetOpen;

  const rememberSheetOpener = useCallback((active: Element | null = document.activeElement) => {
    if (active instanceof HTMLElement && active.closest(".app-canvas")) {
      sheetOpenerRef.current = active;
    }
  }, []);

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
    if (anySheetOpen || hasOpenSheet) return;
    return restoreOpenerFocus(sheetOpenerRef);
  }, [anySheetOpen, hasOpenSheet, restoreOpenerFocus]);

  useEffect(() => {
    if (serviceBookOpen) return;
    if (scrollRef.current && serviceBookReturnScrollRef.current !== null) {
      scrollRef.current.scrollTop = serviceBookReturnScrollRef.current;
      serviceBookReturnScrollRef.current = null;
    }
    return restoreOpenerFocus(serviceBookOpenerRef);
  }, [serviceBookOpen, restoreOpenerFocus, scrollRef]);

  const handleCloseSheets = useCallback(() => {
    setOnboarding(null);
    setBankSession(null);
    setCsvOpen(false);
    setExpenseSheet(null);
    setVoiceSheetOpen(false);
    closeCarSheet();
    setQueueOpen(false);
    setProfileOpen(false);
    setWrapped(null);
    setMaintenanceSheet(null);
    setServiceLogSheet(null);
    setNoteSheet(null);
    setCheatSheetOpen(false);
    closeTemplates();
    setLinkedItemId(null);
    setLinkedExpenseId(null);
  }, [closeCarSheet, closeTemplates, setLinkedExpenseId, setMaintenanceSheet]);

  const closeCheatSheet = useCallback(() => setCheatSheetOpen(false), []);
  const handleOpenCheatSheet = useCallback(() => {
    rememberSheetOpener();
    handleCloseSheets();
    setCheatSheetOpen(true);
  }, [handleCloseSheets, rememberSheetOpener]);

  const handleCloseServiceBook = useCallback(() => {
    setServiceBookOpen(false);
  }, []);

  const closeHistory = useCallback(() => {
    setHistoryOpen(false);
    scrollRef.current?.scrollTo(0, 0);
    scrollRef.current?.focus({ preventScroll: true });
  }, [scrollRef, setHistoryOpen]);

  // Sync native Telegram BackButton when any sheet is open
  useEffect(() => {
    if (serviceBookOpen) {
      return syncTelegramBackButton(true, handleCloseServiceBook);
    }
    if (onboarding || bankOpen || csvOpen) return;
    if (showHistory && !anySheetOpen) return syncTelegramBackButton(true, closeHistory);
    return syncTelegramBackButton(anySheetOpen, () => {
      if (voiceBack.current) voiceBack.current();
      else if (expenseBack.current) expenseBack.current();
      else handleCloseSheets();
    });
  }, [anySheetOpen, serviceBookOpen, onboarding, bankOpen, csvOpen, handleCloseSheets, handleCloseServiceBook, tgReadyTick,
    showHistory, closeHistory]);

  const handleOpenCarSheet = useCallback((focus: CarSheetFocus = "odometer") => {
    rememberSheetOpener();
    handleCloseSheets();
    openCarSheet(focus);
  }, [handleCloseSheets, openCarSheet, rememberSheetOpener]);

  const handleOpenProfile = useCallback(() => {
    rememberSheetOpener();
    handleCloseSheets();
    setProfileOpen(true);
  }, [rememberSheetOpener, handleCloseSheets]);

  const handleOpenServiceLog = useCallback((log: ServiceLog) => {
    rememberSheetOpener();
    handleCloseSheets();
    setServiceLogEverOpened(true);
    setServiceLogSheet(log);
  }, [handleCloseSheets, rememberSheetOpener]);

  const handleOpenNote = useCallback((note: CarNote) => {
    rememberSheetOpener();
    handleCloseSheets();
    setNoteSheet(note);
  }, [handleCloseSheets, rememberSheetOpener]);

  const handleOpenServiceBook = useCallback(
    (opener: HTMLElement, origin: ServiceBookOrigin = "service") => {
      serviceBookOpenerRef.current = opener;
      serviceBookReturnScrollRef.current = scrollRef.current?.scrollTop ?? null;
      handleCloseSheets();
      setServiceBookOrigin(origin);
      setServiceBookOpen(true);
    },
    [handleCloseSheets, scrollRef],
  );

  const handleOpenQueue = useCallback(() => {
    rememberSheetOpener();
    handleCloseSheets();
    setQueueOpen(true);
  }, [rememberSheetOpener, handleCloseSheets]);

  const handleOpenVoice = useCallback((mode: "capture" | "manual" = "manual") => {
    rememberSheetOpener();
    handleCloseSheets();
    setVoiceSheetOpen(mode);
  }, [handleCloseSheets, rememberSheetOpener]);

  const car = details.car;
  const handleOpenWrapped = useCallback((card: WrappedCard) => {
    rememberSheetOpener();
    const photo = car?.coverShareUrl
      ? { url: car.coverShareUrl, focalY: car.photoFocalY, custom: car.coverSource === "custom" }
      : null;
    setWrapped({ card, photo });
  }, [rememberSheetOpener, car]);

  return useMemo(() => ({
    anySheetOpen, rememberSheetOpener, sheetOpenerRef, handleCloseSheets, closeHistory,
    expenseBack, expenseSheet, setExpenseSheet, voiceBack, voiceSheetOpen, setVoiceSheetOpen, handleOpenVoice,
    linkedItemId, setLinkedItemId,
    serviceLogSheet, setServiceLogSheet, serviceLogEverOpened, handleOpenServiceLog,
    noteSheet, setNoteSheet, handleOpenNote,
    serviceBookOpen, serviceBookOrigin, handleOpenServiceBook, handleCloseServiceBook,
    cheatSheetOpen, closeCheatSheet, handleOpenCheatSheet,
    onboarding, setOnboarding, bankSession, setBankSession, csvOpen, setCsvOpen,
    profileOpen, handleOpenProfile, queueOpen, setQueueOpen, handleOpenQueue,
    wrapped, handleOpenWrapped, handleOpenCarSheet,
  }), [
    anySheetOpen, rememberSheetOpener, handleCloseSheets, closeHistory,
    expenseSheet, voiceSheetOpen, handleOpenVoice,
    linkedItemId,
    serviceLogSheet, serviceLogEverOpened, handleOpenServiceLog,
    noteSheet, handleOpenNote,
    serviceBookOpen, serviceBookOrigin, handleOpenServiceBook, handleCloseServiceBook,
    cheatSheetOpen, closeCheatSheet, handleOpenCheatSheet,
    onboarding, bankSession, csvOpen,
    profileOpen, handleOpenProfile, queueOpen, handleOpenQueue,
    wrapped, handleOpenWrapped, handleOpenCarSheet,
  ]);
}

export type GarageSheetsState = ReturnType<typeof useGarageSheets>;
