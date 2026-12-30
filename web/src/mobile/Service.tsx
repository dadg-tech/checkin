import "../styles/records.css";
import "../styles/secondary.css";
import "./styles/service.css";
import { Tabs } from "../ui/Tabs.tsx";
import { Popover } from "../ui/Popover.tsx";
import { GlassSurface } from "../ui/GlassSurface.tsx";
import { maintenanceAssigneeLabel } from "../components/MaintenanceAssigneeField.tsx";
import { createPortal } from "react-dom";
import { lazy, Suspense, useContext, useEffect, useId, useLayoutEffect, useRef, useState, type MouseEvent, type ReactNode } from "react";
import type { CarNote, MaintenanceItem, ServiceMapLog } from "@shared/types";
import { SheetHost } from "../components/SheetHost.ts";
import { RecommendationsPanel } from "../components/RecommendationsPanel.tsx";
import { getErrorMessage } from "../lib/api.ts";
import { useCarScope } from "../lib/car-scope.ts";
import { formatFullDateRu, todayIso } from "../lib/date.ts";
import { generateIdempotencyKey } from "../lib/draft.ts";
import { useGarageAccess } from "../lib/garage-access.tsx";
import { useDrag } from "@use-gesture/react";
import { resistance } from "../lib/gesture.ts";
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
import { canPostponeByWeek, hasFreshMileage, isPlanTask, serviceDay, serviceKm, serviceReading, serviceTime, taskLabels, unscheduledTask } from "./ServiceData.ts";
import { ServicePlanSheet, type ServicePlanPreset } from "./ServicePlan.tsx";
import { ServiceWorkSheet } from "./ServiceWork.tsx";
import { useLatestTelemetry } from "./telemetry.ts";
import { BackButton, Glyph, MobileHead, MobileSheet } from "./ui.tsx";
import { hasOpenDialog, shouldCloseDetailOnEscape, useWideMasterDetail } from "./master-detail.ts";
import "./Service.css";
import "./master-detail.css";

export { ServiceWorkSheet } from "./ServiceWork.tsx";

const TireSets = lazy(() => import("../components/TireSets.tsx").then(m => ({ default: m.TireSets })));

