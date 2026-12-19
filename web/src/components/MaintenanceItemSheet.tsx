import { useState } from "react";
import { zodResolver } from "@hookform/resolvers/zod";
import { useForm, useWatch } from "react-hook-form";
import type { z } from "zod";
import type { MaintenanceItem, MaintenanceKind, ServiceZone } from "@shared/types";
import { useGarageAccess } from "../lib/garage-access.tsx";
import { maintenanceItemSchema, formatMaintenanceRemaining } from "../lib/maintenance.ts";
import { formatKopecks, kopecksToInputString } from "../lib/money.ts";
import {
  useCreateMaintenanceItemMutation,
  useDeleteMaintenanceItemMutation,
  useUpdateMaintenanceItemMutation,
} from "../lib/queries.ts";
import { MaintenanceField, MaintenanceFormSheet, MaintenanceInput } from "./MaintenanceFormSheet.tsx";
import { MaintenanceForecastDate, MaintenanceStatusPill } from "./MaintenanceRows.tsx";
import { OptionalZones } from "./bmw/ZoneSheets.tsx";

type ItemForm = z.input<typeof maintenanceItemSchema>;
type ItemValues = z.output<typeof maintenanceItemSchema>;

interface BaseProps {
  bmw?: boolean;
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
  const { canChangeRecord } = useGarageAccess();
  const canChange = !item || canChangeRecord(item.createdBy);
  const create = useCreateMaintenanceItemMutation();
  const update = useUpdateMaintenanceItemMutation();
  const remove = useDeleteMaintenanceItemMutation();
  const [error, setError] = useState<unknown>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [zones, setZones] = useState<ServiceZone[]>([]);
  const [showDocumentMileage, setShowDocumentMileage] = useState(Boolean(
    item && (item.intervalKm !== null || item.dueOdometerKm !== null
      || item.lastDoneOdometerKm !== null || item.remindKmBefore > 0),
  ));
  const { control, register, handleSubmit, formState: { errors, isSubmitting } } =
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
  const kind = useWatch({ control, name: "kind" });
  const showMileage = kind === "service" || showDocumentMileage;
  const busy = isSubmitting || remove.isPending;

  const save = handleSubmit(async ({ expectedAmountKopecks, ...fields }) => {
    if (busy) {
      return;
    }
    setError(null);
    const body = expectedAmountKopecks === (item?.expectedAmountKopecks ?? null)
      ? fields
      : { ...fields, expectedAmountKopecks };
    try {
      if (item) {
        await update.mutateAsync({ id: item.id, body });
      } else {
        await create.mutateAsync(props.bmw && body.kind === "service" && zones.length ? { ...body, zones } : body);
      }
      onSaved(item ? "Дело обновлено" : "Дело добавлено");
    } catch (err) {
      setError(err);
    }
  }, (fieldErrors) => {
    if (fieldErrors.dueOdometerKm || fieldErrors.intervalKm || fieldErrors.lastDoneOdometerKm || fieldErrors.remindKmBefore) {
      setShowDocumentMileage(true);
    }
  });

  async function deleteItem() {
    if (!item || busy) {
      return;
    }
    setError(null);
    try {
      await remove.mutateAsync(item.id);
      onSaved("Дело удалено");
    } catch (err) {
      setError(err);
    }
  }

