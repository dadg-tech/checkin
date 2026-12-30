import "../styles/secondary.css";
import { AnimatedMoney, AnimatedOdometer } from "../ui/Number.tsx";
import { StaggerList } from "../lib/motion/StaggerList.tsx";
import { lazy, Suspense, useEffect, useMemo, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { useHorizontalSwipe } from "./useHorizontalSwipe.ts";
import { selectionHaptic } from "../lib/telegram.ts";
import type { CarNote, CarOption, Expense, MaintenanceItem, ParkingSession } from "@shared/types";
import { defaultCarName, displayCarName } from "../lib/car-name.ts";
import { useCarScope } from "../lib/car-scope.ts";
import { useGarageAccess } from "../lib/garage-access.tsx";
import { formatDateRu, todayIso } from "../lib/date.ts";
import { deferredParking, loadDeferredParking, saveDeferredParking } from "../lib/deferred-parking.ts";
import { isActiveUser } from "../lib/queries/keys.ts";
import { locale, t } from "../lib/i18n.ts";
import { formatKopecks, formatLiters, formatOdometerKm, volumeUnit } from "../lib/money.ts";
import { useOfflineQueue } from "../lib/offline-queue-context.tsx";
import { shouldShowStandaloneGoalActivation } from "../lib/onboarding.ts";
import { useParkingClock } from "../lib/use-parking-clock.ts";
import { volumeFactor } from "../lib/regional.ts";
import { useCarPassportQuery, useExpenseHistoryQuery, useMobileRecordsQuery, useOdometerQuery, useParkingMutation, useParkingQuery, useServiceLogsQuery, useSummaryQuery, useTripsQuery } from "../lib/queries.ts";
import { getErrorMessage } from "../lib/api.ts";
import { ActivationGoalPanel } from "../components/ProgressiveOnboarding.tsx";
import { useMobile } from "./context.ts";
import { resolveHomeEmptyState } from "./empty-states.ts";
import { CarNoteSheet } from "./DocumentInboxSheet.tsx";
import { Documents, type DocumentsRequest } from "./Documents.tsx";
import { PendingDraftsQueue } from "./PendingDraftsQueue.tsx";
import { captureAnchor } from "../lib/motion/sharedElement.ts";
import { prefersReducedMotion } from "../lib/motion.ts";
import { GarageOrder } from "./GarageOrder.tsx";
import { Events } from "./Events.tsx";
import { hasTelemetryReadings, HomeTelemetryReadings } from "./HomeTelemetry.tsx";
import { isMoneyRefund, moneyCategories, moneyDay, moneyOperationCount, signedMoneyAmount } from "./MoneyData.ts";
import { detectAccountingGaps } from "../lib/accounting-gaps.ts";
import { hasFreshMileage, isPlanTask, serviceDay } from "./ServiceData.ts";
import { useLatestTelemetry } from "./telemetry.ts";
import { Glyph, MobileSheet } from "./ui.tsx";
import { HeroImage } from "../ui/HeroImage.tsx";
import { VehicleViewer, homeVehicleImage } from "./VehicleViewer.tsx";
import "./Home.css";

const statusPanel = "auto-start home-data-status flex flex-wrap items-center justify-between gap-x-3 gap-y-2";
const statusCopy = "home-data-status-copy flex min-w-0 flex-[1_1_180px] items-center gap-2";
const MoneyExpenseDetails = lazy(() => import("./MoneyExpenseDetails.tsx").then(m => ({ default: m.MoneyExpenseDetails })));
const RoadTripDetails = lazy(() => import("./RoadTripDetails.tsx").then(m => ({ default: m.RoadTripDetails })));

const clock = new Intl.DateTimeFormat(locale, { hour: "2-digit", minute: "2-digit" });

function QuickAction({ icon, label, onClick }: { icon: string; label: string; onClick: () => void }) {
  return <button type="button" className="home-quick-action" aria-haspopup="dialog" onClick={onClick}>
    <span className="home-quick-circle" data-icon={icon}><Glyph name={icon} /></span>
    <span className="home-quick-label">{label}</span>
  </button>;
}

function ParkingCard({ parking, offline, canWrite, onOpen }: { parking: ParkingSession; offline: boolean; canWrite: boolean; onOpen: () => void }) {
  const { notify } = useMobile();
  const { canChangeRecord } = useGarageAccess();
  const { userId, carId } = useCarScope();
  const client = useQueryClient();
  const mutation = useParkingMutation();
  const now = useParkingClock(!offline);
  const timed = Boolean(parking.expiresAt);
  const seconds = parking.expiresAt ? Math.ceil((Date.parse(parking.expiresAt) - now) / 1000) : Math.floor((now - Date.parse(parking.startedAt)) / 1000);
  const value = Math.max(0, seconds);
  const parts = [Math.floor(value / 60) % 60, value % 60].map(part => String(part).padStart(2, "0"));
  if (value >= 3600) parts.unshift(String(Math.floor(value / 3600)));
  const pending = mutation.isPending;
  const quick = canWrite && !offline && canChangeRecord(parking.createdBy);
  const [confirmFinish, setConfirmFinish] = useState(false);
  function extend() {
    if (pending) return;
    setConfirmFinish(false);
    mutation.mutate(
      { kind: "update", id: parking.id, body: parking.expiresAt ? { extendMinutes: 15 } : { durationMinutes: 15 } },
      {
        onSuccess: () => notify(t("Home.parkingExtended")),
        onError: error => notify(getErrorMessage(error)),
      },
    );
  }
  async function finish(later: boolean) {
    if (pending) return;
    try {
      const saved = await mutation.mutateAsync({ kind: "finish", id: parking.id });
      if (!isActiveUser(client, userId)) return;
      if (later && saved.expenseId === null && saved.endedAt) {
        const reminders = loadDeferredParking(userId, carId).filter(item => item.id !== saved.id);
        const stored = saveDeferredParking(userId, carId, [deferredParking(saved, saved.endedAt), ...reminders]);
        notify(stored ? t("Home.parkingDeferred") : t("Parking.theBrowserCouldNotSaveTheParkingReminder"));
      } else {
        notify(saved.expenseId === null ? t("Parking.parkingEndedWithoutAnExpense") : t("Parking.parkingEnded"));
      }
    } catch (error) {
      notify(getErrorMessage(error));
    }
  }
  return <div className="road-parking grid-cols-1">
    <button className="road-parking-main relative grid min-h-[52px] w-full content-center gap-[5px] text-start" type="button" onClick={onOpen}>
      <span className="road-place"><Glyph name="parking" /> {parking.spotNote || parking.zoneCode || t("Home.parking")}</span>
      <span className={offline ? "road-time home-parking-cached" : "road-time"} data-urgent={!offline && timed && seconds <= 600 ? "" : undefined} aria-live="off">
        {offline ? t("Home.lastKnownLocation") : <>
          {timed ? seconds > 0 ? t("Home.remaining") : t("Home.timeExpired") : t("Home.parked")}{!timed || seconds > 0 ? " " + parts.join(":") : ""}
        </>}
      </span>
      <span className="road-pin" aria-hidden="true" /><Glyph name="chevron-right" className="sm" />
    </button>
    {quick && <div className="road-parking-actions relative flex flex-wrap gap-2" role="group" aria-label={t("Home.parkingQuickActions")}>
      <button className="min-h-tap flex-1 rounded-control whitespace-nowrap" type="button" disabled={pending} aria-busy={pending || undefined} onClick={extend}>{t("Home.extendParking15Min")}</button>
      <button className="min-h-tap flex-1 rounded-control whitespace-nowrap" type="button" disabled={pending} aria-busy={pending || undefined}
        aria-expanded={parking.expenseId === null ? confirmFinish : undefined}
        onClick={() => confirmFinish && parking.expenseId !== null ? void finish(false) : setConfirmFinish(!confirmFinish)}>
        {confirmFinish ? parking.expenseId === null ? t("ParkingSheet.cancel") : t("FamilyAccessSection.confirm") : t("Home.finishParking")}
      </button>
      {confirmFinish && parking.expenseId === null && <>
        <button className="min-h-tap basis-full rounded-control" type="button" disabled={pending} onClick={() => { setConfirmFinish(false); onOpen(); }}>{t("AccountingGapBanner.addExpense")}</button>
        <button className="min-h-tap basis-full rounded-control" type="button" disabled={pending} onClick={() => void finish(true)}>{t("Home.recordLater")}</button>
        <button className="min-h-tap basis-full rounded-control" type="button" disabled={pending} onClick={() => void finish(false)}>{t("Home.finishWithoutExpense")}</button>
      </>}
    </div>}
  </div>;
}

// Reveal the dashboard in one step so late answers do not push blocks around, but never wait on a slow request for long.
const settleLimitMs = 1500;

function useSettled(carId: number, loading: boolean) {
  const [settledCar, setSettledCar] = useState<number | null>(null);
  useEffect(() => {
    if (settledCar === carId) return;
    const timer = window.setTimeout(() => setSettledCar(carId), loading ? settleLimitMs : 0);
    return () => window.clearTimeout(timer);
  }, [carId, loading, settledCar]);
  return settledCar === carId || !loading;
}

function homeTaskStatus(task: MaintenanceItem, hasMileage: boolean, staleMileage: boolean) {
  if (!staleMileage || task.dueOdometerKm == null) return task.status;
  // A reached limit is still meaningful; an old reading cannot predict what's next.
  const km = hasMileage ? task.kmRemaining : null;
  const days = task.daysRemaining;
  if ((km != null && km < 0) || (days != null && days < 0)) return "overdue";
  return km === 0 || (days != null && days <= task.remindDaysBefore) ? "due_soon" : "ok";
}

function observeFirstRecord(button: HTMLButtonElement | null) {
  if (!button) return;
  const root = button.closest(".mobile-scroll");
  if (!root) return;
  const dock = root.nextElementSibling;
  const bottom = dock ? root.getBoundingClientRect().bottom - dock.getBoundingClientRect().top : 0;
  const observer = new IntersectionObserver(([entry]) => {
    if (!entry) return;
    if (entry.isIntersecting && dock?.querySelector(".tab-plus:focus:not([aria-expanded=true])")) {
      button.focus({ preventScroll: true });
    }
    button.toggleAttribute("data-first-record-visible", entry.isIntersecting);
  }, { root, rootMargin: `0px 0px -${Math.max(0, bottom)}px` });
  observer.observe(button);
  return () => observer.disconnect();
}

export default function Home({ cars, onSelectCar }: { cars: CarOption[]; onSelectCar: (id: number, focusSwitcher?: boolean, direction?: -1 | 1) => void }) {
  const mobile = useMobile();
  const { car, journal, maintenance, forms, sheets, isArchived, isOnline, readOnly, canAddExpense } = mobile;
  const { canWriteNonFuel, fuelOnly } = useGarageAccess();
  const { carId, currency, userId } = useCarScope();
  const { operations } = useOfflineQueue();
  const activeCars = cars.filter(option => !option.archivedAt && !option.onboardingPending);
  const position = activeCars.findIndex(option => option.id === carId);
  const canSwipe = mobile.platform === "mobile" && activeCars.length > 1 && position >= 0;
  const swipe = useHorizontalSwipe(canSwipe, step => {
    const next = activeCars[(position + step + activeCars.length) % activeCars.length];
    if (!next) return;
    selectionHaptic();
    onSelectCar(next.id, false, step > 0 ? 1 : -1);
  });
  const [showTelemetry, setShowTelemetry] = useState(false);
  const [editing, setEditing] = useState(false);
  const [documentRequest, setDocumentRequest] = useState<DocumentsRequest | null>(null);
  const [note, setNote] = useState<CarNote | null>(null);
  const [selectedExpense, setSelectedExpense] = useState<Expense | null>(null);
  const [linkedTrip, setLinkedTrip] = useState<number | null>(null);
  const expenseOpener = useRef<HTMLButtonElement>(null);
  const carPicker = useRef<HTMLButtonElement>(null);
  const records = useMobileRecordsQuery();
  const summary = useSummaryQuery(journal.overviewMonth);
  const expenses = useExpenseHistoryQuery(true);
  const odometer = useOdometerQuery(true);
  const service = useServiceLogsQuery(true);
  const passport = useCarPassportQuery(true);
  const parking = useParkingQuery(carId);
  const trips = useTripsQuery(true, !isArchived);
  const telemetry = useLatestTelemetry();
  const sample = hasTelemetryReadings(telemetry.data) ? telemetry.data : null;
  const activeParking = isArchived ? null : parking.data?.active;
  const trip = isArchived ? null : trips.data?.items.find(item => !item.endDate);
  const name = displayCarName(car.name);
  const cover = homeVehicleImage(car);
  const notes = records.data?.notes ?? [];
  const plan = maintenance.maintenanceQuery.data?.items;
  const issues = maintenance.issuesQuery.data?.items;
  const lastFuel = expenses.data?.items.find(item => item.category === "fuel" && !isMoneyRefund(item));
  const liters = lastFuel?.liters ?? 0;
  const month = summary.isPlaceholderData ? undefined : summary.data;
  const monthKm = month?.distanceKm ?? 0;
  const today = todayIso();
  const coverageGap = useMemo(() => detectAccountingGaps({
    expenses: expenses.data?.items ?? [],
    readings: odometer.data?.items ?? [],
    today,
    historyTruncated: (expenses.data?.items.length ?? 0) >= 100,
  }), [expenses.data?.items, odometer.data?.items, today]);
  const hasExpenses = Boolean(expenses.data?.items.length);
  const coverageText = coverageGap?.kind === "odometer_without_fuel" ? t("Home.spendingCoverageOdometerGap")
    : coverageGap ? t("Home.spendingCoverageNoRecent")
    : hasExpenses ? t("Home.spendingCoverageUpToDate") : t("Home.spendingCoverageEmpty");
  const coverageStatus = <>
    <Glyph name={coverageGap ? "alert" : "check"} />
    <span>{t("Home.spendingCoverage")}<small>{coverageText}</small></span>
  </>;
  const days = Number(today.slice(-2));
  const spending = month?.overviewTotalKopecks ?? month?.totalKopecks;
  const latestExpense = expenses.data?.items[0] ?? month?.recentExpenses?.[0];
  const latestCategory = latestExpense ? moneyCategories[latestExpense.category] : undefined;
  const hasMileage = car.odometerKm > 0 || car.odometerUpdatedAt != null;
  const staleMileage = !hasFreshMileage(car.odometerUpdatedAt);
  const canWrite = canWriteNonFuel && !isArchived;
  const access = isArchived ? t("Home.archivedVehicleReadOnly")
    : fuelOnly ? [t("FamilyAccessSection.roleFuelOnly"), car.ownerDisplayName].filter(Boolean).join(" · ")
    : readOnly ? t("Home.readOnly") : car.accessRole === "editor"
      ? [t("Home.familyAccess"), car.ownerDisplayName].filter(Boolean).join(" · ") : null;
  const setup = canWrite && isOnline ? mobile.openSetup : undefined;
  const firstUseQueries = [records, expenses, service, maintenance.maintenanceQuery, maintenance.issuesQuery];
  const homeQueries = isArchived ? [...firstUseQueries, summary] : [...firstUseQueries, summary, parking, trips];
  // Paused and failed requests are not loading, so offline and error states show at once.
  const settled = useSettled(carId, [...homeQueries, odometer, passport].some(query => query.isLoading));
  const missing = homeQueries.filter(query => query === summary ? !month : query.data === undefined);
  const retry = missing.filter(query => query.isError);
  const hasPausedOffline = missing.some(query => query.isPaused);
  const hasHistory = Boolean(month?.availableMonths.length || month?.entryCount || month?.recentExpenses?.length || expenses.data?.items.length ||
    notes.length || service.data?.items.length || plan?.length || issues?.length);
  const hasQueuedEntries = operations.some(
    operation => operation.carId === carId && operation.userId === userId && operation.state.status !== "synced",
  );
  const homeState = resolveHomeEmptyState({
    isOnline,
    canWrite,
    hasMonth: Boolean(month),
    monthHasEntries: Boolean(month && (month.entryCount > 0 || month.recentExpenses?.length)),
    hasHistory,
    hasQueuedEntries,
    allFirstUseLoaded: firstUseQueries.every(query => query.data !== undefined),
    hasMissingData: missing.length > 0,
    hasRetryableError: retry.length > 0,
    hasLoading: missing.some(query => query.isPending),
    hasPausedOffline,
  });
  const emptyMonth = homeState.empty === "empty_month";
  const showGoal = canWrite && shouldShowStandaloneGoalActivation(mobile.goalActivation.state, mobile.goalActivation.options.length > 0);
  const docItems = plan?.filter(item => item.kind === "document") ?? [];
  const serviceTasks = plan?.filter(isPlanTask);
  const issue = !isArchived && issues?.find(issue => issue.status === "open" && issue.severity === "high");
  let task: MaintenanceItem | undefined;
  let taskStatus: "ok" | "overdue" | "due_soon" = "ok";
  if (!isArchived) for (const candidate of serviceTasks ?? []) {
    if (issue && issue.maintenanceItemId === candidate.id) continue;
    const status = homeTaskStatus(candidate, hasMileage, staleMileage);
    if (status !== "ok" && (taskStatus === "ok" || status === "overdue")) {
      task = candidate;
      taskStatus = status;
      if (status === "overdue") break;
    }
  }
  const dueTask = task;
  const nextTask = !isArchived ? dueTask ?? serviceTasks
    ?.filter(item => (item.dueDate || item.dueOdometerKm != null) && (!issue || issue.maintenanceItemId !== item.id))
    .sort((a, b) => (a.daysRemaining ?? Infinity) - (b.daysRemaining ?? Infinity) ||
      (a.dueOdometerKm ?? Infinity) - (b.dueOdometerKm ?? Infinity))[0] : undefined;
  const nextDeadline = nextTask && [nextTask.dueDate && serviceDay(nextTask.dueDate),
    nextTask.dueOdometerKm != null && formatOdometerKm(nextTask.dueOdometerKm)].filter(Boolean).join(" · ");
  const noPlan = !isArchived && hasHistory && serviceTasks?.length === 0;
  const oil = !isArchived && serviceTasks?.find(item => item.dueOdometerKm != null && /масл.*двиг|двиг.*масл|моторн.*масл|engine oil|^(замена масла|oil change)$/iu.test(item.title.trim()));
  const oilTarget = oil && oil.id !== nextTask?.id && oil.id !== task?.id && (!issue || oil.id !== issue.maintenanceItemId) && hasMileage && !staleMileage ? oil.dueOdometerKm : null;
  const oilProgress = oil && oil.kmRemaining != null && oil.intervalKm ? Math.min(100, Math.max(0, 100 * (1 - oil.kmRemaining / oil.intervalKm))) : 0;
  const fuelCurrency = lastFuel?.ledgerCurrency ?? currency;
  const unitPrice = lastFuel && liters > 0
    ? formatKopecks(Math.round(lastFuel.amountKopecks * volumeFactor / liters), { currency: fuelCurrency, alwaysShowKopecks: true }) + "/" + volumeUnit()
    : null;

  function showMap(photo: HTMLButtonElement) {
    if (mobile.platform === "mobile" && !prefersReducedMotion()) captureAnchor("vehicle-stage", photo);
    mobile.openVehicleView("diagram", null);
  }

  function closeExpense(restoreFocus: boolean) {
    setSelectedExpense(null);
    setLinkedTrip(null);
    if (restoreFocus) requestAnimationFrame(() => {
      if (document.activeElement === document.body) (expenseOpener.current ?? carPicker.current)?.focus({ preventScroll: true });
    });
  }

  function noteBlock(kind: "note" | "issue") {
    const rows = notes.filter(record => record.kind === kind);
    return rows.length > 0 && <section className="auto-section home-notes" key={kind}><div className="auto-section-title"><h2>{kind === "note" ? t("Home.notes") : t("Home.issues")}</h2></div>
      {rows.map(record => <button type="button" className="auto-row" key={record.id} onClick={() => setNote(record)}><Glyph name={kind === "note" ? "doc" : "alert"} /><span className="note-excerpt">{record.text || record.fileName}<small>{[kind === "issue" && t("Home.issue").trim(), clock.format(new Date(record.createdAt)), record.fileName && t("Home.attachment").trim()].filter(Boolean).join(" · ")}</small></span><Glyph name="chevron-right" className="sm" /></button>)}
    </section>;
  }

  const compactMobile = mobile.platform === "mobile";
  const VehicleHeading = compactMobile ? "h1" : "h2";
  const showLastFuel = Boolean(lastFuel) && !compactMobile;
  const showDailySpending = spending !== undefined && spending !== 0 && !compactMobile;
  const showEmptyMonthTile = emptyMonth && !compactMobile;
  const hasSummaryHighlights = oilTarget != null || showDailySpending || showLastFuel || showEmptyMonthTile || (!isArchived && sample);
  const topCategories = useMemo(() => {
    const list = (month?.byCategory ?? []).filter(item => item.totalKopecks > 0);
    return [...list].sort((a, b) => b.totalKopecks - a.totalKopecks).slice(0, 3);
  }, [month?.byCategory]);
  const maxCategoryTotal = topCategories[0]?.totalKopecks || 1;
  const firstUse = homeState.empty === "first_write" || homeState.empty === "first_readonly";
  const showCoverage = !compactMobile && !firstUse && expenses.data !== undefined && !expenses.isPlaceholderData;

  const blocks = {
    tasks: ((issue && nextTask) || noPlan) && <section className="home-attention mb-2 grid gap-2" aria-label={t("Home.upcomingTasks")}>
      {issue && nextTask && <button type="button" className="auto-row home-attention-row" data-tone={taskStatus === "overdue" ? "urgent" : taskStatus === "due_soon" ? "soon" : undefined} onClick={() => forms.openMaintenanceItem(nextTask)}><Glyph name={taskStatus === "overdue" ? "alert" : "wrench"} /><span><b>{nextTask.title}</b><small>{taskStatus === "overdue" ? t("Home.serviceOverdue") : taskStatus === "due_soon" ? t("Home.serviceDueSoon") : t("Home.nextService")}{nextDeadline && " · " + nextDeadline}</small></span><Glyph name="chevron-right" className="sm" /></button>}
      {noPlan && <button type="button" className="auto-row home-attention-row" onClick={() => mobile.navigate("service")}><Glyph name="wrench" /><span><b>{t("Home.noMaintenancePlan")}</b><small>{canWriteNonFuel ? t("Home.noMaintenancePlanHint") : t("Home.openService")}</small></span><Glyph name="chevron-right" className="sm" /></button>}
    </section>,
    summary: (hasSummaryHighlights || showCoverage) && <>
      {hasSummaryHighlights && <StaggerList className="auto-highlights" aria-label={t("Home.aboutTheCar2")}>
        {oilTarget != null && <button type="button" onClick={() => mobile.navigate("service")}>
          <span><i className="task-gauge" aria-hidden="true"><Glyph name="wrench" /><svg viewBox="0 0 40 40"><circle cx="20" cy="20" r="18" /><circle cx="20" cy="20" r="18" pathLength="100" strokeDasharray={oilProgress + " 100"} /></svg></i>{t("Home.oilChange")}</span>
          <strong>{formatOdometerKm(oilTarget)}</strong><small>{t("Home.odometerAtService")}</small></button>}
        {showDailySpending && <button type="button" onClick={() => { journal.setMonth(journal.overviewMonth); mobile.navigate("expenses"); }}><span><Glyph name="chart" className="daily-spending" /> {t("Home.perDay")}</span><strong><AnimatedMoney kopecks={Math.round(spending / days)} currency={currency} /></strong><small>{t("Home.thisMonth2")}</small></button>}
        {showEmptyMonthTile && <button type="button" className="home-empty-month" data-route-opener="empty-month" onClick={() => mobile.openJournal()}><span><Glyph name="receipt" /> {t("Home.noEntriesThisMonth")}</span><small>{t("Home.operationsJournal")}</small></button>}
        {showLastFuel && lastFuel && <button ref={expenseOpener} className="last-refuel" type="button" aria-haspopup="dialog" onClick={event => {
          expenseOpener.current = event.currentTarget;
          if (mobile.platform === "mobile") captureAnchor("expense-detail", event.currentTarget);
          setSelectedExpense(lastFuel);
        }}>
          <span><Glyph name="fuel" /> {t("Home.lastRefuel")}</span>
          <strong><AnimatedMoney kopecks={lastFuel.amountKopecks} currency={fuelCurrency} /></strong>
          <small>{[moneyDay(lastFuel.date, today, lastFuel.datePrecision), liters > 0 && formatLiters(liters), unitPrice ?? lastFuel.comment].filter(Boolean).join(" · ")}</small>
        </button>}
        {!isArchived && sample && <button className="home-telemetry" type="button" aria-haspopup="dialog" onClick={() => setShowTelemetry(true)}>
          <span className="flex items-center gap-x-[6px] gap-y-[2px]"><Glyph name="gauge" /> {t("Home.latestReading")}</span><HomeTelemetryReadings reading={sample} />
        </button>}
      </StaggerList>}
      {showCoverage && (coverageGap && mobile.openBank
        ? <button type="button" className="auto-row home-coverage" data-tone="warning" onClick={() => mobile.openBank?.()}>
          {coverageStatus}<Glyph name="chevron-right" className="sm" />
        </button>
        : <div className="auto-row home-coverage" data-tone={coverageGap ? "warning" : undefined}>{coverageStatus}</div>)}
    </>,
    documents: <Documents key={carId} records={records} passport={passport} documents={docItems} request={documentRequest} clearRequest={() => setDocumentRequest(null)} />,
    notes: noteBlock("note"),
    issues: noteBlock("issue"),
  };
  const canArrange = compactMobile && Object.values(blocks).filter(Boolean).length > 1;

  return <div className="home-dashboard contents grid-cols-2 content-start items-start gap-4">
    <Events key={carId} sources={[records, passport, maintenance.maintenanceQuery, maintenance.issuesQuery, ...(isArchived ? [] : [parking, trips])]}
        records={records.data} parking={activeParking} trip={trip} policies={passport.data?.insurancePolicies} items={plan} onOpenDocument={setDocumentRequest} />
    <header className="auto-head relative isolate grid items-center gap-x-[10px] gap-y-1 overflow-hidden px-4 py-3" {...swipe}>
      <div className="auto-id col-start-1 row-start-1 min-w-0">
        <div className="auto-id-row flex items-center justify-between gap-2">
          <VehicleHeading className="min-w-0"><button className="inline-flex items-center min-h-tap max-w-full wrap-anywhere" ref={node => {
            carPicker.current = node;
            // The phone layout has no profile button, so leaving the admin area returns focus here.
            if (compactMobile) mobile.profileRef(node);
          }} type="button" aria-haspopup="dialog" aria-description={t("Home.chooseVehicle")} onClick={mobile.openGarage}><span>{name}</span></button></VehicleHeading>
          {canArrange && <button type="button" className="auto-arrange-btn grid size-tap flex-none place-items-center rounded-circle"
            aria-haspopup="dialog" aria-label={t("Home.arrange")} title={t("Home.arrange")} onClick={() => setEditing(true)}>
            <Glyph name="sort" className="sm" />
          </button>}
        </div>
        <p className="auto-fact line-clamp-2 min-h-[18px] wrap-anywhere leading-[1.35]">{[car.spec || car.bodyCode, car.plate].filter(Boolean).join(" · ") || (canWrite && car.name === defaultCarName ? t("Home.specifyModel") : "")}</p>
        {settled && homeState.empty === "first_write" && setup && <button type="button" className="auto-setup-link min-h-tap text-start" onClick={setup}>
          {t("Home.setUpVehicle")}
        </button>}
        {access && <p className="home-access mt-[3px] leading-[1.35]" role="status">{access}</p>}
      </div>
      <button className="auto-mileage col-start-1 row-start-2 grid min-h-tap min-w-0 grid-cols-1 content-center items-center gap-[2px] text-start wrap-anywhere" type="button" aria-haspopup="dialog" aria-description={canWriteNonFuel ? t("CarHeroCard.updateMileage") : t("CarHeroCard.mileageHistory")} onClick={() => sheets.handleOpenCarSheet("odometer")}>
        <span className="mileage-label flex flex-wrap items-center gap-x-[6px] gap-y-[2px]">
          <span className="flex items-center gap-x-[6px] gap-y-[2px]"><Glyph name="gauge" className="sm" />{t("Home.mileage")}</span>
          {car.odometerUpdatedAt && <time className="tnum" dateTime={car.odometerUpdatedAt}>{formatDateRu(car.odometerUpdatedAt, Number(today.slice(0, 4)))}</time>}
        </span>
        <strong className="tnum flex flex-wrap items-baseline" data-long={car.odometerKm > 99999 ? "" : undefined}>{hasMileage ? <AnimatedOdometer km={car.odometerKm} /> : canWriteNonFuel ? t("Home.setMileage") : t("Home.noData")}</strong>
        {hasMileage && monthKm > 0 && <span className="mileage-month">+{formatOdometerKm(monthKm)} {t("Home.thisMonth")}</span>}
        {hasMileage && staleMileage && <span className="home-stale-mileage">{t("Home.mileageIsOutOfDate")}</span>}
      </button>
      <button className="auto-photo col-start-2 row-start-1 row-end-3 grid w-full min-w-0 place-items-center select-none" type="button" data-route-opener="map" onClick={event => showMap(event.currentTarget)}
        aria-label={t("VehicleViewer.systemsMap") + " · " + t("CarHeroCard.openCarParts") + " · " + name}>
        {cover ? <HeroImage className="size-full min-h-0 object-contain" key={cover} src={cover} fallback={<Glyph name="car" />} draggable={false}
          data-custom={car.coverSource === "custom" || car.photoUrl ? "" : undefined} /> : <Glyph name="car" />}
        <span className="auto-map-label">{t("VehicleViewer.systemsMap")}</span>
      </button>
      {!settled ? null : issue ? <button type="button" className="auto-next col-span-full mt-1 flex min-h-tap items-center gap-3 text-start" data-tone="overdue" onClick={() => forms.serviceControls.onOpenIssue(issue)}>
        <Glyph name="alert" className="sm" />
        <span className="min-w-0 flex-1 wrap-anywhere"><small className="block text-caption">{t("Home.highPriorityIssue")}</small>
          <b>{issue.title}</b></span><Glyph name="chevron-right" className="sm" />
      </button> : nextTask && <button type="button" className="auto-next col-span-full mt-1 flex min-h-tap items-center gap-3 text-start" data-tone={taskStatus} onClick={() => forms.openMaintenanceItem(nextTask)}>
        <Glyph name={taskStatus === "overdue" ? "alert" : "wrench"} className="sm" />
        <span className="min-w-0 flex-1 wrap-anywhere"><small className="block text-caption">{taskStatus === "overdue" ? t("Home.serviceOverdue") : taskStatus === "due_soon" ? t("Home.serviceDueSoon") : t("Home.nextService")}{nextDeadline && " · " + nextDeadline}</small>
          <b>{nextTask.title}</b></span><Glyph name="chevron-right" className="sm" />
      </button>}
      <div role="group" aria-label={name} className="auto-references col-span-full mt-2 grid grid-cols-3 gap-2">
        <button type="button" className="vehicle-action" onClick={event => sheets.handleOpenServiceBook(event.currentTarget, "car")}>
          <Glyph name="journal" />{t("ServiceBook.serviceBook")}
        </button>
        <button type="button" className="vehicle-action" aria-haspopup="dialog" onClick={() => sheets.handleOpenCarSheet("passport")}>
          <Glyph name="doc" />{t("CarPassportSection.vehiclePassport")}
        </button>
        <button type="button" className="vehicle-action" aria-haspopup="dialog" onClick={sheets.handleOpenCheatSheet}>
          <Glyph name="checklist" />{t("More.oilsBulbsAndTires")}
        </button>
      </div>
      {canSwipe && <div className="car-position pointer-events-none absolute bottom-[7px] left-1/2 flex gap-2" aria-hidden="true">
        {activeCars.map(option => <i className="size-[5px] rounded-control" key={option.id} data-current={option.id === carId || undefined} />)}
      </div>}
    </header>
    <PendingDraftsQueue />
    {!settled ? <div className="home-settling grid gap-3" role="status">
      <span className="sr-only">{t("Home.loadingRecords")}</span>
      <div className="skeleton-card skeleton-list" aria-hidden="true" /><div className="skeleton-card skeleton-list" aria-hidden="true" />
    </div> : <>
    {homeState.status === "offline" ? <section className={statusPanel} data-status="offline"><div className={statusCopy}><Glyph name="info" className="sm" /><p role="status">{t("Home.someDataIsUnavailableOffline")}</p></div></section>
      : homeState.status === "error" ? <section className={statusPanel} data-status="error"><div className={statusCopy}><Glyph name="alert" className="sm" /><p role="status">{!month && summary.isError ? t("Home.couldnTLoadTheSpendingSummary") : t("Home.couldnTLoadAllRecords")}</p></div><button type="button" className="btn-ghost" disabled={retry.some(query => query.isFetching)} aria-busy={retry.some(query => query.isFetching) || undefined} onClick={() => { for (const query of retry) void query.refetch(); }}>{t("Home.tryAgain")}</button></section>
      : homeState.status === "loading" && <section className={statusPanel} data-status="loading"><div className={statusCopy}><Glyph name="clock" className="sm" /><p role="status">{t("Home.loadingRecords")}</p></div></section>}
    {(activeParking || trip) && <section className="road-now" aria-label={t("Home.now")}>
      {activeParking && <ParkingCard key={activeParking.id} parking={activeParking} offline={!isOnline} canWrite={canWriteNonFuel} onOpen={mobile.openParking} />}
      {trip && <button className="auto-row road-trip" type="button" data-route-opener="trip" onClick={() => mobile.navigate("road")}><Glyph name="map" /><span><b>{trip.name || t("Home.currentTrip")}</b><small>{canWrite ? t("Home.continueTrip") : t("Home.openTrip")}</small></span><Glyph name="chevron-right" className="sm" /></button>}
    </section>}
    {(!firstUse || fuelOnly) && canAddExpense && !isArchived && <section className="home-quick-carousel" aria-label={t("OverviewTab.quickActions")}>
      {canWriteNonFuel && <QuickAction icon="plus" label={t("ExpenseSheet.expense")} onClick={() => mobile.openExpense()} />}
      {canWriteNonFuel && isOnline && <QuickAction icon="camera" label={t("Workspace.camera")} onClick={() => mobile.openComposer("camera")} />}
      {canWriteNonFuel && <QuickAction icon="drop" label={t("MoneyData.carWash")} onClick={() => mobile.openExpenseCategory("wash")} />}
      {canWriteNonFuel && <QuickAction icon="parking" label={t("Home.parking")} onClick={mobile.openParking} />}
      <QuickAction icon="fuel" label={t("MoneyData.fuel")} onClick={() => mobile.openComposer("text", "fuel")} />
      {canWriteNonFuel && <QuickAction icon="compose" label={t("Home.note")} onClick={() => mobile.openComposer("text", "note")} />}
    </section>}
    {!firstUse && <section className="home-month-card" aria-label={t("ExpensesTab.monthlyTotal")}>
      <button type="button" className="home-month-head" onClick={() => { journal.setMonth(journal.overviewMonth); mobile.navigate("expenses"); }}>
        <span className="home-month-head-copy">
          <span className="home-month-title">{t("ExpensesTab.monthlyTotal")}</span>
          <span className="home-month-sub">
            {spending === undefined ? t("Home.noData") : <AnimatedMoney kopecks={spending} currency={currency} />}
            {month && month.entryCount > 0 && <> · {moneyOperationCount(month.entryCount)}</>}
          </span>
        </span>
        {topCategories.length > 0
          ? <span className="home-month-bars" aria-hidden="true">
              {topCategories.map(item => {
                const cat = moneyCategories[item.category];
                const height = Math.round(28 + (item.totalKopecks / maxCategoryTotal) * 18);
                return <span className="home-month-bar" key={item.category} data-category={item.category} style={{ height: `${height}px` }}>
                  <Glyph name={cat.glyph} className="sm" />
                </span>;
              })}
            </span>
          : <span className="home-month-total"><Glyph name="chevron-right" className="sm" /></span>}
      </button>
      {latestExpense && latestCategory
        ? <button type="button" className="home-month-latest" onClick={event => {
            if (!latestExpense) return;
            expenseOpener.current = event.currentTarget;
            if (mobile.platform === "mobile") captureAnchor("expense-detail", event.currentTarget);
            setSelectedExpense(latestExpense);
          }}>
            <span className="home-month-latest-ico" style={{ color: latestCategory.color }}><Glyph name={latestCategory.glyph} /></span>
            <span className="home-month-latest-copy">
              <span className="home-month-latest-title">{latestExpense.comment || latestCategory.label}</span>
              <span className="home-month-latest-date">{moneyDay(latestExpense.date, today, latestExpense.datePrecision)}</span>
            </span>
            <AnimatedMoney kopecks={signedMoneyAmount(latestExpense)} currency={latestExpense.ledgerCurrency ?? currency} />
          </button>
        : emptyMonth && <button type="button" className="home-month-latest home-month-empty" data-route-opener="empty-journal" onClick={() => mobile.openJournal()}>
            <span className="home-month-latest-title">{t("Home.noEntriesThisMonth")}</span>
            <Glyph name="chevron-right" className="sm" />
          </button>}
    </section>}
    {homeState.empty === "first_write" ? <section className="auto-start home-first"><h2>{t("Home.firstRecord")}</h2>
      <p>{t("Home.logAnExpenseOrTakeAPhotoOf")}</p>
      <div className="home-start-actions mt-4 grid max-w-[440px] gap-2"><button ref={mobile.platform === "mobile" ? observeFirstRecord : undefined} className="btn-primary" type="button" onClick={() => mobile.openComposer()}><Glyph name="compose" /> {t("Home.createRecord")}</button>
        <div className="home-capture-actions col-span-full grid grid-cols-3 gap-1" role="group" aria-label={t("Home.quickCapture")}>
          <button className="btn-ghost" type="button" onClick={() => mobile.openComposer("camera")}><Glyph name="camera" /> {t("Home.captureCamera")}</button>
          <button className="btn-ghost" type="button" onClick={() => mobile.openComposer("voice")}><Glyph name="mic" /> {t("Home.captureVoice")}</button>
          <button className="btn-ghost" type="button" onClick={() => mobile.openComposer("file")}><Glyph name="clip" /> {t("Home.captureFile")}</button>
        </div>
      </div>
      {showGoal ? <ActivationGoalPanel {...mobile.goalActivation} compact onAction={mobile.runOnboardingAction} />
        : mobile.goalActivation.options.length > 0 && <button type="button" className="auto-row home-goal-start" onClick={mobile.goalActivation.onResumeGoal}>
          <Glyph name="checklist" /><span>{t("Home.helpMeGetStarted")}</span><Glyph name="chevron-right" className="sm" />
        </button>}
    </section> : homeState.empty === "first_readonly" ? <section className="auto-start home-first home-readonly-empty" role="status">
      <h2>{t("Home.noRecordsReadOnly")}</h2>
      <p>{isArchived ? t("Home.archivedEmptyHint") : fuelOnly ? t("Home.fuelOnlyEmptyHint") : t("Home.readOnlyEmptyHint")}</p>
    </section> : <>
      {setup && <button className="auto-row home-setup" type="button" onClick={setup}><Glyph name="check" /><span>{t("Home.finishSetup")}</span><Glyph name="chevron-right" className="sm" /></button>}
      {showGoal && <section className="auto-start home-first home-goal-standalone">
        <ActivationGoalPanel {...mobile.goalActivation} compact onAction={mobile.runOnboardingAction} />
      </section>}
    </>}
    <GarageOrder editing={editing} onEdit={setEditing} blocks={blocks} />
    </>}
    {showTelemetry && <VehicleViewer onClose={() => setShowTelemetry(false)} />}
    {(linkedTrip != null || selectedExpense) && <Suspense fallback={<MobileSheet title={t("Home.loadingRecords")} onClose={() => closeExpense(true)}><p role="status">{t("Home.loadingRecords")}</p></MobileSheet>}>
      {linkedTrip != null ? <RoadTripDetails tripId={linkedTrip} onClose={() => closeExpense(true)} onBack={() => setLinkedTrip(null)} />
        : selectedExpense && <MoneyExpenseDetails expense={selectedExpense} trip={trip && selectedExpense.tripId === trip.id ? trip : undefined} onClose={() => closeExpense(true)}
          onEdit={() => closeExpense(false)} onOpenTrip={linked => setLinkedTrip(linked.id)} />}
    </Suspense>}
    {note && <CarNoteSheet note={note} onClose={() => setNote(null)} />}
  </div>;
}
