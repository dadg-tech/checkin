import { maintenanceAssigneeLabel } from "../components/MaintenanceAssigneeField.tsx";
import { SelectionPill } from "../lib/motion/SelectionPill.tsx";
import { lazy, Suspense, useContext, useEffect, useLayoutEffect, useRef, useState, type MouseEvent, type PointerEvent, type ReactNode } from "react";
import { createPortal } from "react-dom";
import type { CarNote, MaintenanceItem, ServiceMapLog } from "@shared/types";
import { SheetHost } from "../components/SheetHost.ts";
import { RecommendationsPanel } from "../components/RecommendationsPanel.tsx";
import { getErrorMessage } from "../lib/api.ts";
import { useCarScope } from "../lib/car-scope.ts";
import { todayIso } from "../lib/date.ts";
import { generateIdempotencyKey } from "../lib/draft.ts";
import { useGarageAccess } from "../lib/garage-access.tsx";
import { resistance, trackMotion } from "../lib/gesture.ts";
import { locale, t } from "../lib/i18n.ts";
import { formatKopecks, formatOdometerKm } from "../lib/money.ts";
import { resolveOnboardingRole } from "../lib/onboarding.ts";
import {
  useAttachmentsQuery,
  useCompleteMaintenanceItemMutation,
  useExpenseQuery,
  useMobileRecordsQuery,
  usePostponeMaintenanceItemMutation,
  useServiceMapQuery,
} from "../lib/queries.ts";
import { syncTelegramBackButton } from "../lib/telegram.ts";
import {
  cancelPendingTask,
  claimPendingTask,
  enqueuePendingTask,
  flushPendingTasks,
  isEdgeBlocked,
  pendingTaskPhase,
  resolveTaskSwipe,
  TASK_SWIPE_THRESHOLD_PX,
  TASK_UNDO_WINDOW_MS,
  type PendingTaskEntry,
  type PendingTaskMap,
  type TaskSwipeAction,
} from "./taskSwipeModel.ts";
import { useMobile } from "./context.ts";
import {
  buildServicePlanPreset,
  getServicePlanTemplates,
  resolveServiceEmptyActions,
  resolveServiceEmptyState,
} from "./empty-states.ts";
import { hasFreshMileage, isPlanTask, serviceDay, serviceKm, serviceTime, taskLabels, unscheduledTask } from "./ServiceData.ts";
import { ServicePlanSheet, type ServicePlanPreset } from "./ServicePlan.tsx";
import { ServiceWorkSheet } from "./ServiceWork.tsx";
import { useLatestTelemetry } from "./telemetry.ts";
import { Glyph, MobileHead, MobileSheet } from "./ui.tsx";
import { hasOpenDialog, shouldCloseDetailOnEscape, useWideMasterDetail } from "./master-detail.ts";
import "./Service.css";
import "./master-detail.css";

export { ServiceWorkSheet } from "./ServiceWork.tsx";

const TireSets = lazy(() => import("../components/TireSets.tsx").then(m => ({ default: m.TireSets })));

export function ServiceTools({ onClose }: { onClose: () => void }) {
  const { car, forms, isOnline, openEstimate, openServiceBook } = useMobile();
  const [tires, setTires] = useState(false);
  if (tires) return <MobileSheet title={t("CarCheatSheet.tires")} onClose={onClose}>
    <Suspense fallback={<p role="status">{t("Service.loadingTires")}</p>}>
      <TireSets car={car} isOffline={!isOnline} />
    </Suspense>
  </MobileSheet>;
  const actions = [
    { title: t("Service.checkEstimate"), icon: "doc", run: openEstimate },
    { title: t("Service.serviceForecast"), icon: "chart", run: () => forms.openMaintenanceSheet({ kind: "ownership", section: "forecast" }) },
    { title: t("Service.serviceBookAndBuyerQr"), icon: "journal", run: openServiceBook },
    { title: t("MaintenanceSheets.symptoms"), icon: "alert", run: forms.serviceControls.onOpenSymptoms },
  ];
  return <MobileSheet title={t("Service.serviceTools")} onClose={onClose}>
    <div className="car-actions">
      <button className="auto-row" type="button" onClick={() => setTires(true)}>
        <Glyph name="tires" /><span>{t("CarCheatSheet.tires")}</span><Glyph name="chevron-right" className="sm" />
      </button>
      {actions.map(({ title, icon, run }) => run && <button className="auto-row" type="button" key={title} onClick={() => { onClose(); run(); }}>
        <Glyph name={icon} /><span>{title}</span><Glyph name="chevron-right" className="sm" />
      </button>)}
    </div>
  </MobileSheet>;
}

const tabs = [
  ["plan", t("Service.plan")],
  ["history", t("Service.history")],
  ["diag", t("Service.diagnostics")],
] as const;
type Tab = typeof tabs[number][0];
type OpenSheet =
  | { kind: "work"; task?: MaintenanceItem }
  | { kind: "edit"; task: MaintenanceItem }
  | { kind: "plan"; preset: ServicePlanPreset }
  | { kind: "history"; log: ServiceMapLog }
  | null;

function Status({ pending, error, offline, retry, empty, icon = "history" }: {
  pending: boolean;
  error: boolean;
  offline?: boolean;
  retry: () => void;
  empty?: string;
  icon?: string;
}) {
  const { platform } = useMobile();
  if (error) return <p className="mobile-empty" role="status">
    {t("Service.couldNotLoadData")} {" "}
    <button type="button" className="link" onClick={retry}>{t("Service.retry")}</button>
  </p>;
  if (offline) return <p className="mobile-empty" role="status">{t("Service.offlineUnavailable")}</p>;
  if (pending) return <p className="mobile-empty" role="status">{t("Service.loading")}</p>;
  if (platform !== "mobile") return empty ? <p className="mobile-empty">{empty}</p> : null;
  return empty ? <div className="plan-empty">
    <div aria-hidden="true"><Glyph name={icon} /></div>
    <p>{empty}</p>
  </div> : null;
}

