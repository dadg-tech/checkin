import { useState } from "react";
import { useForm } from "react-hook-form";
import type { CreateServiceLogRequest, ServiceZone } from "@shared/types";
import { ApiError } from "../../lib/api.ts";
import { isValidIsoDate, todayIso } from "../../lib/date.ts";
import { parseOdometerKm, parseRublesToKopecks } from "../../lib/money.ts";
import { useCreateRepairMutation, useSetZonesMutation } from "../../lib/queries.ts";
import { zoneIds, zoneNames, type ZoneSheetState } from "../../lib/service-map.ts";
import { MaintenanceField, MaintenanceFormSheet, MaintenanceInput } from "../MaintenanceFormSheet.tsx";
import { WorkPaymentField } from "../WorkPaymentField.tsx";
import "./ZoneSheets.css";

interface SheetProps {
  onClose: () => void;
  onSaved: (message: string) => void;
}

export function ZoneSheets({ sheet, ...props }: SheetProps & { sheet: ZoneSheetState }) {
  return sheet.kind === "assign"
    ? <AssignZones key={sheet.assignment.target + sheet.assignment.id} sheet={sheet} {...props} />
    : <NewRepair key={sheet.idempotencyKey} sheet={sheet} {...props} />;
}

type PickerProps = {
  zones: ServiceZone[];
  onChange: (zones: ServiceZone[]) => void;
  disabled: boolean;
};

export function OptionalZones({ isBmw = true, ...props }: PickerProps & { isBmw?: boolean }) {
  return (
    <details className="form-group zone-optional">
      <summary tabIndex={0}>
        {isBmw ? "Узлы BMW" : "Узлы автомобиля"}
        {props.zones.length > 0 && <span> · {props.zones.map((id) => zoneNames[id]).join(", ")}</span>}
      </summary>
      <ZonePicker {...props} />
    </details>
  );
}

function ZonePicker({ zones, onChange, disabled, showCostHint }: PickerProps & { showCostHint?: boolean }) {
  return (
    <fieldset className="zone-picker" disabled={disabled}>
      <legend>Узлы автомобиля</legend>
      <div className="zone-picker-options">
        {zoneIds.map((id) => (
          <label key={id}>
            <input type="checkbox" checked={zones.includes(id)}
              onChange={(event) => onChange(event.target.checked ? [...zones, id] : zones.filter((zone) => zone !== id))} />
            {zoneNames[id]}
          </label>
        ))}
      </div>
      {showCostHint && zones.length > 1 && (
        <p className="maintenance-note">Если указана общая стоимость, в расходах она учитывается один раз.</p>
      )}
    </fieldset>
  );
}

function AssignZones({ sheet, onClose, onSaved }: SheetProps & { sheet: Extract<ZoneSheetState, { kind: "assign" }> }) {
  const { assignment, title } = sheet;
  const [zones, setZones] = useState(assignment.zones);
  const save = useSetZonesMutation();
  const unchanged = zones.length === assignment.zones.length && zones.every((zone) => assignment.zones.includes(zone));

  return (
    <MaintenanceFormSheet title="Узлы записи" busy={save.isPending} error={save.error} onClose={onClose}
      saveDisabled={unchanged && !save.isError}
      onSubmit={(event) => {
        event.preventDefault();
        if (save.isPending) return;
        save.mutate({ ...assignment, zones }, {
          onSuccess: () => onSaved(zones.length ? "Узлы сохранены" : "Запись перенесена в «Без узла»"),
        });
      }}>
      <div className="form-group">
        <p className="zone-record-title">{title}</p>
        <p className="maintenance-note">Можно выбрать несколько узлов или снять все отметки.</p>
      </div>
      <ZonePicker zones={zones} onChange={setZones} disabled={save.isPending}
        showCostHint={assignment.target === "log" || assignment.target === "expense"} />
    </MaintenanceFormSheet>
  );
}

