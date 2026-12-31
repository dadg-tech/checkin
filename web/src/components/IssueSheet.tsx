import "../styles/records.css";
import "../styles/secondary.css";
import { Icon } from "../ui/Icon.tsx";
import { t } from "../lib/i18n.ts";
import { useState } from "react";
import { zodResolver } from "@hookform/resolvers/zod";
import { useForm } from "react-hook-form";
import type { z } from "zod";
import type { CarIssue, MaintenanceItem, ServiceZone } from "@shared/types";
import { todayIso } from "../lib/date.ts";
import { useGarageAccess } from "../lib/garage-access.tsx";
import { issueSchema } from "../lib/maintenance.ts";
import { parseOdometerKm } from "../lib/money.ts";
import { useCarQuery, useCreateIssueMutation, useDeleteIssueMutation, useUpdateIssueMutation } from "../lib/queries.ts";
import { MaintenanceField, MaintenanceFormSheet, DistanceInput, MaintenanceInput } from "./MaintenanceFormSheet.tsx";
import { RecurrenceNotice, useRecurrenceHistory } from "./RecurrenceNotice.tsx";
import { SEVERITY_LABELS } from "./MaintenanceRows.tsx";
import { OptionalZones } from "./bmw/ZoneSheets.tsx";
import { useDiscardChanges } from "../ui/useDiscardChanges.tsx";

type IssueForm = z.input<typeof issueSchema>;
type IssueValues = z.output<typeof issueSchema>;

interface IssueSheetProps {
  bmw?: boolean;
  issue: CarIssue | null;
  items: MaintenanceItem[];
  onClose: () => void;
  onSaved: (message: string) => void;
  onOrganize?: (id: number) => void;
  onResolve: (issue: CarIssue) => void;
}

