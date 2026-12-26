import { BrandMark } from "../components/Icons.tsx";
import { AnimatedNumber } from "../lib/motion/AnimatedNumber.tsx";
import { StaggerList } from "../lib/motion/StaggerList.tsx";
import { useEffect, useRef, useState, type MouseEvent, type PointerEvent } from "react";
import { telegramHaptic } from "../lib/telegram.ts";
import { useQuery } from "@tanstack/react-query";
import type { CarNote, CarOption, Expense, MaintenanceItem, ParkingSession } from "@shared/types";
import { displayCarName } from "../lib/car-name.ts";
import { useCarScope } from "../lib/car-scope.ts";
import { daysSinceIsoDate, todayIso } from "../lib/date.ts";
import { locale, t } from "../lib/i18n.ts";
import { formatKopecks, formatLiters, formatOdometerKm, volumeUnit } from "../lib/money.ts";
import { volumeFactor } from "../lib/regional.ts";
import { useCarPassportQuery, useExpenseHistoryQuery, useParkingQuery, useServiceLogsQuery, useSummaryQuery, useTripsQuery } from "../lib/queries.ts";
import { useMobile } from "./context.ts";
import { Documents, type DocumentsRequest } from "./Documents.tsx";
import { Events } from "./Events.tsx";
import { hasTelemetryReadings, HomeTelemetryReadings } from "./HomeTelemetry.tsx";
import { isMoneyRefund, moneyDay } from "./MoneyData.ts";
import { MoneyExpenseDetails } from "./MoneyExpenseDetails.tsx";
import { RoadTripDetails } from "./RoadTripDetails.tsx";
import { isPlanTask, serviceDay } from "./ServiceData.ts";
import { useLatestTelemetry } from "./telemetry.ts";
import { Glyph, MobileAvatar, MobileSheet } from "./ui.tsx";
import { VehicleViewer, homeVehicleImage, useDefaultStudio } from "./VehicleViewer.tsx";
import "./Home.css";

const clock = new Intl.DateTimeFormat(locale, { hour: "2-digit", minute: "2-digit" });
const timestamp = new Intl.DateTimeFormat(locale, { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });

function ParkingCard({ parking, offline, onOpen }: { parking: ParkingSession; offline: boolean; onOpen: () => void }) {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    if (offline) return;
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [offline]);
  const timed = Boolean(parking.expiresAt);
  const seconds = parking.expiresAt ? Math.ceil((Date.parse(parking.expiresAt) - now) / 1000) : Math.floor((now - Date.parse(parking.startedAt)) / 1000);
  const value = Math.max(0, seconds);
  const parts = [Math.floor(value / 60) % 60, value % 60].map(part => String(part).padStart(2, "0"));
  if (value >= 3600) parts.unshift(String(Math.floor(value / 3600)));
  return <button className="road-parking" type="button" onClick={onOpen}>
    <span className="road-place"><Glyph name="parking" /> {parking.spotNote || parking.zoneCode || t("Home.parking")}</span>
    <span className={offline ? "road-time home-parking-cached" : "road-time"} data-urgent={!offline && timed && seconds <= 600 ? "" : undefined} aria-live="off">
      {offline ? t("Home.lastKnownLocation") : <>
        {timed ? seconds > 0 ? t("Home.parking") : t("Home.timeExpired") : t("Home.parked")}{!timed || seconds > 0 ? " " + parts.join(":") : ""}
      </>}
    </span>
    <span className="road-pin" aria-hidden="true" /><Glyph name="chevron-right" className="sm" />
  </button>;
}

function homeTaskStatus(task: MaintenanceItem, hasMileage: boolean, staleMileage: boolean) {
  if (!staleMileage || task.dueOdometerKm == null) return task.status;
  // A reached limit is still meaningful; an old reading cannot predict what's next.
  const km = hasMileage ? task.kmRemaining : null;
  const days = task.daysRemaining;
  if ((km != null && km < 0) || (days != null && days < 0)) return "overdue";
  return km === 0 || (days != null && days <= task.remindDaysBefore) ? "due_soon" : "ok";
}

