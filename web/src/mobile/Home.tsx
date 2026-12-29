import { AnimatedNumber } from "../lib/motion/AnimatedNumber.tsx";
import { StaggerList } from "../lib/motion/StaggerList.tsx";
import { lazy, Suspense, useMemo, useRef, useState } from "react";
import { useHorizontalSwipe } from "./useHorizontalSwipe.ts";
import { selectionHaptic } from "../lib/telegram.ts";
import type { CarNote, CarOption, Expense, MaintenanceItem, ParkingSession } from "@shared/types";
import { displayCarName } from "../lib/car-name.ts";
import { useCarScope } from "../lib/car-scope.ts";
import { useGarageAccess } from "../lib/garage-access.tsx";
import { todayIso } from "../lib/date.ts";
import { locale, t } from "../lib/i18n.ts";
import { formatKopecks, formatLiters, formatOdometerKm, volumeUnit } from "../lib/money.ts";
import { useOfflineQueue } from "../lib/offline-queue-context.tsx";
import { shouldShowStandaloneGoalActivation } from "../lib/onboarding.ts";
import { useParkingClock } from "../lib/use-parking-clock.ts";
import { volumeFactor } from "../lib/regional.ts";
import { useCarPassportQuery, useExpenseHistoryQuery, useMobileRecordsQuery, useOdometerQuery, useParkingMutation, useParkingQuery, useServiceLogsQuery, useSummaryQuery, useTemplatesQuery, useTripsQuery } from "../lib/queries.ts";
import { getErrorMessage } from "../lib/api.ts";
import { ActivationGoalPanel } from "../components/ProgressiveOnboarding.tsx";
import { useMobile } from "./context.ts";
import { resolveHomeEmptyState } from "./empty-states.ts";
import { useLongPress } from "./useLongPress.ts";
import { Documents, type DocumentsRequest } from "./Documents.tsx";
import { PendingDraftsQueue } from "./PendingDraftsQueue.tsx";
import { captureAnchor } from "../lib/motion/sharedElement.ts";
import { prefersReducedMotion } from "../lib/motion.ts";
import { GarageOrder } from "./GarageOrder.tsx";
import { Events } from "./Events.tsx";
import { hasTelemetryReadings, HomeTelemetryReadings } from "./HomeTelemetry.tsx";
import { homeReserveUntil } from "./home-reserve-range.ts";
import { isMoneyRefund, moneyDay } from "./MoneyData.ts";
import { detectAccountingGaps } from "../lib/accounting-gaps.ts";
import { hasFreshMileage, isPlanTask, serviceDay } from "./ServiceData.ts";
import { useLatestTelemetry } from "./telemetry.ts";
import { Glyph, MobileAvatar, MobileSheet } from "./ui.tsx";
import { VehicleViewer, homeVehicleImage, useDefaultStudio } from "./VehicleViewer.tsx";
import "./Home.css";

const HomeReserve = lazy(() => import("./HomeReserve.tsx").then(m => ({ default: m.HomeReserve })));
const MoneyExpenseDetails = lazy(() => import("./MoneyExpenseDetails.tsx").then(m => ({ default: m.MoneyExpenseDetails })));
const RoadTripDetails = lazy(() => import("./RoadTripDetails.tsx").then(m => ({ default: m.RoadTripDetails })));

const clock = new Intl.DateTimeFormat(locale, { hour: "2-digit", minute: "2-digit" });
const timestamp = new Intl.DateTimeFormat(locale, { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });

function ParkingCard({ parking, offline, canWrite, onOpen }: { parking: ParkingSession; offline: boolean; canWrite: boolean; onOpen: () => void }) {
  const { notify } = useMobile();
  const { canChangeRecord } = useGarageAccess();
  const mutation = useParkingMutation();
  const now = useParkingClock(!offline);
  const timed = Boolean(parking.expiresAt);
  const seconds = parking.expiresAt ? Math.ceil((Date.parse(parking.expiresAt) - now) / 1000) : Math.floor((now - Date.parse(parking.startedAt)) / 1000);
  const value = Math.max(0, seconds);
  const parts = [Math.floor(value / 60) % 60, value % 60].map(part => String(part).padStart(2, "0"));
  if (value >= 3600) parts.unshift(String(Math.floor(value / 3600)));
  const pending = mutation.isPending;
  const quick = canWrite && !offline && canChangeRecord(parking.createdBy);
  function extend() {
    if (pending) return;
    mutation.mutate(
      { kind: "update", id: parking.id, body: parking.expiresAt ? { extendMinutes: 15 } : { durationMinutes: 15 } },
      {
        onSuccess: () => notify(t("Home.parkingExtended")),
        onError: error => notify(getErrorMessage(error)),
      },
    );
  }
  function finish() {
    if (pending) return;
    mutation.mutate({ kind: "finish", id: parking.id }, {
      onSuccess: () => notify(t("Parking.parkingEnded")),
      onError: error => notify(getErrorMessage(error)),
    });
  }
  return <div className="road-parking">
    <button className="road-parking-main" type="button" onClick={onOpen}>
      <span className="road-place"><Glyph name="parking" /> {parking.spotNote || parking.zoneCode || t("Home.parking")}</span>
      <span className={offline ? "road-time home-parking-cached" : "road-time"} data-urgent={!offline && timed && seconds <= 600 ? "" : undefined} aria-live="off">
        {offline ? t("Home.lastKnownLocation") : <>
          {timed ? seconds > 0 ? t("Home.parking") : t("Home.timeExpired") : t("Home.parked")}{!timed || seconds > 0 ? " " + parts.join(":") : ""}
        </>}
      </span>
      <span className="road-pin" aria-hidden="true" /><Glyph name="chevron-right" className="sm" />
    </button>
    {quick && <div className="road-parking-actions" role="group" aria-label={t("Home.parkingQuickActions")}>
      <button type="button" disabled={pending} onClick={extend}>{t("Home.extendParking15Min")}</button>
      <button type="button" disabled={pending} onClick={finish}>{t("Home.finishParking")}</button>
    </div>}
  </div>;
}

function homeTaskStatus(task: MaintenanceItem, hasMileage: boolean, staleMileage: boolean) {
  if (!staleMileage || task.dueOdometerKm == null) return task.status;
  // A reached limit is still meaningful; an old reading cannot predict what's next.
  const km = hasMileage ? task.kmRemaining : null;
  const days = task.daysRemaining;
  if ((km != null && km < 0) || (days != null && days < 0)) return "overdue";
  return km === 0 || (days != null && days <= task.remindDaysBefore) ? "due_soon" : "ok";
}