function Row({ title, meta, right, warn, soft, tint, icon, onOpen, selected }: {
  title: string;
  meta: ReactNode;
  right: ReactNode;
  warn?: boolean;
  soft?: boolean;
  tint: string;
  icon: string;
  onOpen?: () => void;
  selected?: boolean;
}) {
  const content = <>
    <span className={`op-ico tint-${tint}`}><Glyph name={icon} /></span>
    <div className="r-main"><div className="r-title">{title}</div><div className="r-meta">{meta}</div></div>
    <span className={`r-val${warn ? " warn" : soft ? " soft" : ""}`}>{right}</span>
    {onOpen && <Glyph name="chevron-right" className="sm chev" />}
  </>;
  return onOpen ? <button className={`r-row${selected ? " is-selected" : ""}`} type="button"
    aria-current={selected ? "true" : undefined} onClick={onOpen}>{content}</button>
    : <div className="r-row">{content}</div>;
}

function WorkHistory({ onOpen, onRecordWork, selectedId }: { onOpen: (log: ServiceMapLog) => void; onRecordWork: () => void; selectedId?: number }) {
  const { currency } = useCarScope();
  const { manageCar, editor, canAssignMaintenance } = useGarageAccess();
  const { isOnline, isArchived, openLastOrder, openEstimate } = useMobile();
  const logs = useServiceMapQuery();
  const rows = logs.data?.logs ?? [];
  const role = resolveOnboardingRole({ manageCar, editor, readOnly: !canAssignMaintenance, archived: isArchived });
  const emptyState = resolveServiceEmptyState({
    hasData: logs.data !== undefined,
    isPending: logs.isPending,
    isError: logs.isError,
    isPaused: logs.isPaused,
    isOnline,
    canWrite: role !== "guest",
  });
  const emptyActions = resolveServiceEmptyActions({ role, isOnline });
  return <section className="auto-section">
    <div className="auto-section-title"><h2>{t("Service.workHistory")}</h2></div>
    {rows.length ? <div className="r-list mobile-flat-list service-rows">{rows.map(log => {
      const paid = !!log.amountKopecks;
      const hasDetails = paid || log.comment || log.attachmentCount > 0 || log.expenseId || log.receipt || log.sharedAttachmentId;
      return <Row key={log.id} title={log.title} tint={log.kind === "repair" ? "amber" : "teal"} icon="wrench"
        meta={[serviceDay(log.doneDate), log.odometerKm ? serviceKm(log.odometerKm) : ""].filter(Boolean).join(" · ")}
        right={paid ? <span className="mobile-service-money">{formatKopecks(log.amountKopecks!, { currency })}</span> : t("Service.noExpense")}
        soft={!paid} selected={selectedId === log.id} onOpen={hasDetails ? () => onOpen(log) : undefined} />;
    })}</div>
      : emptyState === "error" || emptyState === "loading" || emptyState === "offline_unavailable"
        ? <Status pending={emptyState === "loading"} error={emptyState === "error"} offline={emptyState === "offline_unavailable"} retry={() => void logs.refetch()} />
      : <div className="plan-empty" role={emptyState !== "actionable" ? "status" : undefined}>
        <div aria-hidden="true"><Glyph name="history" /></div>
        <p>{t("Service.noCompletedWorkYet")}</p>
        <p className="plan-empty-hint">
          {emptyState === "readonly" ? t("Service.historyReadOnlyHint")
            : emptyState === "offline_empty" ? t("Service.historyOfflineHint")
            : t("Service.historyEmptyHint")}
        </p>
        {emptyState === "actionable" && <div className="plan-empty-actions">
          {emptyActions.canRecordWork && <button type="button" className="btn-primary" onClick={onRecordWork}>{t("Service.recordWork")}</button>}
          {emptyActions.canUploadWorkOrder && openLastOrder && <button type="button" className="btn-ghost" onClick={openLastOrder}>{t("Service.uploadWorkOrder")}</button>}
          {emptyActions.canCheckEstimate && openEstimate && <button type="button" className="btn-ghost" onClick={openEstimate}>{t("Service.checkEstimate")}</button>}
        </div>}
      </div>}
  </section>;
}

function Media({ name, mime, url }: { name: string; mime: string; url: string }) {
  return mime.startsWith("image/") ? <figure className="operation-receipt"><img src={url} alt={name} /></figure>
    : <a className="compose-document" href={url} download={name}>{t("Service.download")} · {name}</a>;
}

