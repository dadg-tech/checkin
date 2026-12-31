import "../styles/records.css";
import "../styles/secondary.css";
import { Icon } from "../ui/Icon.tsx";
import { t } from "../lib/i18n.ts";
import { ledgerLabel } from "../lib/money.ts";
import { useRef, useState } from "react";
import { formatFullDateRu } from "../lib/date.ts";
import { zodResolver } from "@hookform/resolvers/zod";
import { useForm, useWatch } from "react-hook-form";
import type { z } from "zod";
import type { MaintenanceItem, MaintenanceKind, RecordAuthor, ServiceZone } from "@shared/types";
import { useGarageAccess } from "../lib/garage-access.tsx";
import { maintenanceItemSchema, formatMaintenanceRemaining } from "../lib/maintenance.ts";
import { formatKopecks, kopecksToInputString } from "../lib/money.ts";
import {
  useCreateMaintenanceItemMutation,
  useDeleteMaintenanceItemMutation,
  useUpdateMaintenanceItemMutation,
} from "../lib/queries.ts";
import { MaintenanceField, MaintenanceFormSheet, DistanceInput, MaintenanceInput } from "./MaintenanceFormSheet.tsx";
import { MaintenanceForecastDate, MaintenanceStatusPill } from "./MaintenanceRows.tsx";
import { MaintenanceAssigneeField } from "./MaintenanceAssigneeField.tsx";
import { OptionalZones } from "./bmw/ZoneSheets.tsx";
import { useDiscardChanges } from "../ui/useDiscardChanges.tsx";

type ItemForm = z.input<typeof maintenanceItemSchema>;
type ItemValues = z.output<typeof maintenanceItemSchema>;

interface BaseProps {
  bmw?: boolean;
  assignees?: RecordAuthor[];
  isOnline?: boolean;
  onClose: () => void;
  onSaved: (message: string) => void;
  onOrganize?: (id: number) => void;
  onComplete: (item: MaintenanceItem) => void;
  onPostpone: (item: MaintenanceItem) => void;
}

type MaintenanceItemSheetProps = BaseProps & (
  | { mode: "add"; initialKind: MaintenanceKind }
  | { mode: "edit"; item: MaintenanceItem }
);