export default function Home({ cars, onSelectCar }: { cars: CarOption[]; onSelectCar: (id: number, focusSwitcher?: boolean, direction?: -1 | 1) => void }) {
  const mobile = useMobile();
  const { car, journal, maintenance, forms, sheets, isArchived, isOnline, readOnly } = mobile;
  const { api, carId, currency, userId } = useCarScope();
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
  const [carActions, setCarActions] = useState(false);
  const holdCar = useLongPress(() => setCarActions(true));
  const [documentRequest, setDocumentRequest] = useState<DocumentsRequest | null>(null);
  const [note, setNote] = useState<CarNote | null>(null);
  const [refuel, setRefuel] = useState<Expense | null>(null);
  const [linkedTrip, setLinkedTrip] = useState<number | null>(null);
  const refuelOpener = useRef<HTMLButtonElement>(null);
  const carPicker = useRef<HTMLButtonElement>(null);
  const records = useMobileRecordsQuery();
  const summary = useSummaryQuery(journal.overviewMonth);
  const templates = useTemplatesQuery(true);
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
  const defaultStudio = useDefaultStudio(car, passport.data?.vin);
  const cover = homeVehicleImage(car, defaultStudio);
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
  const days = Number(today.slice(-2));
  const spending = month?.overviewTotalKopecks ?? month?.totalKopecks ?? 0;
  const hasMileage = car.odometerKm > 0 || car.odometerUpdatedAt != null;
  const staleMileage = !hasFreshMileage(car.odometerUpdatedAt);
  const reading = formatOdometerKm(car.odometerKm);
  const unitStart = reading.lastIndexOf("\u00a0");
  const canWrite = !readOnly && !isArchived;
  const access = isArchived ? t("Home.archivedVehicleReadOnly")
    : readOnly ? t("Home.readOnly") : car.accessRole === "editor"
      ? [t("Home.familyAccess"), car.ownerDisplayName].filter(Boolean).join(" · ") : null;
  const setup = canWrite && isOnline ? mobile.openSetup : undefined;
  const firstUseQueries = [records, expenses, service, maintenance.maintenanceQuery, maintenance.issuesQuery];
  const homeQueries = isArchived ? [...firstUseQueries, summary] : [...firstUseQueries, summary, parking, trips];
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
  const showStandaloneGoal = canWrite && homeState.empty !== "first_write" &&
    shouldShowStandaloneGoalActivation(mobile.goalActivation.state, mobile.goalActivation.options.length > 0);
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
  const taskDeadline = dueTask && [dueTask.dueDate && serviceDay(dueTask.dueDate), dueTask.dueOdometerKm != null && formatOdometerKm(dueTask.dueOdometerKm)].filter(Boolean).join(" · ");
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
  const lastFuelPrice = lastFuel && <AnimatedNumber value={liters > 0 ? Math.round(lastFuel.amountKopecks * volumeFactor / liters) : lastFuel.amountKopecks}
    format={value => formatKopecks(value, { currency: lastFuel.ledgerCurrency ?? currency, alwaysShowKopecks: liters > 0 })} />;

  function showMap(photo: HTMLButtonElement) {
    if (mobile.platform === "mobile" && !prefersReducedMotion()) captureAnchor("vehicle-stage", photo);
    mobile.openVehicleView("diagram", null);
  }

  function closeRefuel(restoreFocus: boolean) {
    setRefuel(null);
    setLinkedTrip(null);
    if (restoreFocus) requestAnimationFrame(() => {
      if (document.activeElement === document.body) (refuelOpener.current ?? carPicker.current)?.focus({ preventScroll: true });
    });
  }

  function noteBlock(kind: "note" | "issue") {
      const rows = notes.filter(record => record.kind === kind);
      return rows.length > 0 && <section className="auto-section home-notes" key={kind}><div className="auto-section-title"><h2>{kind === "note" ? t("Home.notes") : t("Home.issues")}</h2></div>
        {rows.map(record => <button type="button" className="auto-row" key={record.id} onClick={() => setNote(record)}><Glyph name={kind === "note" ? "doc" : "alert"} /><span className="note-excerpt">{record.text || record.fileName}<small>{kind === "issue" && t("Home.issue")}{clock.format(new Date(record.createdAt))}{record.fileName && t("Home.attachment")}</small></span><Glyph name="chevron-right" className="sm" /></button>)}
      </section>;
  }

  const hasSummaryHighlights = oilTarget != null || spending !== 0 || lastFuel || emptyMonth || (!isArchived && sample);
  const reserveUntil = homeReserveUntil(today);
  const hasBills = !templates.isPlaceholderData && templates.data?.items.some(template =>
    template.recurrenceKind && template.nextDueDate && template.nextDueDate <= reserveUntil);
  const firstUse = homeState.empty === "first_write" || homeState.empty === "first_readonly";
  const showCoverage = !firstUse && expenses.data !== undefined && !expenses.isPlaceholderData;
  const showReserve = hasBills || (!firstUse && (homeState.status !== "loading" || !!plan?.length));

  return <div className="home-dashboard">
    <div className="garage-bar">
      {mobile.platform === "mobile" && <span className="m-title">{t("App.garage")}</span>}
      <Events records={records.data} recordsFailed={records.isError && !records.data} recordsPending={records.isPending} retryRecords={() => void records.refetch()} parking={activeParking} trip={trip} policies={passport.data?.insurancePolicies} items={plan} onOpenDocument={kind => setDocumentRequest({ kind })} />
      {mobile.platform === "mobile" && <div className="m-actions">
        <button type="button" className="m-icon" aria-label={t("WorkspaceChrome.searchTheApp")}
          title={t("WorkspaceChrome.searchTheApp")} onClick={mobile.openSearch}><Glyph name="search" /></button>
        <MobileAvatar />
      </div>}
    </div>
    <header className="auto-head" {...swipe}>
      <div className="auto-id"><h1><button ref={carPicker} type="button" aria-haspopup="dialog" aria-description={t("Home.chooseVehicle")} onClick={mobile.openGarage}>{name}</button></h1>
        <p className="auto-fact">{[car.spec || car.bodyCode, car.plate].filter(Boolean).join(" · ") || (defaultStudio ? "BMW 5 Series · G30" : "")}</p>
        {access && <p className="home-access" role="status">{access}</p>}
      </div>
      <button className="auto-mileage" type="button" aria-haspopup="dialog" aria-description={canWrite ? t("CarHeroCard.updateMileage") : t("CarHeroCard.mileageHistory")} onClick={() => sheets.handleOpenCarSheet("odometer")}>
        <span className="mileage-label"><Glyph name="gauge" className="sm" />{t("Home.mileage")}</span>
        <strong data-long={car.odometerKm > 99999 ? "" : undefined}>{hasMileage ? <><AnimatedNumber value={car.odometerKm} format={value => formatOdometerKm(value).slice(0, unitStart - reading.length)} /> <small>{reading.slice(unitStart + 1)}</small></> : !canWrite ? t("Home.noData") : t("Home.setMileage")}</strong>
        {hasMileage && monthKm > 0 && <span className="mileage-month">+{formatOdometerKm(monthKm)} {t("Home.thisMonth")}</span>}
        {hasMileage && staleMileage && <span className="home-stale-mileage">{t("Home.mileageIsOutOfDate")}</span>}
      </button>
      <button className="auto-photo" type="button" {...holdCar} onClick={event => showMap(event.currentTarget)}
        aria-description={t("Home.holdForActions")}
        aria-label={t("CarHeroCard.openCarParts") + " · " + name}>
        {cover ? <img src={cover} draggable={false} data-custom={car.coverSource === "custom" || car.photoUrl ? "" : undefined} alt="" /> : <Glyph name="car" />}
      </button>
      {nextTask && <button type="button" className="auto-next" data-tone={taskStatus} onClick={() => forms.openMaintenanceItem(nextTask)}>
        <Glyph name={taskStatus === "overdue" ? "alert" : "wrench"} className="sm" />
        <span><small>{taskStatus === "overdue" ? t("Home.serviceOverdue") : taskStatus === "due_soon" ? t("Home.serviceDueSoon") : t("Home.nextService")}{nextDeadline && " · " + nextDeadline}</small>
          <b>{nextTask.title}</b></span><Glyph name="chevron-right" className="sm" />
      </button>}
      {canSwipe && <div className="car-position" aria-hidden="true">
        {activeCars.map(option => <i key={option.id} data-current={option.id === carId || undefined} />)}
      </div>}
    </header>
    <PendingDraftsQueue />
    {homeState.status === "offline" ? <section className="auto-start home-data-status" data-status="offline"><div className="home-data-status-copy"><Glyph name="info" className="sm" /><p role="status">{t("Home.someDataIsUnavailableOffline")}</p></div></section>
      : homeState.status === "error" ? <section className="auto-start home-data-status" data-status="error"><div className="home-data-status-copy"><Glyph name="alert" className="sm" /><p role="status">{!month && summary.isError ? t("Home.couldnTLoadTheSpendingSummary") : t("Home.couldnTLoadAllRecords")}</p></div><button type="button" className="btn-ghost" onClick={() => { for (const query of retry) void query.refetch(); }}>{t("Home.tryAgain")}</button></section>
      : homeState.status === "loading" && <section className="auto-start home-data-status" data-status="loading"><div className="home-data-status-copy"><Glyph name="clock" className="sm" /><p role="status">{t("Home.loadingRecords")}</p></div></section>}
    {(activeParking || trip) && <section className="road-now" aria-label={t("Home.now")}>
      {activeParking && <ParkingCard parking={activeParking} offline={!isOnline} canWrite={canWrite} onOpen={mobile.openParking} />}
      {trip && <button className="auto-row road-trip" type="button" onClick={() => mobile.navigate("road")}><Glyph name="map" /><span><b>{trip.name || t("Home.currentTrip")}</b><small>{canWrite ? t("Home.continueTrip") : t("Home.openTrip")}</small></span><Glyph name="chevron-right" className="sm" /></button>}
    </section>}
    {homeState.empty === "first_write" ? <section className="auto-start home-first"><h2>{t("Home.firstRecord")}</h2>
      <p>{t("Home.logAnExpenseOrTakeAPhotoOf")}</p>
      <div className="home-start-actions"><button className="btn-primary" type="button" onClick={() => mobile.openComposer()}><Glyph name="compose" /> {t("Home.createRecord")}</button>
        <div className="home-capture-actions" role="group" aria-label={t("Home.quickCapture")}>
          <button className="btn-ghost" type="button" onClick={() => mobile.openComposer("camera")}><Glyph name="camera" /> {t("Home.captureCamera")}</button>
          <button className="btn-ghost" type="button" onClick={() => mobile.openComposer("voice")}><Glyph name="mic" /> {t("Home.captureVoice")}</button>
          <button className="btn-ghost" type="button" onClick={() => mobile.openComposer("file")}><Glyph name="clip" /> {t("Home.captureFile")}</button>
        </div>
        {setup && <button className="btn-ghost" type="button" onClick={setup}>{t("Home.setUpVehicle")}</button>}
      </div>
      <ActivationGoalPanel {...mobile.goalActivation} compact onAction={mobile.runOnboardingAction} />
    </section> : homeState.empty === "first_readonly" ? <section className="auto-start home-first home-readonly-empty" role="status">
      <h2>{t("Home.noRecordsReadOnly")}</h2>
      <p>{isArchived ? t("Home.archivedEmptyHint") : t("Home.readOnlyEmptyHint")}</p>
    </section> : <>
      {setup && <button className="auto-row home-setup" type="button" onClick={setup}><Glyph name="check" /><span>{t("Home.finishSetup")}</span><Glyph name="chevron-right" className="sm" /></button>}
      {showStandaloneGoal && <section className="auto-start home-first home-goal-standalone">
        <ActivationGoalPanel {...mobile.goalActivation} compact onAction={mobile.runOnboardingAction} />
      </section>}
    </>}
    <GarageOrder editing={editing} onEdit={setEditing} blocks={{
      tasks: (issue || (dueTask && !nextTask) || noPlan) && <section className="home-attention" aria-label={t("Home.upcomingTasks")}>
      {issue && <button type="button" className="auto-row home-attention-row" data-tone="urgent" onClick={() => forms.serviceControls.onOpenIssue(issue)}><Glyph name="alert" /><span><b>{issue.title}</b><small>{t("Home.highPriorityIssue")}</small></span><Glyph name="chevron-right" className="sm" /></button>}
      {dueTask && !nextTask && <button type="button" className="auto-row home-attention-row" data-tone={taskStatus === "overdue" ? "urgent" : "soon"} onClick={() => forms.openMaintenanceItem(dueTask)}><Glyph name="wrench" /><span><b>{dueTask.title}</b><small>{taskStatus === "overdue" ? t("Home.serviceOverdue") : t("Home.serviceDueSoon")}{taskDeadline && " · " + taskDeadline}</small></span><Glyph name="chevron-right" className="sm" /></button>}
      {noPlan && <button type="button" className="auto-row home-attention-row" onClick={() => mobile.navigate("service")}><Glyph name="wrench" /><span><b>{t("Home.noMaintenancePlan")}</b><small>{canWrite ? t("Home.noMaintenancePlanHint") : t("Home.openService")}</small></span><Glyph name="chevron-right" className="sm" /></button>}
    </section>,
      summary: (hasSummaryHighlights || showReserve || showCoverage) && <>
      {hasSummaryHighlights && <StaggerList className="auto-highlights" aria-label={t("Home.aboutTheCar2")}>
        {oilTarget != null && <button type="button" onClick={() => mobile.navigate("service")}>
          <span><i className="task-gauge" aria-hidden="true"><Glyph name="wrench" /><svg viewBox="0 0 40 40"><circle cx="20" cy="20" r="18" /><circle cx="20" cy="20" r="18" pathLength="100" strokeDasharray={oilProgress + " 100"} /></svg></i>{t("Home.oilChange")}</span>
          <strong>{formatOdometerKm(oilTarget)}</strong><small>{t("Home.odometerAtService")}</small></button>}
        {spending !== 0 && <button type="button" onClick={() => { journal.setMonth(journal.overviewMonth); mobile.navigate("expenses"); }}><span><Glyph name="chart" className="daily-spending" /> {t("Home.perDay")}</span><strong><AnimatedNumber value={Math.round(spending / days)} format={value => formatKopecks(value, { currency })} /></strong><small>{t("Home.thisMonth2")}</small></button>}
        {emptyMonth && <button type="button" className="home-empty-month" onClick={() => mobile.openJournal()}><span><Glyph name="receipt" /> {t("Home.noEntriesThisMonth")}</span><small>{t("Home.operationsJournal")}</small></button>}
        {lastFuel && <button ref={refuelOpener} className="last-refuel" type="button" aria-haspopup="dialog" onClick={event => {
          if (mobile.platform === "mobile") captureAnchor("expense-detail", event.currentTarget);
          setRefuel(lastFuel);
        }}>
          <span><Glyph name="fuel" /> {t("Home.lastRefuel")}</span><strong>{lastFuelPrice}{liters > 0 && "/" + volumeUnit()}</strong><small>{[moneyDay(lastFuel.date, today, lastFuel.datePrecision), liters > 0 && formatLiters(liters), lastFuel.comment].filter(Boolean).join(" · ")}</small></button>}
        {!isArchived && sample && <button className="home-telemetry" type="button" aria-haspopup="dialog" onClick={() => setShowTelemetry(true)}>
          <span><Glyph name="gauge" /> {t("Home.latestReading")}</span><HomeTelemetryReadings reading={sample} />
        </button>}
      </StaggerList>}
      {showCoverage && <button type="button" className="auto-row home-coverage" data-tone={coverageGap ? "warning" : undefined}
        onClick={() => coverageGap && mobile.openBank ? mobile.openBank() : mobile.navigate("expenses")}>
        <Glyph name={coverageGap ? "alert" : "check"} />
        <span>{t("Home.spendingCoverage")}<small>{coverageText}</small></span>
        <Glyph name="chevron-right" className="sm" />
      </button>}
      {showReserve && <Suspense fallback={noPlan ? null : <section className="home-reserve home-reserve-fallback" role="status"><p className="home-reserve-fallback-text">{t("HomeReserve.loading")}</p></section>}>
        <HomeReserve
          templateQuery={templates}
          serverForecast={month?.forecast}
          summaryPending={summary.isPending || summary.isPlaceholderData}
          onRetrySummary={() => void summary.refetch()}
          today={today}
          hasMileage={hasMileage}
          staleMileage={staleMileage}
          hideWhenEmpty={noPlan}
        />
      </Suspense>}
    </>,
      documents: <Documents key={carId} onNote={setNote} records={records.data} policies={passport.data?.insurancePolicies} documents={docItems} passportPending={passport.isPending} passportFailed={passport.isError} request={documentRequest} clearRequest={() => setDocumentRequest(null)} />,
      notes: noteBlock("note"),
      issues: noteBlock("issue"),
    }} />
    {carActions && <MobileSheet title={t("OverviewTab.quickActions")} sub={name} onClose={() => setCarActions(false)}>
      <div className="car-actions">
        <button type="button" className="auto-row" onClick={() => { setCarActions(false); sheets.handleOpenCarSheet("odometer"); }}>
          <Glyph name="gauge" /><span>{t("Home.mileage")}</span><Glyph name="chevron-right" className="sm" />
        </button>
        <button type="button" className="auto-row" onClick={() => { setCarActions(false); setDocumentRequest({ kind: "list" }); }}>
          <Glyph name="doc" /><span>{t("Documents.documents")}</span><Glyph name="chevron-right" className="sm" />
        </button>
        <button type="button" className="auto-row" onClick={() => { setCarActions(false); mobile.navigate("service"); }}>
          <Glyph name="wrench" /><span>{t("MaintenanceItemSheet.maintenance")}</span><Glyph name="chevron-right" className="sm" />
        </button>
        {canWrite && mobile.goalActivation.options.length > 0 && <button type="button" className="auto-row" onClick={() => { setCarActions(false); mobile.goalActivation.onResumeGoal(); }}>
          <Glyph name="checklist" /><span>{t("onboarding.goalResume")}</span><Glyph name="chevron-right" className="sm" />
        </button>}
        {mobile.platform === "mobile" && <button type="button" className="auto-row" onClick={() => { setCarActions(false); setEditing(true); }}>
          <Glyph name="sliders" /><span>{t("Home.arrange")}</span><Glyph name="chevron-right" className="sm" />
        </button>}
      </div>
    </MobileSheet>}
    {showTelemetry && <VehicleViewer onClose={() => setShowTelemetry(false)} />}
    {(linkedTrip != null || refuel) && <Suspense fallback={null}>
      {linkedTrip != null ? <RoadTripDetails tripId={linkedTrip} onClose={() => closeRefuel(true)} onBack={() => setLinkedTrip(null)} />
        : refuel && <MoneyExpenseDetails expense={refuel} trip={trip && refuel.tripId === trip.id ? trip : undefined} onClose={() => closeRefuel(true)}
          onEdit={() => closeRefuel(false)} onOpenTrip={linked => setLinkedTrip(linked.id)} />}
    </Suspense>}
    {note && <MobileSheet title={note.kind === "issue" ? t("Home.issue2") : t("Home.note")} sub={timestamp.format(new Date(note.createdAt))} onClose={() => setNote(null)}>
      <div>{note.text && <p className="compose-details home-note-text">{note.text}</p>}{note.fileName && (
        note.mimeType.startsWith("image/") ? <figure className="operation-receipt"><a href={api.noteFileUrl(note.id) + "?download=1"} download={note.fileName}><img src={api.noteFileUrl(note.id)} alt={note.fileName} /></a></figure> :
        <a className="compose-document" href={api.noteFileUrl(note.id)} download={note.fileName}>{t("Home.download")} · {note.fileName}</a>
      )}</div>
    </MobileSheet>}
  </div>;
}