function useCarSwipe(enabled: boolean, select: (step: number) => void) {
  const start = useRef<{ id: number; x: number; y: number; locked: boolean } | null>(null);
  const suppressClick = useRef(false);

  function reset(event: PointerEvent<HTMLElement>) {
    start.current = null;
    event.currentTarget.removeAttribute("data-dragging");
    event.currentTarget.style.removeProperty("--car-shift");
  }

  return {
    onPointerDown(event: PointerEvent<HTMLElement>) {
      if (!event.isPrimary) { reset(event); return; }
      suppressClick.current = false;
      if (!enabled || event.button !== 0 || (window.visualViewport?.scale ?? 1) > 1 || event.clientX < 24 || event.clientX > window.innerWidth - 24) return;
      start.current = { id: event.pointerId, x: event.clientX, y: event.clientY, locked: false };
    },
    onPointerMove(event: PointerEvent<HTMLElement>) {
      const drag = start.current;
      if (!drag || drag.id !== event.pointerId) return;
      const dx = event.clientX - drag.x;
      const dy = event.clientY - drag.y;
      if (!drag.locked) {
        if (Math.hypot(dx, dy) < 8) return;
        suppressClick.current = true;
        if (Math.abs(dx) < Math.abs(dy) * 1.5) { reset(event); return; }
        drag.locked = true;
        event.currentTarget.setPointerCapture(drag.id);
        event.currentTarget.setAttribute("data-dragging", "");
      }
      event.currentTarget.style.setProperty("--car-shift", Math.max(-28, Math.min(28, dx / 3)) + "px");
    },
    onPointerUp(event: PointerEvent<HTMLElement>) {
      const drag = start.current;
      if (!drag || drag.id !== event.pointerId) return;
      reset(event);
      const dx = event.clientX - drag.x;
      if (enabled && drag.locked && Math.abs(dx) >= 56 && Math.abs(dx) > Math.abs(event.clientY - drag.y) * 1.5) {
        select(dx < 0 ? 1 : -1);
      }
    },
    onPointerLeave(event: PointerEvent<HTMLElement>) {
      if (start.current && !start.current.locked) reset(event);
    },
    onPointerCancel: reset,
    onLostPointerCapture(event: PointerEvent<HTMLElement>) {
      if (event.target === event.currentTarget) reset(event);
    },
    onClickCapture(event: MouseEvent<HTMLElement>) {
      if (!suppressClick.current || !event.detail) return;
      event.preventDefault();
      event.stopPropagation();
    },
  };
}