export function MaintenanceItemSheet(props: MaintenanceItemSheetProps) {
  const { onClose, onSaved, onComplete, onPostpone } = props;
  const item = props.mode === "edit" ? props.item : null;
  const { canAssignMaintenance, canChangeRecord, canCompleteMaintenance } = useGarageAccess();
  const canChange = canAssignMaintenance && (!item || canChangeRecord(item.createdBy));
  const [assignee, setAssignee] = useState(item?.assignedUserId ?? null);
  const assignmentChanged = assignee !== (item?.assignedUserId ?? null);
  const canAssign = canAssignMaintenance && props.isOnline !== false && props.assignees !== undefined;
  const create = useCreateMaintenanceItemMutation();
  const update = useUpdateMaintenanceItemMutation();
  const remove = useDeleteMaintenanceItemMutation();
  const [error, setError] = useState<unknown>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const recurrence = useRef<HTMLDetailsElement>(null);
  const [zones, setZones] = useState<ServiceZone[]>([]);
  const [showDocumentMileage, setShowDocumentMileage] = useState(Boolean(
    item && (item.intervalKm !== null || item.dueOdometerKm !== null
      || item.lastDoneOdometerKm !== null || item.remindKmBefore > 0),
  ));
  const { control, register, handleSubmit, formState: { errors, isSubmitting, isDirty } } =
    useForm<ItemForm, unknown, ItemValues>({
      resolver: zodResolver(maintenanceItemSchema),
      defaultValues: {
        kind: props.mode === "edit" ? props.item.kind : props.initialKind,
        title: item?.title ?? "",
        notes: item?.notes ?? "",
        dueDate: item?.dueDate ?? "",
        expectedCostRubles: item?.expectedAmountKopecks == null ? "" : kopecksToInputString(item.expectedAmountKopecks),
        intervalMonths: item?.intervalMonths ?? "",
        dueOdometerKm: item?.dueOdometerKm ?? "",
        intervalKm: item?.intervalKm ?? "",
        lastDoneDate: item?.lastDoneDate ?? "",
        lastDoneOdometerKm: item?.lastDoneOdometerKm ?? "",
        remindDaysBefore: item?.remindDaysBefore ?? "",
        remindKmBefore: item?.remindKmBefore ?? "",
      },
    });
  const [kind, title] = useWatch({ control, name: ["kind", "title"] });
  const showMileage = kind === "service" || showDocumentMileage;
  const busy = isSubmitting || update.isPending || remove.isPending;
  const { requestClose, requestLeave, discardDialog } = useDiscardChanges({
    dirty: isDirty || assignmentChanged || zones.length > 0, busy, onClose,
  });

  const save = handleSubmit(async ({ expectedAmountKopecks, ...fields }) => {
    if (busy || !canChange) {
      return;
    }
    setError(null);
    const body = {
      ...fields,
      ...(expectedAmountKopecks !== (item?.expectedAmountKopecks ?? null) && { expectedAmountKopecks }),
      ...(assignmentChanged && canAssign && { assignedUserId: assignee }),
    };
    try {
      if (item) {
        await update.mutateAsync({ id: item.id, body });
      } else {
        await create.mutateAsync(props.bmw && body.kind === "service" && zones.length ? { ...body, zones } : body);
      }
      onSaved(item ? t("MaintenanceItemSheet.taskUpdated") : t("MaintenanceItemSheet.taskAdded"));
    } catch (err) {
      setError(err);
    }
  }, (fieldErrors) => {
    if (recurrence.current && (fieldErrors.intervalMonths || fieldErrors.intervalKm || fieldErrors.lastDoneDate ||
      fieldErrors.lastDoneOdometerKm || fieldErrors.remindDaysBefore || fieldErrors.remindKmBefore)) {
      recurrence.current.open = true;
    }
    if (fieldErrors.dueOdometerKm || fieldErrors.intervalKm || fieldErrors.lastDoneOdometerKm || fieldErrors.remindKmBefore) {
      setShowDocumentMileage(true);
    }
  });

  async function saveAssignment() {
    if (!item || !canAssign || !assignmentChanged || busy) return;
    setError(null);
    try {
      await update.mutateAsync({ id: item.id, body: { assignedUserId: assignee } });
      onSaved(t("MaintenanceItemSheet.taskUpdated"));
    } catch (err) {
      setError(err);
    }
  }

  async function deleteItem() {
    if (!item || busy) {
      return;
    }
    setError(null);
    try {
      await remove.mutateAsync(item.id);
      onSaved(t("MaintenanceItemSheet.taskDeleted"));
    } catch (err) {
      setError(err);
    }
  }

  const assigneeField = (
    <MaintenanceField label={t("MaintenanceAssigneeField.assignee")}>
      {({ id }) => <MaintenanceAssigneeField id={id} value={assignee} assignees={props.assignees ?? []}
        disabled={busy || !canAssign} onChange={setAssignee} />}
    </MaintenanceField>
  );

  return (
    <MaintenanceFormSheet title={item ? t("MaintenanceItemSheet.task") : t("MaintenanceItemSheet.newTask")} busy={busy} saveDisabled={!canChange || !title.trim()} error={error} onClose={requestClose} onSubmit={save}>
      {discardDialog}
      {item ? (
        <div className="form-group maintenance-sheet-summary">
          <div className="maintenance-detail">
            <strong>{item.title}</strong>
            <MaintenanceStatusPill status={item.status} />
          </div>
          <span className="maintenance-meta">
            {formatMaintenanceRemaining(item)}
            {item.dueDate && <> · <time dateTime={item.dueDate}>{formatFullDateRu(item.dueDate)}</time></>}
          </span>
          <MaintenanceForecastDate date={item.estimatedDueDate} />
          {item.kind === "service" && props.onOrganize ? (
            <button type="button" className="sheet-primary-btn" disabled={busy || !canChange} onClick={() => requestLeave(() => props.onOrganize?.(item.id))}>
              {t("MaintenanceItemSheet.planMaintenance")}
            </button>
          ) : null}
          <div className="maintenance-actions">
            <button type="button" className="maintenance-action primary" disabled={busy || !canCompleteMaintenance(item)} onClick={() => requestLeave(() => onComplete(item))}>
              {t("MaintenanceItemSheet.markComplete")}
            </button>
            <button type="button" className="maintenance-action" disabled={busy || !canChange} onClick={() => requestLeave(() => onPostpone(item))}>
              {t("MaintenanceItemSheet.postpone")}
            </button>
          </div>
        </div>
      ) : null}

      {!canChange && <div className="form-group maintenance-fields">{assigneeField}</div>}
      {item && canAssign && !canChange && (
        <button type="button" className="sheet-primary-btn" disabled={busy || !assignmentChanged} onClick={() => void saveAssignment()}>
          {t("MaintenanceAssigneeField.saveAssignment")}
        </button>
      )}

      <fieldset className="form-group maintenance-fields" disabled={busy || !canChange}>
        <MaintenanceField label={t("MaintenanceItemSheet.taskType")} error={errors.kind?.message}>
          {(attributes) => (
            <select {...attributes} {...register("kind")}>
              <option value="service">{t("MaintenanceItemSheet.maintenance")}</option>
              <option value="document">{t("MaintenanceItemSheet.insuranceAndDocuments")}</option>
            </select>
          )}
        </MaintenanceField>
        <MaintenanceInput label={t("MaintenanceItemSheet.title")} registration={register("title")} error={errors.title?.message} maxLength={120} />
        {canChange && assigneeField}
        <MaintenanceField label={t("MaintenanceItemSheet.notes")} error={errors.notes?.message}>
          {(attributes) => <textarea {...attributes} {...register("notes")} maxLength={500} rows={2} />}
        </MaintenanceField>
      </fieldset>

      {props.bmw && !item && kind === "service" && <OptionalZones zones={zones} onChange={setZones} disabled={busy || !canChange} />}

      <fieldset className="form-group maintenance-fields" disabled={busy || !canChange}>
        <legend>{t("MaintenanceItemSheet.dueDateAndCost")}</legend>
        <MaintenanceInput type="date" label={t("MaintenanceItemSheet.dueDate")} registration={register("dueDate")} error={errors.dueDate?.message} />
        {kind === "document" && (
          <label className="maintenance-toggle">
            <input type="checkbox" checked={showDocumentMileage} onChange={(event) => setShowDocumentMileage(event.target.checked)} />
            {t("MaintenanceItemSheet.odometerSettings")}
          </label>
        )}
        {showMileage && <DistanceInput inputMode="numeric" label={t("MaintenanceItemSheet.dueAtKm")} control={control} name="dueOdometerKm" error={errors.dueOdometerKm?.message} />}
        <MaintenanceInput inputMode="decimal" label={ledgerLabel(t("MaintenanceItemSheet.expectedCost"))} registration={register("expectedCostRubles")} error={errors.expectedCostRubles?.message} />
        {item?.lastAmountKopecks != null ? (
          <p className="maintenance-note">{t("MaintenanceItemSheet.lastTime")} {formatKopecks(item.lastAmountKopecks)}</p>
        ) : null}
        <details className="maintenance-recurrence" ref={recurrence}>
          <summary>{t("MaintenanceItemSheet.repeatAndReminders")}<Icon name="next" size={18} /></summary>
          <MaintenanceInput inputMode="numeric" label={t("MaintenanceItemSheet.intervalMonths")} registration={register("intervalMonths")} error={errors.intervalMonths?.message} />
          <MaintenanceInput type="date" label={t("MaintenanceItemSheet.lastServiceDate")} registration={register("lastDoneDate")} error={errors.lastDoneDate?.message} />
          <MaintenanceInput
            inputMode="numeric"
            label={t("MaintenanceItemSheet.remindMeInAdvanceDays")}
            registration={register("remindDaysBefore")}
            error={errors.remindDaysBefore?.message}
            placeholder={kind === "document" ? "30" : "14"}
          />
          {showMileage ? (
            <>
              <DistanceInput inputMode="numeric" label={t("MaintenanceItemSheet.intervalKm")} control={control} name="intervalKm" error={errors.intervalKm?.message} />
              <DistanceInput inputMode="numeric" label={t("MaintenanceItemSheet.lastServiceOdometerKm")} control={control} name="lastDoneOdometerKm" error={errors.lastDoneOdometerKm?.message} />
              <DistanceInput
                inputMode="numeric"
                label={t("MaintenanceItemSheet.remindMeInAdvanceKm")}
                control={control} name="remindKmBefore"
                error={errors.remindKmBefore?.message}
                placeholder={kind === "document" ? "0" : "1000"}
              />
            </>
          ) : null}
          <p className="maintenance-note">{t("MaintenanceItemSheet.leaveTheDueFieldBlankToCalculateIt")}</p>
        </details>
      </fieldset>

      {item && canChange ? (
        confirmDelete ? (
          <div className="maintenance-confirm">
            <p>{t("MaintenanceItemSheet.delete")}{item.title}{t("MaintenanceItemSheet.yourServiceHistoryWillBeKept")}</p>
            <div className="maintenance-actions">
              <button type="button" className="maintenance-action" disabled={busy || !canChange} onClick={() => setConfirmDelete(false)}>{t("MaintenanceItemSheet.cancel")}</button>
              <button type="button" className="maintenance-action danger" disabled={busy || !canChange} onClick={() => void deleteItem()}>{t("MaintenanceItemSheet.delete2")}</button>
            </div>
          </div>
        ) : (
          <button type="button" className="destructive-cell" disabled={busy || !canChange} onClick={() => setConfirmDelete(true)}><Icon name="trash" size={16} /> {t("MaintenanceItemSheet.deleteTask")}</button>
        )
      ) : null}
    </MaintenanceFormSheet>
  );
}