function WorkDetail({ log, onClose, mode = "sheet" }: { log: ServiceMapLog; onClose: () => void; mode?: "sheet" | "inline" }) {
  const { api, currency } = useCarScope();
  const { forms } = useMobile();
  const expenseId = log.expenseId ?? log.receipt?.expenseId ?? null;
  const expense = useExpenseQuery(expenseId);
  const workFiles = useAttachmentsQuery({ serviceLogId: log.id }, log.attachmentCount > 0);
  const paymentFiles = useAttachmentsQuery(expenseId ? { expenseId } : null, (expense.data?.attachmentCount ?? 0) > 0);
  const files = [...(workFiles.data?.items ?? []), ...(paymentFiles.data?.items ?? [])];
  const paymentText = expense.data?.comment;
  const otherText = paymentText && paymentText !== log.title && paymentText !== log.comment && paymentText !== `${log.title} · ${log.comment}`;
  const body = <>
    {log.amountKopecks != null && <div className="info-amount">{formatKopecks(log.amountKopecks, { currency })}</div>}
    {log.odometerKm ? <p className="expense-link">{t("Service.odometer")} · {serviceKm(log.odometerKm)}</p> : null}
    {log.comment && <p className="compose-details">{log.comment}</p>}
    {otherText && <p className="compose-details">{paymentText}</p>}
    {files.map(file => <Media key={file.id} name={file.originalName} mime={file.contentType} url={file.fileUrl} />)}
    {log.sharedAttachmentId != null && <a className="compose-document" href={api.attachmentDownloadUrl(log.sharedAttachmentId)} download>
      {t("Service.downloadTheCombinedWorkOrder")}
    </a>}
    {(workFiles.isError || paymentFiles.isError || expense.isError) && <Status pending={false} error retry={() => {
      if (workFiles.isError) void workFiles.refetch();
      if (paymentFiles.isError) void paymentFiles.refetch();
      if (expense.isError) void expense.refetch();
    }} />}
  </>;
  const footer = expenseId && expense.data ? <button className="btn-ghost wide" type="button" onClick={() => {
    onClose();
    forms.serviceControls.onOpenReceipt(expenseId);
  }}>{t("Service.openExpense")}</button> : undefined;
  if (mode === "inline") return <aside className="master-detail-pane" aria-label={t("Service.workDetails")}>
    <header className="master-detail-head">
      <div className="master-detail-titles">
        <h2>{log.title}</h2>
        <p>{serviceDay(log.doneDate)}</p>
      </div>
      <button type="button" className="master-detail-close" onClick={onClose} aria-label={t("ui.close")}>
        <Glyph name="xmark" className="sm" />
      </button>
    </header>
    <div className="master-detail-body">{body}</div>
    {footer && <footer className="master-detail-foot">{footer}</footer>}
  </aside>;
  return <MobileSheet title={log.title} sub={serviceDay(log.doneDate)} onClose={onClose} footer={footer}>
    {body}
  </MobileSheet>;
}

const telemetryNumber = new Intl.NumberFormat(locale, { maximumFractionDigits: 2 });
function Diagnostics() {
  const { api } = useCarScope();
  const access = useGarageAccess();
  const { forms, isOnline, maintenance } = useMobile();
  const [tools, setTools] = useState(false);
  const [note, setNote] = useState<CarNote>();
  const telemetry = useLatestTelemetry();
  const records = useMobileRecordsQuery();
  const issues = maintenance.issuesQuery.data?.items ?? [];
  const remarks = records.data?.notes.filter(note => note.kind === "issue") ?? [];
  const reading = telemetry.data;
  const hasSample = reading && (reading.batteryV != null || reading.odometerKm != null || reading.fuelPct != null || !!reading.dtcCodes?.length);
  const canReport = !access.readOnly && isOnline;
  const reportIssue = () => forms.openMaintenanceSheet({ kind: "issue", issue: null });
  const remarkDate = (createdAt: string) => {
    const date = new Date(createdAt);
    return `${serviceDay(todayIso(date))}, ${serviceTime.format(date)}`;
  };
  return <>
    <section className="auto-section service-obd">
      <div className="auto-section-title">
        <h2>{t("Service.obdDiagnostics")}</h2>
        {hasSample && <span>{t("Service.readingAtValue", { value: serviceTime.format(new Date(reading.observedAt)) })}</span>}
      </div>
      {hasSample ? <dl className="mobile-metrics">
        {reading.batteryV != null && <div><dt>{t("Service.battery")}</dt><dd>{telemetryNumber.format(reading.batteryV)} {t("Service.v")}</dd></div>}
        {reading.odometerKm != null && <div><dt>{t("Service.odometer")}</dt><dd>{serviceKm(reading.odometerKm)}</dd></div>}
        {reading.fuelPct != null && <div><dt>{t("Service.fuel")}</dt><dd>{telemetryNumber.format(reading.fuelPct)}%</dd></div>}
        {!!reading.dtcCodes?.length && <div><dt>{t("Service.faultCodes")}</dt><dd>{reading.dtcCodes.join(", ")}</dd></div>}
      </dl> : <Status pending={telemetry.isPending} error={telemetry.isError} offline={!isOnline && (telemetry.isPaused || telemetry.isPending)} retry={() => void telemetry.refetch()}
        icon="gauge" empty={t("Service.noVehicleDataConnectAnOBDAdapterTo")} />}
    </section>
    {(remarks.length > 0 || issues.length > 0 || records.isError || maintenance.issuesQuery.isError) && <section className="auto-section service-remarks">
      <div className="auto-section-title"><h2>{t("Service.remarks")}</h2></div>
      {remarks.map(note => <button className="auto-row" type="button" key={note.id} onClick={() => setNote(note)}>
        <Glyph name="alert" />
        <span className="note-excerpt">{note.text || note.fileName}
          <small>{t("Service.remark")} · {remarkDate(note.createdAt)}{note.fileName ? ` · ${t("Service.attachment")}` : ""}</small>
        </span><Glyph name="chevron-right" className="sm" />
      </button>)}
      {issues.map(issue => <button className="auto-row" type="button" key={issue.id} onClick={() => forms.serviceControls.onOpenIssue(issue)}>
        <Glyph name="alert" />
        <span className="note-excerpt">{issue.title}<small>{t("Service.remark")} · {serviceDay(issue.reportedDate)}</small></span>
        <Glyph name="chevron-right" className="sm" />
      </button>)}
      {(records.isError || maintenance.issuesQuery.isError) && <Status pending={false} error retry={() => {
        if (records.isError) void records.refetch();
        if (maintenance.issuesQuery.isError) void maintenance.issuesQuery.refetch();
      }} />}
    </section>}
    <div className="service-task-tools">
      {canReport && <button type="button" className="btn-ghost" onClick={reportIssue}>{t("Service.reportAnIssue")}</button>}
      <button type="button" className="btn-ghost" aria-haspopup="dialog" onClick={() => setTools(true)}>{t("Service.serviceTools")}</button>
    </div>
    {tools && <ServiceTools onClose={() => setTools(false)} />}
    {note && <MobileSheet title={t("Service.remark")} sub={remarkDate(note.createdAt)} onClose={() => setNote(undefined)}>
      {note.text && <p className="compose-details">{note.text}</p>}
      {note.fileName && <Media name={note.fileName} mime={note.mimeType} url={api.noteFileUrl(note.id)} />}
    </MobileSheet>}
  </>;
}