export default function Home({ cars, onSelectCar }: { cars: CarOption[]; onSelectCar: (id: number) => void }) {
  const mobile = useMobile();
  const { car, journal, maintenance, forms, sheets, isArchived, isOnline, readOnly } = mobile;
  const { api, key, carId, currency } = useCarScope();
  const activeCars = cars.filter(option => !option.archivedAt && !option.onboardingPending);
  const position = activeCars.findIndex(option => option.id === carId);
  const canSwipe = mobile.platform === "mobile" && activeCars.length > 1 && position >= 0;
  const swipe = useCarSwipe(canSwipe, step => {
    const next = activeCars[(position + step + activeCars.length) % activeCars.length];
    if (!next) return;
    telegramHaptic("selection");
    onSelectCar(next.id);
  });
  const [viewer, setViewer] = useState<"photo" | "obd" | null>(null);
  const [documentRequest, setDocumentRequest] = useState<DocumentsRequest | null>(null);
  const [note, setNote] = useState<CarNote | null>(null);
  const [refuel, setRefuel] = useState<Expense | null>(null);
  const [linkedTrip, setLinkedTrip] = useState<number | null>(null);
  const refuelOpener = useRef<HTMLButtonElement>(null);
  const carPicker = useRef<HTMLButtonElement>(null);
  const records = useQuery({ queryKey: key(["mobile-records"]), queryFn: ({ signal }) => api.getMobileRecords(signal) });
  const summary = useSummaryQuery(journal.overviewMonth);
  const expenses = useExpenseHistoryQuery(true);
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
  const days = Number(today.slice(-2));
  const spending = month?.overviewTotalKopecks ?? month?.totalKopecks ?? 0;
  const hasMileage = car.odometerKm > 0 || car.odometerUpdatedAt != null;
  const mileageAge = daysSinceIsoDate(car.odometerUpdatedAt);
  const staleMileage = mileageAge == null || mileageAge < 0 || mileageAge >= 30;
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
  const offline = !isOnline || missing.some(query => query.isPaused);
  const retry = missing.filter(query => query.isError);
  const loading = !offline && missing.some(query => query.isPending);
  const hasHistory = Boolean(month?.availableMonths.length || month?.entryCount || month?.recentExpenses?.length || expenses.data?.items.length ||
    notes.length || service.data?.items.length || plan?.length || issues?.length);
  const first = !!month && !hasHistory && firstUseQueries.every(query => query.data !== undefined);
  const emptyMonth = month?.entryCount === 0 && !month.recentExpenses?.length && (hasHistory || !canWrite);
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
  const noPlan = !isArchived && hasHistory && serviceTasks?.length === 0;
  const oil = !isArchived && serviceTasks?.find(item => item.dueOdometerKm != null && /масл.*двиг|двиг.*масл|моторн.*масл|engine oil|^(замена масла|oil change)$/iu.test(item.title.trim()));
  const oilTarget = oil && oil.id !== task?.id && (!issue || oil.id !== issue.maintenanceItemId) && hasMileage && !staleMileage ? oil.dueOdometerKm : null;
  const oilProgress = oil && oil.kmRemaining != null && oil.intervalKm ? Math.min(100, Math.max(0, 100 * (1 - oil.kmRemaining / oil.intervalKm))) : 0;
  const lastFuelPrice = lastFuel && <AnimatedNumber value={liters > 0 ? Math.round(lastFuel.amountKopecks * volumeFactor / liters) : lastFuel.amountKopecks}
    format={value => formatKopecks(value, { currency: lastFuel.ledgerCurrency ?? currency, alwaysShowKopecks: liters > 0 })} />;

  function closeRefuel(restoreFocus: boolean) {
    setRefuel(null);
    setLinkedTrip(null);
    if (restoreFocus) requestAnimationFrame(() => {
      if (document.activeElement === document.body) (refuelOpener.current ?? carPicker.current)?.focus({ preventScroll: true });
    });
  }

  return <div className="home-dashboard">
    <div className="garage-bar">
      {mobile.platform === "mobile" && <div className="garage-brand"><BrandMark /><span>{t("App.checkIn")}</span></div>}
      <Events records={records.data} recordsFailed={records.isError && !records.data} recordsPending={records.isPending} retryRecords={() => void records.refetch()} parking={activeParking} trip={trip} policies={passport.data?.insurancePolicies} items={plan} onOpenDocument={kind => setDocumentRequest({ kind })} />
      {mobile.platform === "mobile" && <div className="m-actions"><MobileAvatar /></div>}
    </div>
    <header className="auto-head" data-swipe={canSwipe || undefined} {...swipe}>
      <div className="auto-id"><h1><button ref={carPicker} type="button" aria-haspopup="dialog" aria-description={t("Home.chooseVehicle")} onClick={mobile.openGarage}>{name}</button></h1>
        <p className="auto-fact">{[car.spec || car.bodyCode, car.plate].filter(Boolean).join(" · ") || (defaultStudio ? "BMW 5 Series · G30" : "")}</p>
        {access && <p className="home-access" role="status">{access}</p>}
      </div>
      <button className="auto-mileage" type="button" aria-haspopup="dialog" aria-description={canWrite ? t("CarHeroCard.updateMileage") : t("CarHeroCard.mileageHistory")} onClick={() => sheets.handleOpenCarSheet("odometer")}>
        <span className="mileage-label"><Glyph name="gauge" className="sm" />{t("Home.mileage")}</span>
        <strong data-long={car.odometerKm > 99999 ? "" : undefined}>{hasMileage ? <><AnimatedNumber value={car.odometerKm} format={value => formatOdometerKm(value).slice(0, unitStart - reading.length)} /> <small>{reading.slice(unitStart + 1)}</small></> : !canWrite ? t("Home.noData") : t("Home.setMileage")} <Glyph name="chevron-right" className="sm" /></strong>
        {hasMileage && monthKm > 0 && <span className="mileage-month">+{formatOdometerKm(monthKm)} {t("Home.thisMonth")}</span>}
        {hasMileage && staleMileage && <span className="home-stale-mileage">{t("Home.mileageIsOutOfDate")}</span>}
      </button>
      <button className="auto-photo" type="button" aria-haspopup="dialog" onClick={() => setViewer("photo")} aria-label={t("Home.aboutTheCar") + " " + name}>
        {cover ? <img src={cover} draggable={false} data-custom={car.coverSource === "custom" || car.photoUrl ? "" : undefined} alt="" /> : <Glyph name="car" />}
      </button>
      {canSwipe && <div className="car-position" aria-hidden="true">
        {activeCars.map(option => <i key={option.id} data-current={option.id === carId || undefined} />)}
      </div>}
    </header>
    {offline && missing.length > 0 ? <section className="auto-start home-data-status"><p role="status">{t("Home.someDataIsUnavailableOffline")}</p></section>
      : retry.length > 0 ? <section className="auto-start home-data-status"><p role="status">{!month && summary.isError ? t("Home.couldnTLoadTheSpendingSummary") : t("Home.couldnTLoadAllRecords")}</p><button type="button" className="btn-ghost" onClick={() => { for (const query of retry) void query.refetch(); }}>{t("Home.tryAgain")}</button></section>
      : loading && <section className="auto-start home-data-status"><p role="status">{t("Home.loadingRecords")}</p></section>}
    {(activeParking || trip) && <section className="road-now" aria-label={t("Home.now")}>
      {activeParking && <ParkingCard parking={activeParking} offline={!isOnline} onOpen={mobile.openParking} />}
      {trip && <button className="auto-row road-trip" type="button" onClick={() => mobile.navigate("road")}><Glyph name="map" /><span><b>{trip.name || t("Home.currentTrip")}</b><small>{canWrite ? t("Home.continueTrip") : t("Home.openTrip")}</small></span><Glyph name="chevron-right" className="sm" /></button>}
    </section>}
    {first && canWrite ? <section className="auto-start home-first"><h2>{t("Home.firstRecord")}</h2>
      <p>{t("Home.logAnExpenseOrTakeAPhotoOf")}</p>
      <div className="home-start-actions"><button className="btn-primary" type="button" onClick={() => mobile.openComposer()}><Glyph name="compose" /> {t("Home.createRecord")}</button>
        {setup && <button className="btn-ghost" type="button" onClick={setup}>{t("Home.setUpVehicle")}</button>}
      </div>
    </section> : setup && <button className="auto-row home-setup" type="button" onClick={setup}><Glyph name="check" /><span>{t("Home.finishSetup")}</span><Glyph name="chevron-right" className="sm" /></button>}
    {(issue || dueTask || noPlan) && <section className="home-attention" aria-label={t("Home.upcomingTasks")}>
      {issue && <button type="button" className="auto-row home-attention-row" data-tone="urgent" onClick={() => forms.serviceControls.onOpenIssue(issue)}><Glyph name="alert" /><span><b>{issue.title}</b><small>{t("Home.highPriorityIssue")}</small></span><Glyph name="chevron-right" className="sm" /></button>}
      {dueTask && <button type="button" className="auto-row home-attention-row" data-tone={taskStatus === "overdue" ? "urgent" : "soon"} onClick={() => forms.openMaintenanceItem(dueTask)}><Glyph name="wrench" /><span><b>{dueTask.title}</b><small>{taskStatus === "overdue" ? t("Home.serviceOverdue") : t("Home.serviceDueSoon")}{taskDeadline && " · " + taskDeadline}</small></span><Glyph name="chevron-right" className="sm" /></button>}
      {noPlan && <button type="button" className="auto-row home-attention-row" onClick={() => mobile.navigate("service")}><Glyph name="wrench" /><span><b>{t("Home.noMaintenancePlan")}</b><small>{t("Home.openService")}</small></span><Glyph name="chevron-right" className="sm" /></button>}
    </section>}
    {(oilTarget != null || spending !== 0 || lastFuel || emptyMonth || (!isArchived && sample)) && <StaggerList className="auto-highlights" aria-label={t("Home.aboutTheCar2")}>
      {oilTarget != null && <button type="button" onClick={() => mobile.navigate("service")}>
        <span><i className="task-gauge" aria-hidden="true"><Glyph name="wrench" /><svg viewBox="0 0 40 40"><circle cx="20" cy="20" r="18" /><circle cx="20" cy="20" r="18" pathLength="100" strokeDasharray={oilProgress + " 100"} /></svg></i>{t("Home.oilChange")}</span>
        <strong>{formatOdometerKm(oilTarget)}</strong><small>{t("Home.odometerAtService")}</small></button>}
      {spending !== 0 && <button type="button" onClick={() => { journal.setMonth(journal.overviewMonth); mobile.navigate("expenses"); }}><span><Glyph name="chart" /> {t("Home.perDay")}</span><strong><AnimatedNumber value={Math.round(spending / days)} format={value => formatKopecks(value, { currency })} /></strong><small>{t("Home.thisMonth2")}</small></button>}
      {emptyMonth && <button type="button" className="home-empty-month" onClick={() => mobile.openJournal()}><span><Glyph name="receipt" /> {t("Home.noEntriesThisMonth")}</span><small>{t("Home.operationsJournal")}</small></button>}
      {lastFuel && <button ref={refuelOpener} className="last-refuel" type="button" aria-haspopup="dialog" onClick={() => setRefuel(lastFuel)}>
        <span><Glyph name="fuel" /> {t("Home.lastRefuel")}</span><strong>{lastFuelPrice}{liters > 0 && "/" + volumeUnit()}</strong><small>{[moneyDay(lastFuel.date, today, lastFuel.datePrecision), liters > 0 && formatLiters(liters), lastFuel.comment].filter(Boolean).join(" · ")}</small></button>}
      {!isArchived && sample && <button className="home-telemetry" type="button" aria-haspopup="dialog" onClick={() => setViewer("obd")}>
        <span><Glyph name="gauge" /> {t("Home.latestReading")}</span><HomeTelemetryReadings reading={sample} />
      </button>}
    </StaggerList>}
    <Documents records={records.data} policies={passport.data?.insurancePolicies} documents={docItems} passportPending={passport.isPending} passportFailed={passport.isError} request={documentRequest} clearRequest={() => setDocumentRequest(null)} />
    {(["note", "issue"] as const).map(kind => {
      const rows = notes.filter(record => record.kind === kind);
      return rows.length > 0 && <section className="auto-section home-notes" key={kind}><div className="auto-section-title"><h2>{kind === "note" ? t("Home.notes") : t("Home.issues")}</h2></div>
        {rows.map(record => <button type="button" className="auto-row" key={record.id} onClick={() => setNote(record)}><Glyph name={kind === "note" ? "doc" : "alert"} /><span className="note-excerpt">{record.text || record.fileName}<small>{kind === "issue" && t("Home.issue")}{clock.format(new Date(record.createdAt))}{record.fileName && t("Home.attachment")}</small></span><Glyph name="chevron-right" className="sm" /></button>)}
      </section>;
    })}
    {viewer && <VehicleViewer initialNode={viewer === "obd" ? "obd" : undefined} onClose={() => setViewer(null)} />}
    {linkedTrip != null ? <RoadTripDetails tripId={linkedTrip} onClose={() => closeRefuel(true)} onBack={() => setLinkedTrip(null)} />
      : refuel && <MoneyExpenseDetails expense={refuel} trip={trip && refuel.tripId === trip.id ? trip : undefined} onClose={() => closeRefuel(true)}
        onEdit={() => closeRefuel(false)} onOpenTrip={linked => setLinkedTrip(linked.id)} />}
    {note && <MobileSheet title={note.kind === "issue" ? t("Home.issue2") : t("Home.note")} sub={timestamp.format(new Date(note.createdAt))} onClose={() => setNote(null)}>
      <div>{note.text && <p className="compose-details home-note-text">{note.text}</p>}{note.fileName && (
        note.mimeType.startsWith("image/") ? <figure className="operation-receipt"><a href={api.noteFileUrl(note.id) + "?download=1"} download={note.fileName}><img src={api.noteFileUrl(note.id)} alt={note.fileName} /></a></figure> :
        <a className="compose-document" href={api.noteFileUrl(note.id)} download={note.fileName}>{t("Home.download")} · {note.fileName}</a>
      )}</div>
    </MobileSheet>}
  </div>;
}