export function ServiceTools({ onClose }: { onClose: () => void }) {
  const { car, forms, isOnline, openEstimate, openServiceBook } = useMobile();
  const { canWriteNonFuel } = useGarageAccess();
  const [tires, setTires] = useState(false);
  const stageButton = useRef<HTMLButtonElement>(null);
  function showTires(open: boolean) {
    setTires(open);
    requestAnimationFrame(() => {
      stageButton.current?.focus({ preventScroll: true });
      stageButton.current?.scrollIntoView({ block: "nearest", behavior: "instant" });
    });
  }
  if (tires) return <MobileSheet title={t("CarCheatSheet.tires")} onClose={onClose} onBack={() => showTires(false)}
    headerAction={<BackButton ref={stageButton} className="order-first" onClick={() => showTires(false)} />}>
    <Suspense fallback={<p role="status">{t("Service.loadingTires")}</p>}>
      <TireSets car={car} isOffline={!isOnline} />
    </Suspense>
  </MobileSheet>;
  const symptoms = forms.serviceControls.onOpenSymptoms;
  const actions = [
    { title: t("Service.checkEstimate"), icon: "doc", run: canWriteNonFuel ? openEstimate : undefined },
    { title: t("Service.serviceForecast"), icon: "chart", run: () => forms.openMaintenanceSheet({ kind: "ownership", section: "forecast" }) },
    { title: t("ServiceBook.serviceBook"), subtitle: t("Service.qrCodeForTheBuyer"), icon: "journal", run: openServiceBook },
  ];
  return <MobileSheet title={t("Service.serviceTools")} onClose={onClose}>
    <div className="car-actions service-tools-group rounded-card bg-(--surface-1) px-3" role="group" aria-label={t("Service.vehicle")}>
      <button ref={stageButton} className="auto-row" type="button" onClick={() => showTires(true)}>
        <Glyph name="tires" /><span>{t("CarCheatSheet.tires")}</span><Glyph name="chevron-right" className="sm" />
      </button>
      <button className="auto-row" type="button" onClick={() => { onClose(); forms.openMaintenanceSheet({ kind: "inspections" }); }}>
        <Glyph name="checklist" /><span>{t("MaintenanceTab.inspectionChecklists")}</span><Glyph name="chevron-right" className="sm" />
      </button>
      {symptoms && <button className="auto-row" type="button" onClick={() => { onClose(); symptoms(); }}>
        <Glyph name="alert" /><span>{t("Service.symptomsAndRecordings")}</span><Glyph name="chevron-right" className="sm" />
      </button>}
    </div>
    <div className="car-actions service-tools-group rounded-card bg-(--surface-1) px-3" role="group" aria-label={t("Service.planningAndRecords")}>
      {actions.map(({ title, subtitle, icon, run }) => run && <button className="auto-row" type="button" key={title} onClick={() => { onClose(); run(); }}>
        <Glyph name={icon} /><span>{title}{subtitle && <small>{subtitle}</small>}</span><Glyph name="chevron-right" className="sm" />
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

function Status({ pending, error, offline, retry }: {
  pending: boolean;
  error: boolean;
  offline?: boolean;
  retry: () => void;
}) {
  if (error) return <p className="mobile-empty" role="status">
    {t("Service.couldNotLoadData")} {" "}
    <button type="button" className="link" onClick={retry}>{t("Service.retry")}</button>
  </p>;
  if (offline) return <p className="mobile-empty" role="status">{t("Service.offlineUnavailable")}</p>;
  if (pending) return <p className="mobile-empty" role="status">{t("Service.loading")}</p>;
  return null;
}

function Row({ title, meta, right, warn, soft, tint, icon, onOpen, selected }: {
  title: string;
  meta: ReactNode;
  right: ReactNode;
  warn?: boolean;
  soft?: boolean;
  tint: string;
  icon: string;
  onOpen?: (row: HTMLButtonElement) => void;
  selected?: boolean;
}) {
  const content = <>
    <span className={`op-ico tint-${tint}`}><Glyph name={icon} /></span>
    <div className="r-main"><div className="r-title">{title}</div><div className="r-meta">{meta}</div></div>
    <span className={`r-val${warn ? " warn" : soft ? " soft" : ""}`}>{right}</span>
    {onOpen && <Glyph name="chevron-right" className="sm chev" />}
  </>;
  return onOpen ? <button className={`r-row${selected ? " is-selected" : ""}`} type="button"
    aria-current={selected ? "true" : undefined} onClick={event => onOpen(event.currentTarget)}>{content}</button>
    : <div className="r-row">{content}</div>;
}

const emptyStateClass = "plan-empty mt-3 grid justify-items-center gap-4 rounded-(--r-card) bg-(--panel-soft) px-4 py-[clamp(32px,7dvh,52px)] text-center text-secondary";

const emptyHintClass = "plan-empty-hint max-w-[34rem] text-balance! text-caption leading-[1.45] text-secondary";

function WorkHistory({ logs, onOpen, onRecordWork, selectedId }: {
  logs: ReturnType<typeof useServiceMapQuery>;
  onOpen: (log: ServiceMapLog, row: HTMLButtonElement) => void;
  onRecordWork: () => void;
  selectedId?: number;
}) {
  const { currency } = useCarScope();
  const { manageCar, editor, canAssignMaintenance } = useGarageAccess();
  const { isOnline, isArchived, openLastOrder, openEstimate } = useMobile();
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
      return <Row key={log.id} title={log.title} tint={log.kind === "repair" ? "amber" : "teal"} icon="wrench"
        meta={<>
          {log.comment && log.comment !== log.title && <span className="service-work-description line-clamp-2 wrap-anywhere">{log.comment}</span>}
          {[serviceDay(log.doneDate), log.odometerKm ? serviceKm(log.odometerKm) : ""].filter(Boolean).join(" · ")}
        </>}
        right={paid ? <span className="mobile-service-money whitespace-nowrap tabular-nums">{formatKopecks(log.amountKopecks!, { currency })}</span> : t("Service.noExpense")}
        soft={!paid} selected={selectedId === log.id} onOpen={row => onOpen(log, row)} />;
    })}</div>
      : emptyState === "error" || emptyState === "loading" || emptyState === "offline_unavailable"
        ? <Status pending={emptyState === "loading"} error={emptyState === "error"} offline={emptyState === "offline_unavailable"} retry={() => void logs.refetch()} />
      : <div className={emptyStateClass} role={emptyState !== "actionable" ? "status" : undefined}>
        <div aria-hidden="true"><Glyph name="history" /></div>
        <p>{t("Service.noCompletedWorkYet")}</p>
        {emptyState !== "actionable" && <p className={emptyHintClass}>
          {emptyState === "readonly" ? t("Service.historyReadOnlyHint")
            : t("Service.historyOfflineHint")}
        </p>}
        {emptyState === "actionable" && <div className="plan-empty-actions flex flex-wrap justify-center gap-2 history-actions">
          {emptyActions.canRecordWork && <button type="button" className="btn-primary" onClick={onRecordWork}>{t("Service.recordWork")}</button>}
          {emptyActions.canUploadWorkOrder && openLastOrder && <button type="button" className="btn-ghost" onClick={openLastOrder}>{t("Service.uploadWorkOrder")}</button>}
        </div>}
        {emptyState === "actionable" && emptyActions.canCheckEstimate && openEstimate &&
          <button type="button" className="service-estimate-link" onClick={openEstimate}>{t("Service.checkEstimate")}</button>}
      </div>}
  </section>;
}

