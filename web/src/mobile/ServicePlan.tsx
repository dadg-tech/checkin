import { useId, useRef, useState, type SubmitEvent } from "react";
import type { MaintenanceItem } from "@shared/types";
import { getErrorMessage } from "../lib/api.ts";
import { useGarageAccess } from "../lib/garage-access.tsx";
import { t } from "../lib/i18n.ts";
import { distanceLabel } from "../lib/money.ts";
import { useCreateMaintenanceItemMutation, useUpdateMaintenanceItemMutation } from "../lib/queries.ts";
import { regional } from "../lib/regional.ts";
import { useMobile } from "./context.ts";
import {
  buildServicePlanSubmission,
  type ServicePlanPeriod,
  type ServicePlanPreset,
} from "./empty-states.ts";
import { MaintenanceAssigneeField } from "../components/MaintenanceAssigneeField.tsx";
import { ReadingInput } from "../components/ReadingInput.tsx";
import { Glyph } from "../ui/Icon.tsx";
import { useDiscardChanges } from "../ui/useDiscardChanges.tsx";
import { ServiceForm, serviceField, serviceHint } from "./ServiceForm.tsx";

export type { ServicePlanPreset };

export function ServicePlanSheet({ task, preset, defaultUnknownHistory = false, onClose, onSaved }: {
  task?: MaintenanceItem;
  preset?: ServicePlanPreset;
  defaultUnknownHistory?: boolean;
  onClose: () => void;
  onSaved: (message: string) => void;
}) {
  const { car, isOnline, maintenance, sheets } = useMobile();
  const access = useGarageAccess();
  const locked = !isOnline || !access.canAssignMaintenance || (task !== undefined && !access.canChangeRecord(task.createdBy));
  const create = useCreateMaintenanceItemMutation();
  const update = useUpdateMaintenanceItemMutation();
  const initialPeriod: ServicePlanPeriod = preset?.period ?? (!task && defaultUnknownHistory ? "months" : "once");
  const initialMonths = preset?.months ?? (!task && defaultUnknownHistory ? "12" : "");
  const initialKm = preset?.km ?? "";
  const [assignee, setAssignee] = useState(task?.assignedUserId ?? null);
  const assignees = maintenance.maintenanceQuery.data?.assignees;
  const assignmentChanged = assignee !== (task?.assignedUserId ?? null);
  const [title, setTitle] = useState(task?.title ?? preset?.title ?? "");
  const [period, setPeriod] = useState<ServicePlanPeriod>(initialPeriod);
  const [km, setKm] = useState(initialKm);
  const [months, setMonths] = useState(initialMonths);
  const [unknownHistory, setUnknownHistory] = useState(preset?.unknownHistory ?? defaultUnknownHistory);
  const [onceDate, setOnceDate] = useState("");
  const [calendarDate, setCalendarDate] = useState("");
  const firstDue = useRef<HTMLInputElement>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string>();
  const savingRef = useRef(false);
  const historyHintId = useId();
  const mileageHintId = useId();
  const showCalendar = period === "months" || period === "both";
  const showMileage = period === "km" || period === "both";
  const needsMileage = showMileage && !car.odometerKm;
  const { requestClose, discardDialog } = useDiscardChanges({
    dirty: title !== (task?.title ?? preset?.title ?? "") || period !== initialPeriod || months !== initialMonths ||
      km !== initialKm || Boolean(onceDate || calendarDate) || assignmentChanged || unknownHistory !== (preset?.unknownHistory ?? defaultUnknownHistory),
    busy: saving, onClose,
  });

  function handlePeriodChange(next: ServicePlanPeriod) {
    setPeriod(next);
    setError(undefined);
  }

  function handleUnknownHistoryChange(checked: boolean) {
    setUnknownHistory(checked);
    setError(undefined);
  }

  async function submit(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault();
    if (savingRef.current || locked || needsMileage) return;
    const prepared = buildServicePlanSubmission({
      title,
      isEdit: Boolean(task),
      period,
      months,
      km,
      unknownHistory: showCalendar && unknownHistory,
      dueDate: period === "once" ? onceDate : showCalendar && unknownHistory ? calendarDate : "",
      carOdometerKm: car.odometerKm,
    });
    if (!prepared.ok) {
      setError(prepared.error);
      return;
    }
    savingRef.current = true;
    setSaving(true);
    setError(undefined);
    try {
      const body = { ...prepared.body, ...(assignmentChanged && { assignedUserId: assignee }) };
      if (task) await update.mutateAsync({ id: task.id, body });
      else await create.mutateAsync(body);
      onSaved(task ? t("ServicePlan.taskUpdated") : t("ServicePlan.taskAddedToThePlan"));
    } catch (err) {
      setError(getErrorMessage(err));
    } finally {
      savingRef.current = false;
      setSaving(false);
    }
  }

  return <ServiceForm title={task ? t("ServicePlan.editTask") : t("ServicePlan.addTask")}
    onClose={requestClose} discardDialog={discardDialog} onSubmit={event => void submit(event)}
    submitLabel={task ? t("ServicePlan.saveTask") : t("ServicePlan.addToPlan")}
    busy={saving} disabled={locked || needsMileage || !title.trim()}>
    <label className={serviceField}>{t("ServicePlan.name")}
      <input className="input" name="taskName" maxLength={80} value={title} required pattern={".*\\S.*"}
        placeholder={t("ServicePlan.forExampleReplaceTheWipers")}
        readOnly={saving} onChange={event => { setTitle(event.target.value); setError(undefined); }} />
    </label>
    {!task && <>
      {period === "once" && <div className="service-first-due grid grid-cols-[minmax(0,1fr)_auto] items-end">
        <label className={serviceField}>{t("ServicePlan.firstDueDate")}
          <span className="service-work-date grid min-w-0">
            <input ref={firstDue} className="input" name="dueDate" type="date" value={onceDate} disabled={saving}
              onChange={event => { setOnceDate(event.target.value); setError(undefined); }} />
            {!onceDate && <span>{t("ServiceData.noDeadline")}</span>}
          </span>
        </label>
        {onceDate && <button type="button" disabled={saving} aria-label={t("ServicePlan.clearDueDate")}
          onClick={() => { setOnceDate(""); setError(undefined); firstDue.current?.focus(); }}>
          <Glyph name="xmark" className="sm" />
        </button>}
      </div>}
      <label className={serviceField}>{t("ServicePlan.repeat")}
        <select className="input" name="period" value={period} disabled={saving} onChange={event => handlePeriodChange(event.target.value as ServicePlanPeriod)}>
          <option value="once">{t("ServicePlan.once")}</option>
          <option value="km">{t("ServicePlan.byMileage")}</option>
          <option value="months">{t("ServicePlan.byCalendar")}</option>
          <option value="both">{t("ServicePlan.byCalendarAndMileage")}</option>
        </select>
      </label>
      {showMileage && <label className={serviceField}>{distanceLabel(t("ServicePlan.intervalKm"))}
        <ReadingInput className="input" name="km" unit={regional.distance}
          value={km} required readOnly={saving} aria-describedby={needsMileage ? mileageHintId : undefined}
          onReading={value => { setKm(value); setError(undefined); }} />
      </label>}
      {showCalendar && <>
        <label className={serviceField}>{t("ServicePlan.intervalMonths")}
          <input className="input" name="months" type="number" inputMode="numeric" min={1} max={120} step={1}
            value={months} required readOnly={saving} onChange={event => { setMonths(event.target.value); setError(undefined); }} />
        </label>
        <label className="mobile-service-check flex min-h-tap items-center gap-2.5 py-1 text-caption font-[number:var(--weight-semibold)]">
          <input type="checkbox" name="unknownHistory" checked={unknownHistory} disabled={saving}
            onChange={event => handleUnknownHistoryChange(event.target.checked)} />
          <span>{t("ServicePlan.unknownHistoryToggle")}</span>
        </label>
        {unknownHistory && <>
          <label className={serviceField}>{t("ServicePlan.nextDueDateOptional")}
            <input className="input" name="dueDate" type="date" value={calendarDate} disabled={saving} aria-describedby={historyHintId}
              onChange={event => { setCalendarDate(event.target.value); setError(undefined); }} />
          </label>
          <p id={historyHintId} className={serviceHint}>{t("ServicePlan.unknownHistoryHint")}</p>
        </>}
      </>}
    </>}
    <label className={serviceField}>{t("MaintenanceAssigneeField.assignee")}
      <MaintenanceAssigneeField value={assignee} assignees={assignees ?? []}
        disabled={locked || saving || !assignees} onChange={setAssignee} />
    </label>
    {needsMileage && <div className="flex flex-wrap items-center justify-between gap-2">
      <p id={mileageHintId} className={serviceHint} role="status">{t("ServicePlan.recordTheCarSOdometerInTheGarage")}</p>
      <button type="button" className="btn-ghost min-h-tap" onClick={() => sheets.handleOpenCarSheet("odometer")}>{t("Home.setMileage")}</button>
    </div>}
    {locked && isOnline && <p className={serviceHint} role="status">{t("Home.readOnly")}</p>}
    {!isOnline && <p className={serviceHint} role="status">{t("ServicePlan.connectToTheInternetToSaveTheTask")}</p>}
    {error && <p className={`${serviceHint} mobile-service-error`} role="alert">{error}</p>}
  </ServiceForm>;
}
