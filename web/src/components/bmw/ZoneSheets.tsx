import "../../styles/records.css";
import "../../styles/secondary.css";
import { ledgerLabel } from "../../lib/money.ts";
import { t } from "../../lib/i18n.ts";
import { useState } from "react";
import { useForm } from "react-hook-form";
import type { CreateServiceLogRequest, ServiceZone } from "@shared/types";
import { ApiError, isRetryableWriteError } from "../../lib/api.ts";
import { isValidIsoDate, todayIso } from "../../lib/date.ts";
import { generateIdempotencyKey } from "../../lib/draft.ts";
import { parseOdometerKm, parseRublesToKopecks } from "../../lib/money.ts";
import { useCreateRepairMutation, useSetZonesMutation } from "../../lib/queries.ts";
import { regional } from "../../lib/regional.ts";
import { zoneIds, zoneNames, type ZoneSheetState } from "../../lib/service-map.ts";
import { DistanceInput, MaintenanceField, MaintenanceFormSheet, MaintenanceInput } from "../MaintenanceFormSheet.tsx";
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
        {isBmw ? t("ZoneSheets.bmwSystems") : t("ZoneSheets.vehicleSystems")}
        {props.zones.length > 0 && <span> · {props.zones.map((id) => zoneNames[id]).join(", ")}</span>}
      </summary>
      <ZonePicker {...props} />
    </details>
  );
}

function ZonePicker({ zones, onChange, disabled, showCostHint }: PickerProps & { showCostHint?: boolean }) {
  return (
    <fieldset className="zone-picker" disabled={disabled}>
      <legend>{t("ZoneSheets.vehicleSystems")}</legend>
      <div className="zone-picker-options grid grid-cols-2 gap-1.5">
        {zoneIds.map((id) => (
          <label key={id}>
            <input type="checkbox" checked={zones.includes(id)}
              onChange={(event) => onChange(event.target.checked ? [...zones, id] : zones.filter((zone) => zone !== id))} />
            {zoneNames[id]}
          </label>
        ))}
      </div>
      {showCostHint && zones.length > 1 && (
        <p className="maintenance-note">{t("ZoneSheets.ifYouEnterATotalCostItIs")}</p>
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
    <MaintenanceFormSheet title={t("ZoneSheets.systemsForThisRecord")} busy={save.isPending} error={save.error} onClose={onClose}
      dirty={!unchanged} saveDisabled={unchanged && !save.isError}
      onSubmit={(event) => {
        event.preventDefault();
        if (save.isPending) return;
        save.mutate({ ...assignment, zones }, {
          onSuccess: () => onSaved(zones.length ? t("ZoneSheets.systemsSaved") : t("ZoneSheets.recordMovedToUnassigned")),
        });
      }}>
      <div className="form-group">
        <p className="zone-record-title">{title}</p>
        <p className="maintenance-note">{t("ZoneSheets.youCanSelectSeveralSystemsOrClearAll")}</p>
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
  const { control, register, handleSubmit, setValue, clearErrors, formState: { errors, dirtyFields, isSubmitting, isDirty } } = useForm({
    defaultValues: {
      title: "", cost: "", doneDate: todayIso(), comment: "",
      km: sheet.odometerKm > 0 ? String(sheet.odometerKm) : "",
    },
  });
  const busy = isSubmitting || create.isPending;
  const retry = create.isError && (!(create.error instanceof ApiError) || isRetryableWriteError(create.error))
    ? create.variables
    : null;

  function submit(body: CreateServiceLogRequest) {
    if (busy || !zones.length) return;
    const idempotencyKey = retry?.idempotencyKey ?? (create.isError ? generateIdempotencyKey() : sheet.idempotencyKey);
    create.mutate({ body, idempotencyKey },
      { onSuccess: () => onSaved(t("ZoneSheets.repairLogged")) });
  }

  const save = handleSubmit(({ title, cost, doneDate, km, comment }) => submit({
    kind: "repair", title: title.trim(), zones, doneDate, comment: comment.trim(),
    ...(expenseId ? { expenseId } : { amountKopecks: parseRublesToKopecks(cost) }),
    odometerKm: parseOdometerKm(km),
  }));

  return (
    <MaintenanceFormSheet title={t("ZoneSheets.logARepair")} busy={busy} error={create.error} onClose={onClose}
      dirty={isDirty || !!expenseId || zones.length !== 1 || zones[0] !== sheet.zone || !!retry}
      saveLabel={retry ? t("ZoneSheets.retry") : t("ZoneSheets.save")} saveDisabled={!zones.length}
      onSubmit={retry ? (event) => { event.preventDefault(); submit(retry.body); } : save}>
      {retry && <p className="maintenance-note">{t("ZoneSheets.retrySubmittingToCheckWhetherTheRepairWas")}</p>}
      <fieldset className="form-group maintenance-fields" disabled={busy || !!retry}>
        <MaintenanceInput label={t("ZoneSheets.workTitle")} placeholder={t("ZoneSheets.forExampleReplaceBrakePads")} maxLength={120}
          registration={register("title", { validate: (value) => !!value.trim() || t("ZoneSheets.enterTheWorkTitle") })}
          error={errors.title?.message} />
        <WorkPaymentField expenseId={expenseId} currentKm={sheet.odometerKm} onSelect={(id, date, km) => {
          setExpenseId(id);
          setValue("cost", "");
          clearErrors("cost");
          if (!dirtyFields.doneDate) setValue("doneDate", date);
          if (!dirtyFields.km) setValue("km", km);
        }} />
        {!expenseId && <MaintenanceInput label={ledgerLabel(t("ZoneSheets.cost"))} inputMode="decimal" placeholder={t("ZoneSheets.optional")}
          registration={register("cost", {
            validate: (value) => !value.trim() || parseRublesToKopecks(value) !== null || t("ZoneSheets.enterAnAmountGreaterThanZeroWithUp"),
          })} error={errors.cost?.message} />}
        {!expenseId && <p className="maintenance-note">{t("CompleteWorkSheet.aPositiveAmountWillBeAddedToExpenses")}</p>}
      </fieldset>
      <ZonePicker zones={zones} onChange={setZones} disabled={busy || !!retry} showCostHint />
      {!zones.length && <p className="maintenance-field-error" role="alert">{t("ZoneSheets.selectAtLeastOneSystem")}</p>}
      <fieldset className="form-group maintenance-fields" disabled={busy || !!retry}>
        <MaintenanceInput label={t("ZoneSheets.repairDate")} type="date" registration={register("doneDate", {
          validate: (date) => !isValidIsoDate(date) ? t("ZoneSheets.enterTheRepairDate") : date <= todayIso() || t("ZoneSheets.theRepairDateCannotBeInTheFuture"),
          onChange: (event) => {
            if (!dirtyFields.km && event.target.value !== todayIso()) setValue("km", "");
          },
        })} error={errors.doneDate?.message} />
        <DistanceInput label={t("ZoneSheets.odometerKm")} control={control} name="km" placeholder={t("ZoneSheets.optional")}
          rules={{
            validate: (value) => !value.trim() || parseOdometerKm(value) !== null ||
              (regional.distance === "mi" ? t("draft.checkTheOdometerReadingInMiles") : t("ZoneSheets.enterAWholeNumberFrom1To9")),
          }} error={errors.km?.message} />
        <MaintenanceField label={t("ZoneSheets.note")}>
          {(attrs) => <textarea {...attrs} {...register("comment")} maxLength={500} rows={2} />}
        </MaintenanceField>
      </fieldset>
    </MaintenanceFormSheet>
  );
}
