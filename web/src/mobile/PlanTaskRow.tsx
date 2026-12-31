import { useId, useRef, type MouseEvent } from "react";
import { useDrag } from "@use-gesture/react";
import type { MaintenanceItem } from "@shared/types";
import { maintenanceAssigneeLabel } from "../components/MaintenanceAssigneeField.tsx";
import { formatFullDateRu } from "../lib/date.ts";
import { useGarageAccess } from "../lib/garage-access.tsx";
import { resistance } from "../lib/gesture.ts";
import { t } from "../lib/i18n.ts";
import { GlassSurface } from "../ui/GlassSurface.tsx";
import { useMobile } from "./context.ts";
import { canPostponeByWeek } from "./ServiceData.ts";
import { isEdgeBlocked, pendingTaskPhase, resolveTaskSwipe, TASK_SWIPE_THRESHOLD_PX, type PendingTaskEntry, type TaskSwipeAction } from "./taskSwipeModel.ts";
import { Glyph } from "./ui.tsx";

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

export function PlanTaskRow({ task, warn, right, rhythm, estimate, onOpen, pending, onAction }: {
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