function Media({ name, mime, url }: { name: string; mime: string; url: string }) {
  return mime.startsWith("image/") ? <figure className="operation-receipt"><img src={url} alt={name} /></figure>
    : <a className="compose-document" href={url} download={name}>{t("Service.download")} · {name}</a>;
}

function WorkDetail({ log, onClose, mode = "sheet" }: { log: ServiceMapLog; onClose: () => void; mode?: "sheet" | "inline" }) {
  const { api, currency } = useCarScope();
  const { forms, sheets } = useMobile();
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
    <button type="button" className="btn-ghost wide" aria-haspopup="dialog" onClick={() => {
      if (mode === "sheet") onClose();
      sheets.handleOpenServiceLog(log);
    }}>{t("Service.warrantyAndDocuments")}</button>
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
const issueImportance = {
  low: t("Service.lowPriority"),
  medium: t("Service.mediumPriority"),
  high: t("Service.highPriority"),
};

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
  const canReport = access.canWriteNonFuel && isOnline;
  const reportIssue = () => forms.openMaintenanceSheet({ kind: "issue", issue: null });
  const remarkDate = (createdAt: string) => {
    const date = new Date(createdAt);
    return `${serviceDay(todayIso(date))}, ${serviceTime.format(date)}`;
  };
  const emptyTelemetry = !hasSample && !telemetry.isPending && !telemetry.isError;
  return <>
    {!emptyTelemetry && <section className="auto-section service-obd">
      <div className="auto-section-title flex-wrap">
        <h2>{t("Service.obdDiagnostics")}</h2>
        {hasSample && <span><time dateTime={reading.observedAt}>{serviceReading(reading.observedAt)}</time></span>}
      </div>
      {hasSample ? <dl className="mobile-metrics flex flex-wrap gap-x-4 gap-y-2.5 mt-3 mb-0 mx-0 *:flex-auto">
        {reading.batteryV != null && <div><dt>{t("Service.battery")}</dt><dd>{telemetryNumber.format(reading.batteryV)} {t("Service.v")}</dd></div>}
        {reading.odometerKm != null && <div><dt>{t("Service.odometer")}</dt><dd>{serviceKm(reading.odometerKm)}</dd></div>}
        {reading.fuelPct != null && <div><dt>{t("Service.fuel")}</dt><dd>{telemetryNumber.format(reading.fuelPct)}%</dd></div>}
        {!!reading.dtcCodes?.length && <div><dt>{t("Service.faultCodes")}</dt><dd>{reading.dtcCodes.join(", ")}</dd></div>}
      </dl> : <Status pending={telemetry.isPending} error={telemetry.isError} offline={!isOnline && (telemetry.isPaused || telemetry.isPending)} retry={() => void telemetry.refetch()} />}
    </section>}
    {(remarks.length > 0 || issues.length > 0 || records.isError || maintenance.issuesQuery.isError) && <section className="auto-section service-remarks">
      <div className="auto-section-title"><h2>{t("Service.remarks")}</h2></div>
      {remarks.map(note => <button className="auto-row" type="button" key={note.id} onClick={() => setNote(note)}>
        <Glyph name="alert" />
        <span className="note-excerpt">{note.text || note.fileName}
          <small>{remarkDate(note.createdAt)}{note.fileName ? ` · ${t("Service.attachment")}` : ""}</small>
        </span><Glyph name="chevron-right" className="sm" />
      </button>)}
      {issues.map(issue => <button className="auto-row" type="button" key={issue.id} onClick={() => forms.serviceControls.onOpenIssue(issue)}>
        <Glyph name="alert" />
        <span className="note-excerpt">{issue.title}<small>{issueImportance[issue.severity]} · <time dateTime={issue.reportedDate}>{serviceDay(issue.reportedDate)}</time></small></span>
        <Glyph name="chevron-right" className="sm" />
      </button>)}
      {(records.isError || maintenance.issuesQuery.isError) && <Status pending={false} error retry={() => {
        if (records.isError) void records.refetch();
        if (maintenance.issuesQuery.isError) void maintenance.issuesQuery.refetch();
      }} />}
    </section>}
    <div className="service-task-tools flex flex-wrap items-center gap-2">
      {canReport && <button type="button" className="btn-primary" onClick={reportIssue}>{t("Service.reportAnIssue")}</button>}
      <button type="button" className="auto-row" aria-haspopup="dialog" onClick={() => setTools(true)}>
        <span>{t("Service.serviceTools")}</span><Glyph name="chevron-right" className="sm" />
      </button>
    </div>
    {emptyTelemetry && <p className="service-obd-hint my-4! flex items-center gap-2 text-secondary text-caption [&_.ic]:flex-none">
      <Glyph name="gauge" />{t("Service.telemetrySetup")}
    </p>}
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

const swipeBackdrop = "task-swipe-backdrop pointer-events-none absolute inset-0 flex items-center gap-1 px-4 text-caption font-[number:var(--weight-semibold)] opacity-0";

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
  const quickPostpone = canPostponeByWeek(task);
  const laterLabel = quickPostpone ? t("Service.later") + " · " + t("Service.plusWeek") : t("MaintenanceSheets.postponeTask");
  const enabled = doneAllowed || laterAllowed;
  const blocked = Boolean(pending);
  const swipeEnabled = enabled && !blocked;
  const phase = pendingTaskPhase(pending);
  const taskContextId = useId();
  const dateOnly = !warn && task.dueDate && !task.intervalMonths && !task.intervalKm && !task.dueOdometerKm
    ? formatFullDateRu(task.dueDate).replace(/\sг\.$/, "") : null;
  const rootRef = useRef<HTMLDivElement>(null);
  const cardRef = useRef<HTMLDivElement>(null);
  const locked = useRef(false);
  const suppressClick = useRef(false);

  function resetDrag() {
    locked.current = false;
    cardRef.current?.removeAttribute("data-dragging");
    cardRef.current?.style.removeProperty("--swipe-shift");
    rootRef.current?.removeAttribute("data-swipe-dir");
  }

  const bindSwipe = useDrag<PointerEvent>(({ event, first, last, cancel, canceled, movement: [dx, dy], velocity, direction }) => {
    if (first) {
      suppressClick.current = false;
      const target = event.target;
      if (!swipeEnabled || !event.isPrimary || event.button !== 0 ||
          (target instanceof Element && target.closest("[data-task-action], a, input, textarea, select, [contenteditable]")) ||
          (window.visualViewport?.scale ?? 1) > 1 || isEdgeBlocked(event.clientX, window.innerWidth)) {
        cancel();
      }
      return;
    }
    if (last || canceled || !swipeEnabled) {
      const commit = locked.current && swipeEnabled && !canceled && event.type === "pointerup" && Math.abs(dx) > Math.abs(dy);
      resetDrag();
      if (!commit) return;
      const action = resolveTaskSwipe(dx, velocity[0] * direction[0]);
      if (action === "done" && doneAllowed) onAction("done");
      else if (action === "later" && laterAllowed) onAction("later");
      return;
    }
    if (!locked.current) {
      if (Math.hypot(dx, dy) < 8) return;
      suppressClick.current = true;
      if (Math.abs(dy) > Math.abs(dx)) return cancel();
      locked.current = true;
      if (event.isTrusted) rootRef.current?.setPointerCapture(event.pointerId);
      cardRef.current?.setAttribute("data-dragging", "");
    }
    const distance = Math.abs(dx);
    const shift = distance <= TASK_SWIPE_THRESHOLD_PX
      ? dx
      : Math.sign(dx) * (TASK_SWIPE_THRESHOLD_PX + resistance(distance - TASK_SWIPE_THRESHOLD_PX, 60));
    cardRef.current?.style.setProperty("--swipe-shift", `${shift}px`);
    rootRef.current?.setAttribute("data-swipe-dir", dx > 0 ? "done" : "later");
  }, { pointer: { capture: false, keys: false } });

  function onClickCapture(event: MouseEvent<HTMLDivElement>) {
    if (suppressClick.current && event.detail) {
      event.preventDefault();
      event.stopPropagation();
      suppressClick.current = false;
    }
  }

  return <div className="task-swipe" ref={rootRef} data-phase={phase} data-swipe={swipeEnabled || undefined} inert={blocked}
    {...bindSwipe()} onClickCapture={onClickCapture}>
    <div className={`${swipeBackdrop} task-swipe-backdrop-done justify-start bg-(--success-soft) text-(--success)`} aria-hidden="true">
      <Glyph name="check" /><span>{t("Service.done")}</span>
    </div>
    <div className={`${swipeBackdrop} task-swipe-backdrop-later justify-end bg-(--warning-soft) text-(--warning)`} aria-hidden="true">
      <Glyph name="clock" /><span>{quickPostpone ? t("Service.plusWeek") : t("Service.later")}</span>
    </div>
    <div className="task-swipe-card relative z-1 flex items-center gap-2 bg-canvas" ref={cardRef}>
      <button className="task-row-main r-row" type="button" disabled={blocked} onClick={onOpen}>
        <span className={`op-ico tint-${warn ? "amber" : "teal"}`}><Glyph name={warn ? "alert" : "wrench"} /></span>
        <div className="r-main" id={taskContextId}>
          <div className="r-title">{task.title}</div>
          <div className="r-meta">
            <PlanProgress task={task} />{dateOnly ? <>{t("Service.dueBy")} {dateOnly}</> : rhythm}
            {estimate && <> · <span className="mobile-service-money whitespace-nowrap tabular-nums">{estimate}</span></>}
            {task.assignedUserId != null && <> · <span className="plan-assignee inline-block rounded-control bg-(--surface-2) px-[0.4em] text-secondary">{maintenanceAssigneeLabel(task)}</span></>}
          </div>
          {!dateOnly && <span className="task-row-status" data-warn={warn || undefined}>{right}</span>}
        </div>
      </button>
      <div className="task-row-actions">
        <GlassSurface variant="pill" className="task-glass" aria-hidden="true" />
        <button type="button" className="task-row-action task-row-action-done" data-task-action="done"
          aria-label={t("MaintenanceItemSheet.markComplete")} title={t("MaintenanceItemSheet.markComplete")}
          aria-describedby={taskContextId} aria-haspopup="dialog"
          disabled={!doneAllowed || blocked}
          onClick={onOpen} />
        <button type="button" className="task-row-action task-row-action-later" data-task-action="later"
          aria-label={laterLabel} title={quickPostpone ? t("Service.laterByWeek") : laterLabel}
          aria-describedby={taskContextId} aria-haspopup={quickPostpone ? undefined : "dialog"}
          disabled={!laterAllowed || blocked}
          onClick={() => onAction("later")}>
          {quickPostpone ? <span className="text-caption whitespace-nowrap">{t("Service.plusWeek")}</span> : <Glyph name="clock" />}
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
  const { car, maintenance, forms, expenses, scrollRef, serviceTabRequest, selectServiceTab, notify, platform, isOnline, isArchived, openLastOrder, openEstimate, goalActivation, sheets, openSeasonalTires } = useMobile();
  const { currency } = useCarScope();
  const [tab, setTab] = useState<Tab>("plan");
  const [sheet, setSheet] = useState<OpenSheet>(null);
  const masterDetail = useWideMasterDetail(platform);
  const logs = useServiceMapQuery(tab === "history");
  const workOpener = useRef<HTMLButtonElement>(null);
  const historyLog = masterDetail && sheet?.kind === "history" ? sheet.log : null;
  const splitHistory = masterDetail && tab === "history" && Boolean(historyLog || logs.data?.logs.length);
  const tabButtons = useRef<(HTMLElement | null)[]>([]);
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
        const useMileage = hasFreshMileage(carRef.current.odometerUpdatedAt) ? carRef.current.odometerKm || undefined : undefined;
        await completeRef.current.mutateAsync({
          id: current.taskId,
          body: { doneDate: todayIso(), odometerKm: useMileage },
          idempotencyKey: current.idempotencyKey,
          file: null,
        });
      } else {
        const updated = await postponeRef.current.mutateAsync({ id: current.taskId, body: { postponeDays: 7 } });
        if (updated.dueDate && mounted.current && pendingRef.current.size === 0) {
          showToastRef.current({ success: true, message: t("Service.newDueDate", { date: formatFullDateRu(updated.dueDate) }) });
        }
      }
    } catch (error) {
      showToastRef.current({ message: getErrorMessage(error) }, 3600);
    } finally {
      inFlightEntries.current.delete(current.taskId);
      if (mounted.current) setInFlightIds(new Set(inFlightEntries.current.keys()));
    }
  }

  function queueTaskAction(task: MaintenanceItem, action: TaskSwipeAction) {
    if (action === "later" && !canPostponeByWeek(task)) {
      forms.openPostpone(task);
      return;
    }
    const queued = enqueuePendingTask(pendingRef.current, task.id, action, generateIdempotencyKey);
    if (queued.deduped) return;
    pendingRef.current = queued.pending;
    setPending(queued.pending);
    const { entry } = queued;
    const timer = window.setTimeout(() => { void flushPendingEntry(entry); }, TASK_UNDO_WINDOW_MS);
    pendingTimers.current.set(task.id, timer);
    showToastRef.current({
      success: action === "done",
      message: t(action === "done" ? "Service.taskDoneToast" : "Service.postponingDate"),
      actionLabel: t("Service.undo"),
      onAction: () => {
        if (pendingRef.current.get(entry.taskId) !== entry) return;
        clearPendingTimer(entry.taskId);
        const next = cancelPendingTask(pendingRef.current, entry.taskId).pending;
        pendingRef.current = next;
        setPending(next);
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

  // On phones the section tabs sit in the dock, above the main navigation.
  const [dockRow, setDockRow] = useState<Element | null>(null);
  useLayoutEffect(() => setDockRow(document.querySelector(".tabbar .dock-row")), []);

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
      closeHistory();
    }
    document.addEventListener("keydown", closeOnEscape);
    return () => document.removeEventListener("keydown", closeOnEscape);
  }, [masterDetail, sheet]);

  function select(index: number) {
    const selected = tabs[index];
    if (!selected) return;
    previous.current = tabs.findIndex(([key]) => key === tab);
    setTab(selected[0]);
    if (scrollRef.current) scrollRef.current.scrollTop = 0;
  }

  function close() { setSheet(null); }
  function closeHistory() {
    const opener = workOpener.current;
    close();
    if (!opener?.isConnected) return;
    opener.focus({ preventScroll: true });
    opener.scrollIntoView({ block: "nearest", behavior: "instant" });
  }
  function saved(message: string, result: Tab) {
    close();
    selectServiceTab(result);
    if (platform !== "mobile" && result !== tab) {
      requestAnimationFrame(() => tabButtons.current[tabs.findIndex(([key]) => key === result)]?.focus({ preventScroll: true }));
    }
    notify(message);
  }

  const sections = <Tabs.List className="service-tabs" aria-label={t("Service.serviceSections")}
      render={platform === "mobile" ? <GlassSurface variant="dock" /> : undefined}>
      {tabs.map(([key, title], index) => <Tabs.Tab key={key} value={key} id={`svc-tab-${key}`} aria-controls={`m-svc-${key}`} data-service-tab={key}
        indicator={key === tab ? "service-tab" : undefined} ref={button => { tabButtons.current[index] = button; }}>
        {title}
      </Tabs.Tab>)}
    </Tabs.List>;

  return <>
    {platform === "mobile" ? <h1 className="sr-only">{t("Service.service")}</h1> : <MobileHead title={t("Service.service")} />}
    <Tabs.Root value={tab} onValueChange={value => select(tabs.findIndex(([key]) => key === value))}
      className={`service-sections${splitHistory ? " service-sections-split" : ""}`}>
      <select className="service-section-picker" aria-label={t("Service.serviceSections")} value={tab}
        aria-controls={`m-svc-${tab}`} onChange={event => select(event.target.selectedIndex)}>
        {tabs.map(([key, title]) => <option key={key} value={key}>{title}</option>)}
      </select>
      {platform !== "mobile" ? sections : dockRow && createPortal(sections, dockRow)}
      <div className={splitHistory ? "service-panels service-split" : "service-panels"}>
      {tabs.map(([key], index) => <Tabs.Panel key={key} value={key} keepMounted
        data-back={index < previous.current || undefined} className="service-panel" id={`m-svc-${key}`} aria-labelledby={`svc-tab-${key}`}>
        {key === tab && (key === "plan" ? <section className="auto-section">
          <div className="auto-section-title"><h2>{t("Service.maintenancePlan")}</h2></div>
          <RecommendationsPanel
            plannedIds={new Set(tasks.map(({ task }) => task.id))}
            onOpenTires={openSeasonalTires}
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
            : <div className={emptyStateClass} role={planEmptyState !== "actionable" ? "status" : undefined}>
              <div aria-hidden="true"><Glyph name="calendar" /><Glyph name="wrench" /></div>
              <p>{t("Service.noPlannedWorkYet")}</p>
              <p className={emptyHintClass}>
                {planEmptyState === "readonly" ? t("Service.planReadOnlyHint")
                  : planEmptyState === "offline_empty" ? t("Service.planOfflineHint")
                  : platform === "mobile" ? t("Service.planEmptyMobileHint") : t("Service.planEmptyHint")}
              </p>
              {planEmptyState === "actionable" && <>
                <div className="plan-template-list flex w-full max-w-[36rem] flex-wrap justify-center gap-2" role="group" aria-label={t("Service.starterTemplates")}>
                  {planTemplates.map(template => {
                    const preset = buildServicePlanPreset(template, car.odometerKm, goalActivation.state.unknownHistory);
                    return (
                      <button key={template.id} type="button" className="plan-template-chip inline-flex min-h-tap flex-col items-start gap-0.5"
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
                <div className="plan-empty-actions flex flex-wrap justify-center gap-2">
                  {platform !== "mobile" && planActions.canAddTask && <button type="button" className="btn-primary" data-plan-add="" aria-haspopup="dialog" onClick={() => setMenu(true)}>{t("Service.addWork")}</button>}
                  {planActions.canUploadWorkOrder && openLastOrder && <button type="button" className="btn-ghost" onClick={openLastOrder}>{t("Service.uploadWorkOrder")}</button>}
                  {planActions.canCheckEstimate && openEstimate && <button type="button" className="btn-ghost" onClick={openEstimate}>{t("Service.checkEstimate")}</button>}
                </div>
              </>}
            </div>}
        </section> : key === "history" ? <WorkHistory logs={logs} selectedId={historyLog?.id} onOpen={(log, row) => {
          workOpener.current = row;
          setSheet({ kind: "history", log });
        }} onRecordWork={() => setSheet({ kind: "work" })} /> : <Diagnostics />)}
      </Tabs.Panel>)}
      {splitHistory && (historyLog
        ? <WorkDetail mode="inline" log={historyLog} onClose={closeHistory} />
        : <aside className="master-detail-pane master-detail-empty-pane" aria-label={t("Service.workDetails")}>
          <div className="master-detail-empty" role="status">
            <Glyph name="history" />
            <p>{t("Service.selectWorkToViewDetails")}</p>
          </div>
        </aside>)}
      </div>
    </Tabs.Root>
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
  const first = useRef<HTMLButtonElement>(null);
  const viewport = host?.viewport;
  const register = host?.registerOpenSheet;
  const { platform } = useMobile();
  const wide = platform !== "mobile";
  const workHint = !wide ? t("Service.alreadyDone") : undefined;
  const planHint = !wide ? t("Service.stillToDo") : undefined;
  useLayoutEffect(() => register?.(), [register]);
  const close = useRef(onClose);
  useLayoutEffect(() => { close.current = onClose; }, [onClose]);
  useEffect(() => syncTelegramBackButton(true, () => close.current(), 1), []);

  if (!viewport) return null;
  const anchor = () => viewport.querySelector<HTMLElement>(opener);
  return <Popover className="overlay-panel service-menu" layerClassName="service-menu-layer"
      container={viewport} anchor={anchor} above={!wide && !anchor()?.hasAttribute("data-plan-add")}
      onDismiss={onClose} initialFocus={first} finalFocus={false} data-open="true" aria-label={t("Service.serviceEntry")}
      onKeyDown={event => {
        if (["Tab", "ArrowUp", "ArrowDown", "Home", "End"].includes(event.key)) {
          event.preventDefault();
          const buttons = event.currentTarget.querySelectorAll("button");
          if (!buttons?.length) return;
          const current = Array.from(buttons).findIndex(button => button === document.activeElement);
          const direction = event.key === "ArrowUp" || event.shiftKey ? -1 : 1;
          const next = event.key === "Home" ? 0 : event.key === "End" ? buttons.length - 1
            : (current + direction + buttons.length) % buttons.length;
          buttons[next]?.focus({ preventScroll: true });
          buttons[next]?.scrollIntoView({ block: "nearest" });
        }
      }}>
      <button type="button" ref={first} data-action="add-service" aria-label={t("Service.recordWork")} aria-description={workHint} onClick={() => { choose("work"); }}>
        <Glyph name="work-record" /><span>{t("Service.recordWork")}{workHint && <small>{workHint}</small>}</span>
      </button>
      <button type="button" data-action="add-plan" aria-label={t("Service.addTask")} aria-description={planHint} onClick={() => { choose("plan"); }}>
        <Glyph name="calendar" /><span>{t("Service.addTask")}{planHint && <small>{planHint}</small>}</span>
      </button>
      {!wide && <button type="button" onClick={() => {
        choose("tools");
      }}>
        <Glyph name="sliders" />{t("Service.serviceTools")}
      </button>}
  </Popover>;
}

export function ServiceMenu({ onClose, opener = "[data-service-pencil]" }: { opener?: string; onClose: () => void }) {
  const { notify, goalActivation, selectServiceTab } = useMobile();
  const { canWriteNonFuel } = useGarageAccess();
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
  if (!canWriteNonFuel) return <ServiceTools onClose={close} />;
  if (action === "plan") return <ServicePlanSheet defaultUnknownHistory={goalActivation.state.unknownHistory} onClose={close} onSaved={saved} />;
  if (action === "tools") return <ServiceTools onClose={close} />;
  if (action === "work") return <ServiceWorkSheet onClose={close} onSaved={saved} />;
  return <ServicePopover opener={opener} onClose={close} choose={setAction} />;
}