function NewRepair({ sheet, onClose, onSaved }: SheetProps & { sheet: Extract<ZoneSheetState, { kind: "repair" }> }) {
  const [zones, setZones] = useState<ServiceZone[]>([sheet.zone]);
  const [expenseId, setExpenseId] = useState<number>();
  const create = useCreateRepairMutation();
  const { register, handleSubmit, setValue, clearErrors, formState: { errors, dirtyFields, isSubmitting } } = useForm({
    defaultValues: {
      title: "", cost: "", doneDate: todayIso(), comment: "",
      km: sheet.odometerKm > 0 ? String(sheet.odometerKm) : "",
    },
  });
  const busy = isSubmitting || create.isPending;
  const retry = create.isError && (!(create.error instanceof ApiError) || create.error.status >= 500)
    ? create.variables.body
    : null;

  function submit(body: CreateServiceLogRequest) {
    if (busy || !zones.length) return;
    create.mutate({ body, idempotencyKey: sheet.idempotencyKey }, { onSuccess: () => onSaved("Ремонт записан") });
  }

  const save = handleSubmit(({ title, cost, doneDate, km, comment }) => submit({
    kind: "repair", title: title.trim(), zones, doneDate, comment: comment.trim(),
    ...(expenseId ? { expenseId } : { amountKopecks: parseRublesToKopecks(cost) }),
    odometerKm: parseOdometerKm(km),
  }));

  return (
    <MaintenanceFormSheet title="Записать ремонт" busy={busy} error={create.error} onClose={onClose}
      saveLabel={retry ? "Повторить" : "Сохранить"} saveDisabled={!zones.length}
      onSubmit={retry ? (event) => { event.preventDefault(); submit(retry); } : save}>
      {retry && <p className="maintenance-note">Повторите отправку, чтобы проверить, сохранился ли ремонт.</p>}
      <fieldset className="form-group maintenance-fields" disabled={busy || !!retry}>
        <MaintenanceInput label="Название работы" placeholder="Например, замена колодок" maxLength={120}
          registration={register("title", { validate: (value) => !!value.trim() || "Введите название работы" })}
          error={errors.title?.message} />
        <WorkPaymentField expenseId={expenseId} currentKm={sheet.odometerKm} onSelect={(id, date, km) => {
          setExpenseId(id);
          setValue("cost", "");
          clearErrors("cost");
          if (!dirtyFields.doneDate) setValue("doneDate", date);
          if (!dirtyFields.km) setValue("km", km);
        }} />
        {!expenseId && <MaintenanceInput label="Стоимость, ₽" inputMode="decimal" placeholder="Необязательно"
          registration={register("cost", {
            validate: (value) => !value.trim() || parseRublesToKopecks(value) !== null || "Укажите сумму больше нуля с точностью до копеек",
          })} error={errors.cost?.message} />}
      </fieldset>
      <ZonePicker zones={zones} onChange={setZones} disabled={busy || !!retry} showCostHint />
      {!zones.length && <p className="maintenance-field-error" role="alert">Выберите хотя бы один узел.</p>}
      <fieldset className="form-group maintenance-fields" disabled={busy || !!retry}>
        <MaintenanceInput label="Дата ремонта" type="date" registration={register("doneDate", {
          validate: (date) => !isValidIsoDate(date) ? "Укажите дату ремонта" : date <= todayIso() || "Дата ремонта не может быть в будущем",
          onChange: (event) => {
            if (!dirtyFields.km && event.target.value !== todayIso()) setValue("km", "");
          },
        })} error={errors.doneDate?.message} />
        <MaintenanceInput label="Пробег, км" inputMode="numeric" placeholder="Необязательно"
          registration={register("km", {
            validate: (value) => !value.trim() || parseOdometerKm(value) !== null || "Введите целое число от 1 до 9 999 999",
          })} error={errors.km?.message} />
        <MaintenanceField label="Заметка">
          {(attrs) => <textarea {...attrs} {...register("comment")} maxLength={500} rows={2} />}
        </MaintenanceField>
      </fieldset>
    </MaintenanceFormSheet>
  );
}