export function IssueSheet({ bmw, issue, items, onClose, onSaved, onResolve, onOrganize }: IssueSheetProps) {
  const create = useCreateIssueMutation();
  const update = useUpdateIssueMutation();
  const remove = useDeleteIssueMutation();
  const { canChangeRecord, canWriteNonFuel } = useGarageAccess();
  const canChange = canWriteNonFuel && (!issue || canChangeRecord(issue.createdBy));
  const [error, setError] = useState<unknown>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [zones, setZones] = useState<ServiceZone[]>([]);
  const { control, register, handleSubmit, watch, formState: { errors, isSubmitting, isDirty } } =
    useForm<IssueForm, unknown, IssueValues>({
      resolver: zodResolver(issueSchema),
      defaultValues: {
        title: issue?.title ?? "",
        severity: issue?.severity ?? "medium",
        description: issue?.description ?? "",
        reportedDate: issue?.reportedDate ?? todayIso(),
        reportedOdometerKm: issue?.reportedOdometerKm ?? "",
        maintenanceItemId: issue?.maintenanceItemId ?? "",
      },
    });
  const history = useRecurrenceHistory();
  const { data: car } = useCarQuery();
  const [title, date, odometerInput] = watch(["title", "reportedDate", "reportedOdometerKm"]);
  const matches = issue?.status === "resolved" ? [] : history.find({
    subject: title,
    zones: issue ? history.zonesFor("issue", issue.id) : bmw ? zones : [],
    date,
    odometerKm: parseOdometerKm(String(odometerInput ?? "")),
    today: todayIso(),
    currentOdometerKm: car?.odometerKm,
  });
  const busy = isSubmitting || remove.isPending;
  const { requestClose, requestLeave, discardDialog } = useDiscardChanges({
    dirty: isDirty || zones.length > 0, busy, onClose,
  });
  const linkedItemId = issue?.maintenanceItemId;
  const hasUnloadedLink = linkedItemId != null && !items.some((item) => item.id === linkedItemId);

  const save = handleSubmit(async (body) => {
    if (busy || !canChange) {
      return;
    }
    setError(null);
    try {
      if (issue) {
        await update.mutateAsync({ id: issue.id, body });
      } else {
        await create.mutateAsync(bmw && zones.length ? { ...body, zones } : body);
      }
      onSaved(issue ? t("IssueSheet.issueUpdated") : t("IssueSheet.issueAdded"));
    } catch (err) {
      setError(err);
    }
  });

  async function deleteIssue() {
    if (!issue || busy || !canChange) {
      return;
    }
    setError(null);
    try {
      await remove.mutateAsync(issue.id);
      onSaved(t("IssueSheet.issueDeleted"));
    } catch (err) {
      setError(err);
    }
  }

  return (
    <MaintenanceFormSheet title={issue ? t("IssueSheet.issue") : t("IssueSheet.newIssue")} busy={busy} saveDisabled={!canChange} error={error} onClose={requestClose} onSubmit={save}>
      {discardDialog}
      {canChange && issue?.status === "open" && onOrganize ? (
        <button type="button" className="maintenance-action primary" disabled={busy} onClick={() => requestLeave(() => onOrganize(issue.id))}>{t("IssueSheet.findAWorkshop")}</button>
      ) : null}
      {canChange && issue?.status === "open" ? (
        <button type="button" className="sheet-primary-btn" disabled={busy} onClick={() => requestLeave(() => onResolve(issue))}>{t("IssueSheet.recordRepairAndClose")}</button>
      ) : null}
      <fieldset className="form-group maintenance-fields" disabled={busy || !canChange}>
        <MaintenanceInput label={t("IssueSheet.title")} registration={register("title")} error={errors.title?.message} maxLength={120} />
        <MaintenanceField label={t("IssueSheet.priority")} error={errors.severity?.message}>
          {(attributes) => (
            <select {...attributes} {...register("severity")}>
              {Object.entries(SEVERITY_LABELS).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
            </select>
          )}
        </MaintenanceField>
        <MaintenanceInput type="date" label={t("IssueSheet.dateNoticed")} registration={register("reportedDate")} error={errors.reportedDate?.message} />
        <DistanceInput inputMode="numeric" label={t("IssueSheet.odometerKm")} control={control} name="reportedOdometerKm" error={errors.reportedOdometerKm?.message} />
        <MaintenanceField label={t("IssueSheet.linkedTask")} error={errors.maintenanceItemId?.message}>
          {(attributes) => (
            <select {...attributes} {...register("maintenanceItemId")}>
              <option value="">{t("IssueSheet.noLink")}</option>
              {hasUnloadedLink ? <option value={linkedItemId}>{t("IssueSheet.currentTask")}</option> : null}
              {items.map((item) => <option key={item.id} value={item.id} disabled={!canChangeRecord(item.createdBy)}>{item.title}</option>)}
            </select>
          )}
        </MaintenanceField>
        <MaintenanceField label={t("IssueSheet.description")} error={errors.description?.message}>
          {(attributes) => <textarea {...attributes} {...register("description")} rows={3} maxLength={1000} />}
        </MaintenanceField>
      </fieldset>
      {bmw && !issue && <OptionalZones zones={zones} onChange={setZones} disabled={busy} />}
      {issue?.status !== "resolved" && <RecurrenceNotice matches={matches} live />}
      {issue && canChange ? (
        confirmDelete ? (
          <div className="maintenance-confirm">
            <p>{t("IssueSheet.deleteIssue")}{issue.title}»?</p>
            <div className="maintenance-actions">
              <button type="button" className="maintenance-action" disabled={busy} onClick={() => setConfirmDelete(false)}>{t("IssueSheet.cancel")}</button>
              <button type="button" className="maintenance-action danger" disabled={busy} onClick={() => void deleteIssue()}>{t("IssueSheet.delete")}</button>
            </div>
          </div>
        ) : (
          <button type="button" className="destructive-cell" disabled={busy} onClick={() => setConfirmDelete(true)}><Icon name="trash" size={16} /> {t("IssueSheet.deleteIssue2")}</button>
        )
      ) : null}
    </MaintenanceFormSheet>
  );
}