function PlanProgress({ task }: { task: MaintenanceItem }) {
  const fractions = [];
  if (task.intervalKm && task.kmRemaining !== null) fractions.push(1 - task.kmRemaining / task.intervalKm);
  if (task.lastDoneDate && task.dueDate && task.daysRemaining !== null) {
    const days = (Date.parse(task.dueDate) - Date.parse(task.lastDoneDate)) / 86400000;
    if (days > 0) fractions.push(1 - task.daysRemaining / days);
  }
  const progress = Math.min(1, Math.max(0, ...fractions));
  return <span className="plan-progress" aria-hidden="true" data-status={task.status}>
    {fractions.length > 0 && <i style={{ transform: "scaleX(" + progress + ")" }} />}
  </span>;
}

function PlanTaskRow({ task, warn, right, rhythm, estimate, onOpen, pending, onAction }: {
  task: MaintenanceItem;
  warn: boolean;
  right: string;
  rhythm: string;
  estimate: string;
  onOpen: () => void;
  pending?: PendingTaskEntry;
  onAction: (action: TaskSwipeAction) => void;
}) {
  const { isOnline, isArchived } = useMobile();
  const { canAssignMaintenance, canChangeRecord, canCompleteMaintenance } = useGarageAccess();
  const writable = isOnline && !isArchived;
  const doneAllowed = writable && canCompleteMaintenance(task);
  const laterAllowed = writable && canAssignMaintenance && canChangeRecord(task.createdBy);
  const enabled = doneAllowed || laterAllowed;
  const blocked = Boolean(pending);
  const swipeEnabled = enabled && !blocked;
  const phase = pendingTaskPhase(pending);
  const rootRef = useRef<HTMLDivElement>(null);
  const cardRef = useRef<HTMLDivElement>(null);
  const dragRef = useRef<{
    id: number;
    x: number;
    y: number;
    motion: ReturnType<typeof trackMotion>;
    locked: boolean;
  } | null>(null);
  const suppressClick = useRef(false);

  function resetDrag() {
    dragRef.current = null;
    cardRef.current?.removeAttribute("data-dragging");
    cardRef.current?.style.removeProperty("--swipe-shift");
    rootRef.current?.removeAttribute("data-swipe-dir");
  }

  function onPointerDown(event: PointerEvent<HTMLDivElement>) {
    if (!event.isPrimary) return;
    suppressClick.current = false;
    if (!swipeEnabled || event.button !== 0) return;
    const target = event.target;
    if (target instanceof Element && target.closest("[data-task-action], a, input, textarea, select, [contenteditable]")) return;
    if ((window.visualViewport?.scale ?? 1) > 1) return;
    if (isEdgeBlocked(event.clientX, window.innerWidth)) return;
    dragRef.current = {
      id: event.pointerId,
      x: event.clientX,
      y: event.clientY,
      motion: trackMotion(event.clientX, event.timeStamp),
      locked: false,
    };
  }

  function onPointerMove(event: PointerEvent<HTMLDivElement>) {
    const drag = dragRef.current;
    if (!drag || drag.id !== event.pointerId) return;
    const dx = event.clientX - drag.x;
    const dy = event.clientY - drag.y;
    drag.motion.move(event.clientX, event.timeStamp);
    if (!drag.locked) {
      if (Math.hypot(dx, dy) < 8) return;
      suppressClick.current = true;
      if (Math.abs(dy) > Math.abs(dx)) { resetDrag(); return; }
      drag.locked = true;
      rootRef.current?.setPointerCapture(drag.id);
      cardRef.current?.setAttribute("data-dragging", "");
    }
    const distance = Math.abs(dx);
    const shift = distance <= TASK_SWIPE_THRESHOLD_PX
      ? dx
      : Math.sign(dx) * (TASK_SWIPE_THRESHOLD_PX + resistance(distance - TASK_SWIPE_THRESHOLD_PX, 60));
    cardRef.current?.style.setProperty("--swipe-shift", `${shift}px`);
    rootRef.current?.setAttribute("data-swipe-dir", dx > 0 ? "done" : "later");
  }

  function onPointerUp(event: PointerEvent<HTMLDivElement>) {
    const drag = dragRef.current;
    if (!drag || drag.id !== event.pointerId) return;
    const dx = event.clientX - drag.x;
    const dy = event.clientY - drag.y;
    const velocityX = drag.motion.release(event.timeStamp);
    const locked = drag.locked;
    resetDrag();
    if (!locked || Math.abs(dx) <= Math.abs(dy)) return;
    const action = resolveTaskSwipe(dx, velocityX);
    if (action === "done" && doneAllowed) onAction("done");
    else if (action === "later" && laterAllowed) onAction("later");
  }

  function onClickCapture(event: MouseEvent<HTMLDivElement>) {
    if (suppressClick.current && event.detail) {
      event.preventDefault();
      event.stopPropagation();
      suppressClick.current = false;
    }
  }

  return <div className="task-swipe" ref={rootRef} data-phase={phase} data-swipe={swipeEnabled || undefined} inert={blocked}
    onPointerDown={onPointerDown} onPointerMove={onPointerMove} onPointerUp={onPointerUp}
    onPointerCancel={resetDrag} onLostPointerCapture={event => {
      if (event.target === event.currentTarget) resetDrag();
    }} onClickCapture={onClickCapture}>
    <div className="task-swipe-backdrop task-swipe-backdrop-done" aria-hidden="true">
      <Glyph name="check" /><span>{t("Service.done")}</span>
    </div>
    <div className="task-swipe-backdrop task-swipe-backdrop-later" aria-hidden="true">
      <Glyph name="clock" /><span>{t("Service.later")}</span>
    </div>
    <div className="task-swipe-card" ref={cardRef}>
      <button className="task-row-main r-row" type="button" disabled={blocked} onClick={onOpen}>
        <span className={`op-ico tint-${warn ? "amber" : "teal"}`}><Glyph name={warn ? "alert" : "wrench"} /></span>
        <div className="r-main">
          <div className="r-title">{task.title}</div>
          <div className="r-meta">
            <PlanProgress task={task} />{rhythm}{estimate && <> · <span className="mobile-service-money">{estimate}</span></>}
            {task.assignedUserId != null && <> · <span className="plan-assignee">{maintenanceAssigneeLabel(task)}</span></>}
          </div>
        </div>
        <span className={`r-val${warn ? " warn" : " soft"}`}>{right}</span>
        <Glyph name="chevron-right" className="sm chev" />
      </button>
      <div className="task-row-actions">
        <button type="button" className="task-row-action task-row-action-done" data-task-action="done"
          disabled={!doneAllowed || blocked}
          onClick={() => onAction("done")}>
          <Glyph name="check" className="sm" /><span>{t("Service.done")}</span>
        </button>
        <button type="button" className="task-row-action task-row-action-later" data-task-action="later"
          disabled={!laterAllowed || blocked}
          onClick={() => onAction("later")}>
          <Glyph name="clock" className="sm" /><span>{t("Service.later")}</span>
        </button>
      </div>
    </div>
    <div className="task-fold-check" aria-hidden="true"><Glyph name="check" /></div>
  </div>;
}

