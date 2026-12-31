import { t } from '../../lib/i18n.ts';
import { useState, type ChangeEvent } from "react";
import type { WarrantyTarget } from "@shared/types";
import { getErrorMessage } from "../../lib/api.ts";
import { todayIso } from "../../lib/date.ts";
import { generateIdempotencyKey } from "../../lib/draft.ts";
import { useGarageAccess } from "../../lib/garage-access.tsx";
import { distanceLabel, formatOdometerKm, parseOdometerKm } from "../../lib/money.ts";
import { buildPickupSummary, pickupSafetyChecks } from "../../lib/pickup-checklist.ts";
import { useCreateIssueMutation, useSaveWarrantyMutation, useUploadAttachmentMutation, useWarrantiesQuery } from "../../lib/queries.ts";
import { regional } from "../../lib/regional.ts";
import { ReadingInput } from "../ReadingInput.tsx";
import "./PickupChecklistSheet.css";

type WarrantyFields = {
  months: string;
  distance: string;
  onMonths: (value: string) => void;
  onDistance: (value: string) => void;
  distanceAllowed: boolean;
};

export function usePickupChecklist() {
  const [open, setOpen] = useState(false);
  const [checked, setChecked] = useState<Record<string, boolean>>({});
  const [photoCount, setPhotoCount] = useState(0);
  const [photoError, setPhotoError] = useState("");
  const [savedNote, setSavedNote] = useState("");
  const [issueError, setIssueError] = useState("");
  const [issuePending, setIssuePending] = useState(false);
  const [photoPending, setPhotoPending] = useState(false);
  return {
    open, setOpen, checked, setChecked, photoCount, setPhotoCount, photoError, setPhotoError,
    savedNote, setSavedNote, issueError, setIssueError, issuePending, setIssuePending, photoPending, setPhotoPending,
  };
}

interface Props {
  target: WarrantyTarget;
  label: string;
  workItems: readonly { id: string; title: string }[];
  title: string;
  date: string;
  odometerKm: number | null;
  canChange: boolean;
  warranty?: WarrantyFields;
  archived?: boolean;
  checklist?: ReturnType<typeof usePickupChecklist>;
}

function PickupWarrantyFields({ months, distance, onMonths, onDistance, distanceAllowed }: WarrantyFields) {
  return <div className="pickup-warranty-fields">
    <label>{t("PickupChecklistSheet.warranty")}
      <select value={months} onChange={event => onMonths(event.target.value)}>
        <option value="">{t("PickupChecklistSheet.noWarranty")}</option>
        {[1, 3, 6, 12, 24, ...(months === "36" ? [36] : [])].map(value => <option key={value} value={value}>{value} {t("PickupChecklistSheet.mo")}</option>)}
      </select>
    </label>
    {months && distanceAllowed && <label>{distanceLabel(t("PickupChecklistSheet.warrantyLimitKm"))}
      <ReadingInput unit={regional.distance} value={distance} onReading={onDistance} placeholder={t("PickupChecklistSheet.optional")} />
    </label>}
  </div>;
}

function SavedPickupWarranty({ target, title, date, odometerKm, open }: Pick<Props, "target" | "title" | "date" | "odometerKm"> & { open: boolean }) {
  const query = useWarrantiesQuery(open);
  const save = useSaveWarrantyMutation();
  const [id] = useState(generateIdempotencyKey);
  const [months, setMonths] = useState("");
  const [distance, setDistance] = useState("");
  const existing = query.data?.items.find(item => "expenseId" in target
    ? "expenseId" in item && item.expenseId === target.expenseId
    : "serviceLogId" in item && item.serviceLogId === target.serviceLogId);
  const distanceKm = parseOdometerKm(distance);
  const validDistance = !distance.trim() || (distanceKm !== null && distanceKm <= 1_000_000 && odometerKm !== null);
  if (existing || save.isSuccess) return <p role="status">{t("PickupChecklistSheet.warrantySaved")}{existing ? t("PickupChecklistSheet.monthsMo", { months: existing.months }) : ""}</p>;
  const unavailable = query.isPaused || query.isError;
  const warning = unavailable && <p role={query.isPaused ? "status" : "alert"}>
    {query.isPaused ? t("PickupChecklistSheet.warrantyOffline") : getErrorMessage(query.error)}{" "}
    <button type="button" disabled={query.isFetching} onClick={() => void query.refetch()}>{t("PickupChecklistSheet.retry")}</button>
  </p>;
  if (!query.data) return warning || <p role="status">{t("PickupChecklistSheet.checkingWarranty")}</p>;

  return <fieldset disabled={save.isPending} className="pickup-checklist-group">
    <PickupWarrantyFields months={months} distance={distance} onMonths={setMonths} onDistance={setDistance}
      distanceAllowed={odometerKm !== null} />
    {warning}
    <button type="button" disabled={!months || !validDistance || date > todayIso() || unavailable}
      onClick={() => save.mutate({ id, body: {
        ...target, title: title.trim().slice(0, 120), startDate: date, months: Number(months),
        startKm: distanceKm ? odometerKm : null, distanceKm,
      } })}>{save.isPending ? t("PickupChecklistSheet.saving") : t("PickupChecklistSheet.saveWarranty")}</button>
    {months && !validDistance && <small role="alert">{t("PickupChecklistSheet.enterALimitUpTo1000000", { limit: formatOdometerKm(1_000_000) })}</small>}
    {save.isError && <p role="alert">{getErrorMessage(save.error)}</p>}
  </fieldset>;
}

