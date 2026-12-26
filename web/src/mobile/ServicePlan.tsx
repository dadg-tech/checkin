import { useRef, useState, type SubmitEvent } from "react";
import type { CreateMaintenanceItemRequest, MaintenanceItem } from "@shared/types";
import { getErrorMessage } from "../lib/api.ts";
import { useGarageAccess } from "../lib/garage-access.tsx";
import { t } from "../lib/i18n.ts";
import { useCreateMaintenanceItemMutation, useUpdateMaintenanceItemMutation } from "../lib/queries.ts";
import { useMobile } from "./context.ts";
import { ServiceForm } from "./ServiceForm.tsx";

type Period = "once" | "km" | "months";

export function ServicePlanSheet({ task, onClose, onSaved }: {
  task?: MaintenanceItem;
  onClose: () => void;
  onSaved: (message: string) => void;
}) {
  const { car, isOnline } = useMobile();
  const access = useGarageAccess();
  const locked = !isOnline || access.readOnly || (task !== undefined && !access.canChangeRecord(task.createdBy));
  const create = useCreateMaintenanceItemMutation();
  const update = useUpdateMaintenanceItemMutation();
  const [title, setTitle] = useState(task?.title ?? "");
  const [period, setPeriod] = useState<Period>("once");
  const [km, setKm] = useState("");
  const [months, setMonths] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string>();
  const savingRef = useRef(false);
  const needsMileage = period === "km" && !car.odometerKm;

  async function submit(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault();
    if (savingRef.current || locked || needsMileage || !title.trim()) return;
    const body: CreateMaintenanceItemRequest = { kind: "service", title: title.trim() };
    if (period === "km") body.intervalKm = Number(km);
    if (period === "months") body.intervalMonths = Number(months);
    if (period === "once" && !task) body.unscheduled = true;
    savingRef.current = true;
    setSaving(true);
    setError(undefined);
    try {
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
    onClose={onClose} onSubmit={event => void submit(event)}
    submitLabel={task ? t("ServicePlan.saveTask") : t("ServicePlan.addToPlan")}
    busy={saving} disabled={locked || needsMileage} dirty={title !== (task?.title ?? "") || period !== "once"}>
    <label className="mobile-service-field">{t("ServicePlan.name")}
      <input className="input" name="taskName" maxLength={80} value={title} required pattern={".*\\S.*"}
        placeholder={t("ServicePlan.forExampleReplaceTheWipers")}
        readOnly={saving} onChange={event => setTitle(event.target.value)} />
    </label>
    {!task && <>
      <label className="mobile-service-field">{t("ServicePlan.repeat")}
        <select className="input" name="period" value={period} disabled={saving} onChange={event => setPeriod(event.target.value as Period)}>
          <option value="once">{t("ServicePlan.once")}</option>
          <option value="km">{t("ServicePlan.byMileage")}</option>
          <option value="months">{t("ServicePlan.byCalendar")}</option>
        </select>
      </label>
      {period === "km" && <label className="mobile-service-field">{t("ServicePlan.intervalKm")}
        <input className="input" name="km" type="number" inputMode="numeric" min={100} max={500_000} step={1}
          value={km} required readOnly={saving} onChange={event => setKm(event.target.value)} />
      </label>}
      {period === "months" && <label className="mobile-service-field">{t("ServicePlan.intervalMonths")}
        <input className="input" name="months" type="number" inputMode="numeric" min={1} max={120} step={1}
          value={months} required readOnly={saving} onChange={event => setMonths(event.target.value)} />
      </label>}
    </>}
    {needsMileage && <p className="mobile-service-hint" role="status">{t("ServicePlan.recordTheCarSOdometerInTheGarage")}</p>}
    {!isOnline && <p className="mobile-service-hint" role="status">{t("ServicePlan.connectToTheInternetToSaveTheTask")}</p>}
    {error && <p className="mobile-service-hint" role="alert">{error}</p>}
  </ServiceForm>;
}
