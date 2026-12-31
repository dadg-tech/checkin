import { MaintenanceQuickSetupCard } from "../components/ProgressiveOnboarding.tsx";
import { Warranties } from "../components/Warranties.tsx";
import "../styles/records.css";
import "../styles/secondary.css";
import "./styles/service.css";
import { Tabs } from "../ui/Tabs.tsx";
import { GlassSurface } from "../ui/GlassSurface.tsx";
import { createPortal } from "react-dom";
import { lazy, Suspense, useEffect, useLayoutEffect, useRef, useState } from "react";
import type { MaintenanceItem, ServiceMapLog } from "@shared/types";
import { RecommendationsPanel } from "../components/RecommendationsPanel.tsx";
import { getErrorMessage } from "../lib/api.ts";
import { useCarScope } from "../lib/car-scope.ts";
import { formatFullDateRu, todayIso } from "../lib/date.ts";
import { generateIdempotencyKey } from "../lib/draft.ts";
import { useGarageAccess } from "../lib/garage-access.tsx";
import { t } from "../lib/i18n.ts";
import { formatOdometerKm } from "../lib/money.ts";
import { resolveOnboardingRole } from "../lib/onboarding.ts";
import {
  useCompleteMaintenanceItemMutation,
  usePostponeMaintenanceItemMutation,
  useServiceMapQuery,
} from "../lib/queries.ts";
import {
  cancelPendingTask,
  claimPendingTask,
  enqueuePendingTask,
  flushPendingTasks,
  TASK_UNDO_WINDOW_MS,
  type PendingTaskEntry,
  type PendingTaskMap,
  type TaskSwipeAction,
} from "./taskSwipeModel.ts";
import { useMobile, useWorkspaceFeatures } from "./context.ts";
import {
  buildServicePlanPreset,
  getServicePlanTemplates,
  resolveServiceEmptyActions,
  resolveServiceEmptyState,
} from "./empty-states.ts";
import { canPostponeByWeek, hasFreshMileage, isPlanTask, taskLabels, unscheduledTask } from "./ServiceData.ts";
import { PlanTaskRow } from "./PlanTaskRow.tsx";
import { ServiceDiagnostics } from "./ServiceDiagnostics.tsx";
import { ServiceStatus, WorkDetail, WorkHistory, emptyHintClass, emptyStateClass } from "./ServiceHistory.tsx";
import { ServicePlanSheet, type ServicePlanPreset } from "./ServicePlan.tsx";
import { ServiceWorkSheet } from "./ServiceWork.tsx";
import { ServiceMenu } from "./ServiceMenu.tsx";
import { Glyph, MobileHead } from "./ui.tsx";
import { hasOpenDialog, shouldCloseDetailOnEscape, useWideMasterDetail } from "./master-detail.ts";
import "./Service.css";
import "./master-detail.css";

export { ServiceWorkSheet } from "./ServiceWork.tsx";

const ServiceInsights = lazy(() => import("./ServiceInsights.tsx"));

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

export default function Service() {
  const { manageCar, editor, readOnly, canAssignMaintenance, canChangeRecord } = useGarageAccess();
  const [menu, setMenu] = useState(false);
  const previous = useRef(0);
  const { car, maintenance, forms, expenses, scrollRef, serviceTabRequest, selectServiceTab, notify, platform, isOnline, isArchived, openLastOrder, openEstimate, goalActivation, sheets, openSeasonalTires } = useMobile();
  const { autoOpenMaintenancePlan } = useWorkspaceFeatures();
  const { currency } = useCarScope();
  const [tab, setTab] = useState<Tab>(autoOpenMaintenancePlan ? "plan" : serviceTabRequest?.tab ?? "plan");
  useEffect(() => { if (autoOpenMaintenancePlan) setTab("plan"); }, [autoOpenMaintenancePlan]);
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
  const documents = (query.data?.items ?? []).filter(item => item.kind === "document");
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
          {canAssignMaintenance && !isArchived && <MaintenanceQuickSetupCard car={car}
            allowSetup={Boolean(query.data && !tasks.length && isOnline)} autoOpen={autoOpenMaintenancePlan}
            defaultUnknownHistory={goalActivation.state.unknownHistory} onOpenLastOrder={openLastOrder} onSaved={notify} />}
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
              ? <ServiceStatus pending={planEmptyState === "loading"} error={planEmptyState === "error"} offline={planEmptyState === "offline_unavailable"} retry={() => void query.refetch()} />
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
          <section className="auto-section" aria-labelledby="service-documents-heading">
            <div className="auto-section-title">
              <h2 id="service-documents-heading">{t("MaintenanceTab.insuranceAndDocuments")}</h2>
              {canAssignMaintenance && isOnline && !isArchived && <button type="button" className="btn-ghost"
                onClick={() => forms.openMaintenanceSheet({ kind: "addItem", initialKind: "document" })}>{t("MaintenanceTab.add")}</button>}
            </div>
            {documents.map(item => <button type="button" className="auto-row" key={item.id} onClick={() => forms.openMaintenanceItem(item)}>
              <Glyph name="doc" /><span>{item.title}<small>{taskLabels(item, currency, freshMileage).right}</small></span>
              <Glyph name="chevron-right" className="sm" />
            </button>)}
          </section>
          <Suspense fallback={null}><ServiceInsights /></Suspense>
        </section> : key === "history" ? <><WorkHistory logs={logs} selectedId={historyLog?.id} onOpen={(log, row) => {
          workOpener.current = row;
          setSheet({ kind: "history", log });
        }} onRecordWork={() => setSheet({ kind: "work" })} />
          <Warranties onNotify={notify} reminders={maintenance.remindersQuery.data?.botConfigured} />
        </> : <ServiceDiagnostics />)}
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