export default function Service() {
  const { manageCar, editor, readOnly, canAssignMaintenance, canChangeRecord } = useGarageAccess();
  const [menu, setMenu] = useState(false);
  const previous = useRef(0);
  const { car, maintenance, forms, expenses, scrollRef, serviceTabRequest, selectServiceTab, notify, platform, isOnline, isArchived, openLastOrder, openEstimate, goalActivation, sheets } = useMobile();
  const { currency } = useCarScope();
  const [tab, setTab] = useState<Tab>("plan");
  const [sheet, setSheet] = useState<OpenSheet>(null);
  const masterDetail = useWideMasterDetail(platform);
  const historyLog = masterDetail && sheet?.kind === "history" ? sheet.log : null;
  const tabButtons = useRef<(HTMLButtonElement | null)[]>([]);
  const query = maintenance.maintenanceQuery;
  const completeTask = useCompleteMaintenanceItemMutation();
  const postponeTask = usePostponeMaintenanceItemMutation();
  const pendingRef = useRef<PendingTaskMap>(new Map());
  const [pending, setPending] = useState<PendingTaskMap>(pendingRef.current);
  const inFlightEntries = useRef(new Map<number, PendingTaskEntry>());
  const [inFlightIds, setInFlightIds] = useState<ReadonlySet<number>>(() => new Set());
  const pendingTimers = useRef(new Map<number, number>());
  const mounted = useRef(false);
  const completeRef = useRef(completeTask);
  completeRef.current = completeTask;
  const postponeRef = useRef(postponeTask);
  postponeRef.current = postponeTask;
  const carRef = useRef(car);
  carRef.current = car;
  const showToastRef = useRef(expenses.showToast);
  showToastRef.current = expenses.showToast;

  function clearPendingTimer(taskId: number) {
    const timer = pendingTimers.current.get(taskId);
    if (timer === undefined) return;
    window.clearTimeout(timer);
    pendingTimers.current.delete(taskId);
  }

  async function flushPendingEntry(entry: PendingTaskEntry) {
    const claimed = claimPendingTask(pendingRef.current, entry.taskId);
    if (!claimed.entry) return;
    clearPendingTimer(entry.taskId);
    pendingRef.current = claimed.pending;
    if (mounted.current) setPending(claimed.pending);
    const current = claimed.entry;
    inFlightEntries.current.set(current.taskId, current);
    if (mounted.current) setInFlightIds(new Set(inFlightEntries.current.keys()));
    try {
      if (current.action === "done") {
        await completeRef.current.mutateAsync({
          id: current.taskId,
          body: { doneDate: todayIso(), odometerKm: carRef.current.odometerKm || undefined },
          idempotencyKey: current.idempotencyKey,
          file: null,
        });
      } else {
        await postponeRef.current.mutateAsync({ id: current.taskId, body: { postponeDays: 7 } });
      }
    } catch (error) {
      showToastRef.current({ message: getErrorMessage(error) }, 3600);
    } finally {
      inFlightEntries.current.delete(current.taskId);
      if (mounted.current) setInFlightIds(new Set(inFlightEntries.current.keys()));
    }
  }

  function queueTaskAction(task: MaintenanceItem, action: TaskSwipeAction) {
    const queued = enqueuePendingTask(pendingRef.current, task.id, action, generateIdempotencyKey);
    if (queued.deduped) return;
    pendingRef.current = queued.pending;
    setPending(queued.pending);
    const { entry } = queued;
    const timer = window.setTimeout(() => { void flushPendingEntry(entry); }, TASK_UNDO_WINDOW_MS);
    pendingTimers.current.set(task.id, timer);
    showToastRef.current({
      success: true,
      message: t(action === "done" ? "Service.taskDoneToast" : "Service.taskPostponedToast"),
      actionLabel: t("Service.undo"),
      onAction: () => {
        clearPendingTimer(task.id);
        const cancelled = cancelPendingTask(pendingRef.current, task.id);
        if (!cancelled.entry) return;
        pendingRef.current = cancelled.pending;
        setPending(cancelled.pending);
        showToastRef.current({ message: t("Service.taskRestoredToast") });
      },
    }, TASK_UNDO_WINDOW_MS);
  }

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      for (const timer of pendingTimers.current.values()) window.clearTimeout(timer);
      pendingTimers.current.clear();
      const entries = flushPendingTasks(pendingRef.current);
      if (entries.length) showToastRef.current(null);
      for (const entry of entries) void flushPendingEntry(entry);
    };
  }, []);
  const freshMileage = hasFreshMileage(car.odometerUpdatedAt);
  const role = resolveOnboardingRole({ manageCar, editor, readOnly: !canAssignMaintenance, archived: isArchived });
  const planEmptyState = resolveServiceEmptyState({
    hasData: query.data !== undefined,
    isPending: query.isPending,
    isError: query.isError,
    isPaused: query.isPaused,
    isOnline,
    canWrite: role !== "guest",
  });
  const planActions = resolveServiceEmptyActions({ role, isOnline });
  const planTemplates = getServicePlanTemplates();
  const tasks = tab !== "plan" ? [] : (query.data?.items ?? []).filter(isPlanTask)
    .map(task => ({ task, ...taskLabels(task, currency, freshMileage) }))
    .sort((a, b) => Number(b.warn) - Number(a.warn));

  const lastServiceTabSeq = useRef(serviceTabRequest?.seq ?? 0);
  useEffect(() => {
    if (!serviceTabRequest || serviceTabRequest.seq === lastServiceTabSeq.current) return;
    lastServiceTabSeq.current = serviceTabRequest.seq;
    setTab(serviceTabRequest.tab);
    if (scrollRef.current) scrollRef.current.scrollTop = 0;
  }, [scrollRef, serviceTabRequest]);

  useEffect(() => {
    if (tab === "history") return;
    setSheet(current => current?.kind === "history" ? null : current);
  }, [tab]);

  useEffect(() => {
    if (!masterDetail || sheet?.kind !== "history") return;
    function closeOnEscape(event: KeyboardEvent) {
      if (event.defaultPrevented) return;
      if (hasOpenDialog(typeof document === "undefined" ? undefined : document)) return;
      if (!shouldCloseDetailOnEscape(event.key, false)) return;
      event.preventDefault();
      event.stopPropagation();
      setSheet(null);
    }
    document.addEventListener("keydown", closeOnEscape);
    return () => document.removeEventListener("keydown", closeOnEscape);
  }, [masterDetail, sheet]);

  function select(index: number) {
    const selected = tabs[index];
    if (!selected) return;
    previous.current = tabs.findIndex(([key]) => key === tab);
    setTab(selected[0]);
    tabButtons.current[index]?.focus({ preventScroll: true });
    if (scrollRef.current) scrollRef.current.scrollTop = 0;
  }

  function close() { setSheet(null); }
  function saved(message: string, result: Tab) {
    close();
    selectServiceTab(result);
    if (platform !== "mobile" && result !== tab) {
      requestAnimationFrame(() => tabButtons.current[tabs.findIndex(([key]) => key === result)]?.focus({ preventScroll: true }));
    }
    notify(message);
  }

  return <>
    <MobileHead title={t("Service.service")} />
    <div className={`service-sections${masterDetail && tab === "history" ? " service-sections-split" : ""}`}>
      <div className="service-tabs" role="tablist" aria-label={t("Service.serviceSections")}>
        {tabs.map(([key, title], index) => <button key={key} type="button" role="tab" id={`svc-tab-${key}`} data-service-tab={key}
          ref={button => { tabButtons.current[index] = button; }} aria-controls={`m-svc-${key}`} aria-selected={key === tab}
          tabIndex={key === tab ? 0 : -1} onClick={() => select(index)} onKeyDown={event => {
            const next = event.key === "Home" ? 0 : event.key === "End" ? tabs.length - 1
              : event.key === "ArrowLeft" ? (index + tabs.length - 1) % tabs.length
              : event.key === "ArrowRight" ? (index + 1) % tabs.length : null;
            if (next !== null) { event.preventDefault(); select(next); }
          }}>{key === tab && <SelectionPill id="service-tab" />}{title}</button>)}
      </div>
      <div className={masterDetail && tab === "history" ? "service-panels service-split" : "service-panels"}>
      {tabs.map(([key], index) => <div key={key} data-back={index < previous.current || undefined} className="service-panel" role="tabpanel" id={`m-svc-${key}`}
        aria-labelledby={`svc-tab-${key}`} tabIndex={0} hidden={key !== tab}>
        {key === tab && (key === "plan" ? <section className="auto-section">
          <div className="auto-section-title"><h2>{t("Service.maintenancePlan")}</h2></div>
          <RecommendationsPanel
            writable={manageCar && !readOnly && !car.archivedAt && isOnline}
            isOffline={!isOnline}
            currency={currency}
            onOpenMaintenance={(id) => {
              const task = (query.data?.items ?? []).find((candidate) => candidate.id === id);
              if (task) setSheet({ kind: "work", task });
            }}
            onOpenOdometer={() => sheets.handleOpenCarSheet("odometer")}
            onOpenPassport={() => sheets.handleOpenCarSheet("passport")}
          />
          {tasks.length ? <div className="r-list mobile-flat-list service-rows">{tasks.map(({ task, warn, right, rhythm, estimate }) => <PlanTaskRow key={task.id}
            task={task} warn={warn} right={right} rhythm={rhythm} estimate={estimate}
            pending={pending.get(task.id) ?? (inFlightIds.has(task.id) ? inFlightEntries.current.get(task.id) : undefined)}
            onAction={action => queueTaskAction(task, action)}
            onOpen={() => setSheet({ kind: "work", task })} />)}</div>
            : planEmptyState === "loading" || planEmptyState === "error" || planEmptyState === "offline_unavailable"
              ? <Status pending={planEmptyState === "loading"} error={planEmptyState === "error"} offline={planEmptyState === "offline_unavailable"} retry={() => void query.refetch()} />
            : <div className="plan-empty" role={planEmptyState !== "actionable" ? "status" : undefined}>
              <div aria-hidden="true"><Glyph name="calendar" /><Glyph name="wrench" /></div>
              <p>{t("Service.noPlannedWorkYet")}</p>
              <p className="plan-empty-hint">
                {planEmptyState === "readonly" ? t("Service.planReadOnlyHint")
                  : planEmptyState === "offline_empty" ? t("Service.planOfflineHint")
                  : t("Service.planEmptyHint")}
              </p>
              {planEmptyState === "actionable" && <>
                <div className="plan-template-list" role="group" aria-label={t("Service.starterTemplates")}>
                  {planTemplates.map(template => {
                    const preset = buildServicePlanPreset(template, car.odometerKm, goalActivation.state.unknownHistory);
                    return (
                      <button key={template.id} type="button" className="plan-template-chip"
                        onClick={() => setSheet({ kind: "plan", preset })}>
                        <span>{template.title}</span>
                        <small>
                          {preset.period === "both" && template.intervalKm !== null
                            ? t("Service.templateEveryMonthsKm", { months: template.intervalMonths, km: formatOdometerKm(template.intervalKm) })
                            : t("Service.templateEveryMonths", { months: template.intervalMonths })}
                        </small>
                      </button>
                    );
                  })}
                </div>
                <div className="plan-empty-actions">
                  {planActions.canAddTask && <button type="button" className="btn-primary" data-plan-add="" aria-haspopup="dialog" onClick={() => setMenu(true)}>{t("Service.addWork")}</button>}
                  {planActions.canUploadWorkOrder && openLastOrder && <button type="button" className="btn-ghost" onClick={openLastOrder}>{t("Service.uploadWorkOrder")}</button>}
                  {planActions.canCheckEstimate && openEstimate && <button type="button" className="btn-ghost" onClick={openEstimate}>{t("Service.checkEstimate")}</button>}
                </div>
              </>}
            </div>}
        </section> : key === "history" ? <WorkHistory selectedId={historyLog?.id} onOpen={log => setSheet({ kind: "history", log })} onRecordWork={() => setSheet({ kind: "work" })} /> : <Diagnostics />)}
      </div>)}
      {masterDetail && tab === "history" && (historyLog
        ? <WorkDetail mode="inline" log={historyLog} onClose={close} />
        : <aside className="master-detail-pane master-detail-empty-pane" aria-label={t("Service.workDetails")}>
          <div className="master-detail-empty" role="status">
            <Glyph name="history" />
            <p>{t("Service.selectWorkToViewDetails")}</p>
          </div>
        </aside>)}
      </div>
    </div>
    {menu && <ServiceMenu opener="[data-plan-add]" onClose={() => setMenu(false)} />}
    {sheet?.kind === "work" && <ServiceWorkSheet task={sheet.task} onClose={close} onSaved={message => saved(message, "history")}
      onEdit={sheet.task ? () => {
        if (canAssignMaintenance && canChangeRecord(sheet.task!.createdBy) && unscheduledTask(sheet.task!)) setSheet({ kind: "edit", task: sheet.task! });
        else { close(); forms.openMaintenanceItem(sheet.task!); }
      } : undefined} onPostpone={sheet.task ? () => { close(); forms.openPostpone(sheet.task!); } : undefined} />}
    {sheet?.kind === "edit" && <ServicePlanSheet task={sheet.task} onClose={close} onSaved={message => saved(message, "plan")} />}
    {sheet?.kind === "plan" && <ServicePlanSheet preset={sheet.preset} defaultUnknownHistory={goalActivation.state.unknownHistory} onClose={close} onSaved={message => saved(message, "plan")} />}
    {sheet?.kind === "history" && !masterDetail && <WorkDetail log={sheet.log} onClose={close} />}
  </>;
}

