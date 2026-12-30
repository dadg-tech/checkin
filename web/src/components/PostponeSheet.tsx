import "../styles/records.css";
import "../styles/secondary.css";
import { useState } from "react";
import { zodResolver } from "@hookform/resolvers/zod";
import { useForm, useWatch } from "react-hook-form";
import type { z } from "zod";
import type { MaintenanceItem } from "@shared/types";
import { t } from "../lib/i18n.ts";
import { formatMaintenanceRemaining, postponeSchema } from "../lib/maintenance.ts";
import { formatOdometerKm } from "../lib/money.ts";
import { usePostponeMaintenanceItemMutation } from "../lib/queries.ts";
import { MaintenanceFormSheet, DistanceInput, MaintenanceInput } from "./MaintenanceFormSheet.tsx";

type PostponeForm = z.input<typeof postponeSchema>;
type PostponeValues = z.output<typeof postponeSchema>;

export function PostponeSheet({
  item,
  onClose,
  onSaved,
}: {
  item: MaintenanceItem;
  onClose: () => void;
  onSaved: (message: string) => void;
}) {
  const postpone = usePostponeMaintenanceItemMutation();
  const [error, setError] = useState<unknown>(null);
  const { control, register, setValue, clearErrors, handleSubmit, formState: { errors, isSubmitting, isDirty } } =
    useForm<PostponeForm, unknown, PostponeValues>({
      resolver: zodResolver(postponeSchema),
      defaultValues: { dueDate: "", dueOdometerKm: "", postponeDays: null, postponeKm: null },
    });
  const [days, km] = useWatch({ control, name: ["postponeDays", "postponeKm"] });
  const showMileagePresets = item.kind === "service" || item.dueOdometerKm !== null || item.intervalKm !== null;

  const save = handleSubmit(async (body) => {
    if (postpone.isPending) {
      return;
    }
    setError(null);
    try {
      const updated = await postpone.mutateAsync({ id: item.id, body });
      onSaved(t("PostponeSheet.updated", { remaining: formatMaintenanceRemaining(updated) }));
    } catch (err) {
      setError(err);
    }
  });

  return (
    <MaintenanceFormSheet title={t("MaintenanceSheets.postponeTask")} busy={isSubmitting} dirty={isDirty || !!days || !!km} error={error} onClose={onClose} onSubmit={save}>
      <div className="form-group maintenance-sheet-summary">
        <strong>{item.title}</strong>
        <span className="maintenance-meta">{formatMaintenanceRemaining(item)}</span>
        {item.kmRemaining !== null && item.kmRemaining <= 0 &&
          <p className="maintenance-meta">{t("PostponeSheet.mileageHint")}</p>}
      </div>
      <fieldset className="form-group maintenance-fields" disabled={isSubmitting}>
        <legend>{t("PostponeSheet.quick")}</legend>
        <div className="maintenance-actions maintenance-presets">
          {[7, 30].map((value) => (
            <button
              key={value}
              type="button"
              className="cat-pill"
              aria-pressed={days === value}
              onClick={() => {
                setValue("postponeDays", days === value ? null : value);
                setValue("dueDate", "", { shouldDirty: true });
                clearErrors("dueDate");
              }}
            >
              +{value} {t("maintenance-format.d")}
            </button>
          ))}
          {showMileagePresets ? [500, 1000].map((value) => (
            <button
              key={value}
              type="button"
              className="cat-pill"
              aria-pressed={km === value}
              onClick={() => {
                setValue("postponeKm", km === value ? null : value);
                setValue("dueOdometerKm", "", { shouldDirty: true });
                clearErrors("dueOdometerKm");
              }}
            >
              +{formatOdometerKm(value)}
            </button>
          )) : null}
        </div>
        <MaintenanceInput type="date" label={t("PostponeSheet.newDate")} registration={register("dueDate")} error={errors.dueDate?.message} onInput={() => setValue("postponeDays", null)} />
        <DistanceInput inputMode="numeric" label={t("PostponeSheet.newMileage")} control={control} name="dueOdometerKm" error={errors.dueOdometerKm?.message} onInput={() => setValue("postponeKm", null)} />
      </fieldset>
    </MaintenanceFormSheet>
  );
}