  return (
    <MaintenanceFormSheet title={item ? "Дело" : "Новое дело"} busy={busy} saveDisabled={!canChange} error={error} onClose={onClose} onSubmit={save}>
      {item ? (
        <div className="form-group maintenance-sheet-summary">
          <div className="maintenance-detail">
            <strong>{item.title}</strong>
            <MaintenanceStatusPill status={item.status} />
          </div>
          <span className="maintenance-meta">{formatMaintenanceRemaining(item)}</span>
          <MaintenanceForecastDate date={item.estimatedDueDate} />
          {item.kind === "service" && props.onOrganize ? (
            <button type="button" className="sheet-primary-btn" disabled={busy || !canChange} onClick={() => props.onOrganize?.(item.id)}>
              Организовать ТО
            </button>
          ) : null}
          <div className="maintenance-actions">
            <button type="button" className="maintenance-action primary" disabled={busy || !canChange} onClick={() => onComplete(item)}>
              Отметить выполненным
            </button>
            <button type="button" className="maintenance-action" disabled={busy || !canChange} onClick={() => onPostpone(item)}>
              Отложить
            </button>
          </div>
        </div>
      ) : null}

      <fieldset className="form-group maintenance-fields" disabled={busy || !canChange}>
        <MaintenanceField label="Тип дела" error={errors.kind?.message}>
          {(attributes) => (
            <select {...attributes} {...register("kind")}>
              <option value="service">Обслуживание</option>
              <option value="document">ОСАГО и документы</option>
            </select>
          )}
        </MaintenanceField>
        <MaintenanceInput label="Название" registration={register("title")} error={errors.title?.message} maxLength={120} />
        <MaintenanceField label="Заметки" error={errors.notes?.message}>
          {(attributes) => <textarea {...attributes} {...register("notes")} maxLength={500} rows={2} />}
        </MaintenanceField>
      </fieldset>

      {props.bmw && !item && kind === "service" && <OptionalZones zones={zones} onChange={setZones} disabled={busy || !canChange} />}

      <fieldset className="form-group maintenance-fields" disabled={busy || !canChange}>
        <legend>Срок и интервал</legend>
        <MaintenanceInput type="date" label="Срок по дате" registration={register("dueDate")} error={errors.dueDate?.message} />
        <MaintenanceInput inputMode="decimal" label="Ожидаемая сумма, ₽" registration={register("expectedCostRubles")} error={errors.expectedCostRubles?.message} />
        {item?.lastAmountKopecks != null ? (
          <p className="maintenance-note">В прошлый раз {formatKopecks(item.lastAmountKopecks)}</p>
        ) : null}
        <MaintenanceInput inputMode="numeric" label="Интервал, мес." registration={register("intervalMonths")} error={errors.intervalMonths?.message} />
        <MaintenanceInput type="date" label="Дата последней работы" registration={register("lastDoneDate")} error={errors.lastDoneDate?.message} />
        <MaintenanceInput
          inputMode="numeric"
          label="Напомнить за, дн."
          registration={register("remindDaysBefore")}
          error={errors.remindDaysBefore?.message}
          placeholder={kind === "document" ? "30" : "14"}
        />
        {kind === "document" ? (
          <label className="maintenance-toggle">
            <input type="checkbox" checked={showDocumentMileage} onChange={(event) => setShowDocumentMileage(event.target.checked)} />
            Поля пробега
          </label>
        ) : null}
        {showMileage ? (
          <>
            <MaintenanceInput inputMode="numeric" label="Срок по пробегу, км" registration={register("dueOdometerKm")} error={errors.dueOdometerKm?.message} />
            <MaintenanceInput inputMode="numeric" label="Интервал, км" registration={register("intervalKm")} error={errors.intervalKm?.message} />
            <MaintenanceInput inputMode="numeric" label="Пробег последней работы, км" registration={register("lastDoneOdometerKm")} error={errors.lastDoneOdometerKm?.message} />
            <MaintenanceInput
              inputMode="numeric"
              label="Напомнить за, км"
              registration={register("remindKmBefore")}
              error={errors.remindKmBefore?.message}
              placeholder={kind === "document" ? "0" : "1000"}
            />
          </>
        ) : null}
        <p className="maintenance-note">При пустом сроке приложение рассчитает его по заданному интервалу.</p>
      </fieldset>

      {item && canChange ? (
        confirmDelete ? (
          <div className="maintenance-confirm">
            <p>Удалить «{item.title}»? История работ сохранится.</p>
            <div className="maintenance-actions">
              <button type="button" className="maintenance-action" disabled={busy || !canChange} onClick={() => setConfirmDelete(false)}>Отмена</button>
              <button type="button" className="maintenance-action danger" disabled={busy || !canChange} onClick={() => void deleteItem()}>Удалить</button>
            </div>
          </div>
        ) : (
          <button type="button" className="destructive-cell" disabled={busy || !canChange} onClick={() => setConfirmDelete(true)}>Удалить дело</button>
        )
      ) : null}
    </MaintenanceFormSheet>
  );
}