function ServicePopover({ opener, onClose, choose }: { opener: string; onClose: () => void; choose: (kind: "plan" | "work" | "tools") => void }) {
  const host = useContext(SheetHost);
  const layer = useRef<HTMLDivElement>(null);
  const panel = useRef<HTMLElement>(null);
  const choosing = useRef(false);
  const viewport = host?.viewport;
  const register = host?.registerOpenSheet;
  const { platform } = useMobile();
  const wide = platform !== "mobile";
  useLayoutEffect(() => {
    const anchor = viewport?.querySelector<HTMLElement>(opener);
    const previous = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const origin = anchor ?? previous;
    function position() {
      const outer = layer.current?.getBoundingClientRect();
      const target = origin?.getBoundingClientRect();
      const menu = panel.current;
      if (!outer || !target || !menu) return;
      const width = menu.offsetWidth;
      const height = menu.offsetHeight;
      const gap = 8;
      const right = Math.max(gap, outer.right - target.right);
      if (wide || anchor?.hasAttribute("data-plan-add")) {
        const below = target.bottom - outer.top + gap;
        const above = target.top - outer.top - height - gap;
        const limit = outer.height - height - gap;
        const top = below > limit && above >= gap ? above : below;
        menu.style.right = `${Math.max(gap, Math.min(right, outer.width - width - gap))}px`;
        menu.style.top = `${Math.max(gap, Math.min(top, limit))}px`;
        menu.style.bottom = "auto";
      } else {
        const bottom = Math.max(gap, outer.bottom - target.top + gap);
        menu.style.right = `${right}px`;
        menu.style.top = "auto";
        menu.style.bottom = `${bottom}px`;
        menu.style.maxHeight = `${Math.max(0, outer.height - bottom - gap)}px`;
      }
    }
    let resizeFrame: number | null = null;
    function schedulePosition() {
      if (resizeFrame !== null) return;
      resizeFrame = requestAnimationFrame(() => {
        resizeFrame = null;
        position();
      });
    }
    position();
    const unregister = register?.();
    panel.current?.querySelector("button")?.focus({ preventScroll: true });
    window.addEventListener("resize", schedulePosition);
    window.visualViewport?.addEventListener("resize", schedulePosition);
    return () => {
      if (resizeFrame !== null) cancelAnimationFrame(resizeFrame);
      window.removeEventListener("resize", schedulePosition);
      window.visualViewport?.removeEventListener("resize", schedulePosition);
      unregister?.();
      if (!choosing.current) requestAnimationFrame(() => {
        if (!layer.current) origin?.focus({ preventScroll: true });
      });
    };
  }, [viewport, register, wide, opener]);
  const close = useRef(onClose);
  useLayoutEffect(() => { close.current = onClose; }, [onClose]);
  useEffect(() => syncTelegramBackButton(true, () => close.current(), 1), []);

  if (!viewport) return null;
  return createPortal(<div className="overlay service-menu-layer" ref={layer}>
    <div className="overlay-backdrop" aria-hidden="true" onClick={onClose} />
    <section className="overlay-panel service-menu" ref={panel} role="dialog" aria-modal="true" data-open="true" aria-label={t("Service.serviceEntry")}
      onKeyDown={event => {
        if (event.key === "Escape") {
          event.preventDefault();
          event.stopPropagation();
          onClose();
        } else if (["Tab", "ArrowUp", "ArrowDown", "Home", "End"].includes(event.key)) {
          event.preventDefault();
          const buttons = panel.current?.querySelectorAll("button");
          if (!buttons?.length) return;
          const current = Array.from(buttons).findIndex(button => button === document.activeElement);
          const direction = event.key === "ArrowUp" || event.shiftKey ? -1 : 1;
          const next = event.key === "Home" ? 0 : event.key === "End" ? buttons.length - 1
            : (current + direction + buttons.length) % buttons.length;
          buttons[next]?.focus({ preventScroll: true });
          buttons[next]?.scrollIntoView({ block: "nearest" });
        }
      }}>
      <button type="button" data-action="add-service" onClick={() => { choosing.current = true; choose("work"); }}>
        <Glyph name="wrench" />{t("Service.recordWork")}
      </button>
      <button type="button" data-action="add-plan" onClick={() => { choosing.current = true; choose("plan"); }}>
        <Glyph name="calendar" />{t("Service.addTask")}
      </button>
      {!wide && <button type="button" onClick={() => {
        choosing.current = true;
        choose("tools");
      }}>
        <Glyph name="sliders" />{t("Service.serviceTools")}
      </button>}
    </section>
  </div>, viewport);
}

export function ServiceMenu({ onClose, opener = "[data-service-pencil]" }: { opener?: string; onClose: () => void }) {
  const { notify, goalActivation, selectServiceTab } = useMobile();
  const { readOnly } = useGarageAccess();
  const [action, setAction] = useState<"plan" | "work" | "tools">();
  const host = useContext(SheetHost);
  function close() {
    onClose();
    requestAnimationFrame(() => host?.viewport?.querySelector<HTMLElement>(opener)?.focus({ preventScroll: true }));
  }
  function saved(message: string) {
    close();
    selectServiceTab(action === "plan" ? "plan" : "history");
    notify(message);
  }
  if (readOnly) return null;
  if (action === "plan") return <ServicePlanSheet defaultUnknownHistory={goalActivation.state.unknownHistory} onClose={close} onSaved={saved} />;
  if (action === "tools") return <ServiceTools onClose={close} />;
  if (action === "work") return <ServiceWorkSheet onClose={close} onSaved={saved} />;
  return <ServicePopover opener={opener} onClose={onClose} choose={setAction} />;
}