export function PickupChecklistSheet(props: Props) {
  const localChecklist = usePickupChecklist();
  const { target, label, workItems, title, date, odometerKm, canChange, warranty, archived } = props;
  const { readOnly, manageCar } = useGarageAccess();
  const {
    open, setOpen, checked, setChecked, photoCount, setPhotoCount, photoError, setPhotoError,
    savedNote, setSavedNote, issueError, setIssueError, issuePending, setIssuePending, photoPending, setPhotoPending,
  } = props.checklist ?? localChecklist;
  const canUploadPhoto = !archived && !readOnly && manageCar && canChange;
  const upload = useUploadAttachmentMutation();
  const issue = useCreateIssueMutation();
  const allWorks = workItems.every(item => checked[item.id]);
  const summary = buildPickupSummary([
    ...workItems.map(item => ({ label: item.title, checked: !!checked[item.id] })),
    ...pickupSafetyChecks.map(item => ({ label: item.label, checked: !!checked[item.id] })),
  ]);

  function toggle(id: string) {
    setChecked(previous => ({ ...previous, [id]: !previous[id] }));
  }

  async function uploadPhoto(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file || !canUploadPhoto || photoPending) return;
    if (file.size > 10 * 1024 * 1024) { setPhotoError(t("PickupChecklistSheet.theMaximumPhotoSizeIs10MB")); return; }
    if (file.type && !["image/jpeg", "image/png", "image/webp"].includes(file.type)) {
      setPhotoError(t("PickupChecklistSheet.chooseAJPEGPNGOrWebPPhoto"));
      return;
    }
    setPhotoError("");
    setPhotoPending(true);
    try {
      await upload.mutateAsync({ file, target, idempotencyKey: generateIdempotencyKey() });
      setPhotoCount(count => count + 1);
    } catch (error) {
      setPhotoError(getErrorMessage(error));
    } finally {
      setPhotoPending(false);
    }
  }

  async function saveIssue() {
    setIssueError("");
    setIssuePending(true);
    try {
      await issue.mutateAsync({
        title: t("PickupChecklistSheet.pickupCommentsTitle", { title: title }).slice(0, 120),
        description: Array.from(summary.noteText).slice(0, 1000).join(""),
      });
      setSavedNote(summary.noteText);
    } catch (error) {
      setIssueError(getErrorMessage(error));
    } finally {
      setIssuePending(false);
    }
  }

  return <details open={open} className="pickup-checklist" onToggle={event => setOpen(event.currentTarget.open)}>
    <summary>{label}</summary>
    <div className="pickup-checklist-group">
      <p className="pickup-checklist-progress" role="status">{t(
        "PickupChecklistSheet.checkedCompletedCountOfTotalCount", { completedCount: summary.completedCount, totalCount: summary.totalCount },
      )}</p>
      {workItems.length > 0 && <fieldset className="pickup-checklist-group">
        <legend>{t("PickupChecklistSheet.workOrderJobs")}</legend>
        <button type="button" onClick={() => setChecked(previous => ({
          ...previous, ...Object.fromEntries(workItems.map(item => [item.id, !allWorks])),
        }))}>{allWorks ? t("PickupChecklistSheet.uncheckAllJobs") : t("PickupChecklistSheet.checkAllJobs")}</button>
        {workItems.map(item => <label className="pickup-check" key={item.id}>
          <input type="checkbox" checked={!!checked[item.id]} onChange={() => toggle(item.id)} />
          <span>{item.title}</span>
        </label>)}
      </fieldset>}
      <fieldset className="pickup-checklist-group">
        <legend>{t("PickupChecklistSheet.afterTheWorkshopVisit")}</legend>
        {pickupSafetyChecks.map(item => <label className="pickup-check" key={item.id}>
          <input type="checkbox" checked={!!checked[item.id]} onChange={() => toggle(item.id)} />
          <span>{item.label}<small>{item.hint}</small></span>
        </label>)}
      </fieldset>
      {canUploadPhoto && <>
        <label className="pickup-photo">
          <input type="file" accept="image/jpeg,image/png,image/webp" onChange={event => void uploadPhoto(event)} disabled={photoPending} />
          <span>{photoPending ? t("PickupChecklistSheet.loading") : t("PickupChecklistSheet.photoOfOldParts")}</span>
        </label>
        {photoCount > 0 && <p role="status">{t("PickupChecklistSheet.photoUploaded")} {photoCount}</p>}
        {photoError && <p role="alert">{photoError}</p>}
      </>}
      {!archived && manageCar && canChange && (warranty ? <PickupWarrantyFields {...warranty} /> : <SavedPickupWarranty
        key={"expenseId" in target ? `expense-${target.expenseId}` : `log-${target.serviceLogId}`}
        open={open} target={target} title={title} date={date} odometerKm={odometerKm} />)}
      {!archived && !readOnly && !summary.allDone && <button type="button" disabled={issuePending || savedNote === summary.noteText}
        onClick={() => void saveIssue()}>
        {issuePending ? t("PickupChecklistSheet.saving2") : t("PickupChecklistSheet.saveCommentAsAnIssue")}
      </button>}
      {savedNote && <p role="status">{t("PickupChecklistSheet.commentSavedAsAnIssue")}</p>}
      {issueError && <p role="alert">{issueError}</p>}
    </div>
  </details>;
}
