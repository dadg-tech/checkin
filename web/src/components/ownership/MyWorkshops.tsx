import { t } from '../../lib/i18n.ts';
import { useEffect, useLayoutEffect, useRef, useState, type FormEvent } from "react";
import type { WorkshopInput, WorkshopSummary } from "@shared/types";
import { getErrorMessage } from "../../lib/api.ts";
import { formatDateRu } from "../../lib/date.ts";
import { useGarageAccess } from "../../lib/garage-access.tsx";
import { formatWrappableKopecks as money } from "../../lib/money.ts";
import { useCreateWorkshopMutation, useDeleteWorkshopMutation, useUpdateWorkshopMutation, useWorkshopsQuery } from "../../lib/queries.ts";
import { RecordByline } from "../RecordByline.tsx";
import { useDiscardChanges } from "../../ui/useDiscardChanges.tsx";
import "./MyWorkshops.css";

const textFields = [
  { key: "name", label: t("MyWorkshops.workshopName"), limit: 120 },
  { key: "masterName", label: t("MyWorkshops.mechanicSName"), limit: 80 },
  { key: "phone", label: t("MyWorkshops.phone"), limit: 40 },
  { key: "address", label: t("MyWorkshops.address"), limit: 200 },
] as const;

function WorkshopDetails({ item }: { item: WorkshopSummary }) {
  const phone = item.phone.trim().replace(/[^\d+]/g, "");
  const dialable = /^\+?\d+$/.test(phone);

  return <>
    <div className="own-row">
      <h3>{item.name}</h3>
      {item.rating !== null && <span className="workshop-rating" aria-label={t("MyWorkshops.ratingRatingOutOf5", { rating: item.rating })}>★ {item.rating}</span>}
    </div>
    {item.address && <p className="own-note">{item.address}</p>}
    {(item.masterName || item.phone) && <div className="own-row">
      {item.masterName && <span>{item.masterName}</span>}
      {item.phone && (dialable ? <a href={`tel:${phone}`}>{item.phone}</a> : <span>{item.phone}</span>)}
    </div>}
    <dl className="workshop-stats grid grid-cols-2 gap-3">
      <div><dt>{t("MyWorkshops.visits")}</dt><dd>{item.visitCount}</dd></div>
      <div><dt>{t("MyWorkshops.spent")}</dt><dd>{money(item.totalSpentKopecks)}</dd></div>
      <div><dt>{t("MyWorkshops.averagePayment")}</dt><dd>{item.avgCheckKopecks === null ? "—" : money(item.avgCheckKopecks)}</dd></div>
      <div><dt>{t("MyWorkshops.lastVisit")}</dt><dd>{item.lastVisitDate ? formatDateRu(item.lastVisitDate, 0) : "—"}</dd></div>
    </dl>
    {item.recurrenceCount > 0 ? <p className="workshop-recurrence workshop-recurrence-warning">{t("MyWorkshops.repeatRepairsBySystem")} {item.recurrenceCount}</p>
      : item.visitCount > 0 && <p className="workshop-recurrence">{t("MyWorkshops.noRepeatRepairs")}</p>}
    {item.notes && <p className="workshop-notes">{item.notes}</p>}
    <RecordByline author={item.createdBy} />
  </>;
}

export default function MyWorkshops({ onBusy, onDirty }: {
  onBusy: (busy: boolean) => void; onDirty: (dirty: boolean) => void;
}) {
  const { canWriteNonFuel, canChangeRecord } = useGarageAccess();
  const query = useWorkshopsQuery();
  const create = useCreateWorkshopMutation();
  const update = useUpdateWorkshopMutation();
  const remove = useDeleteWorkshopMutation();
  const [editor, setEditor] = useState<WorkshopSummary | "new">();
  const container = useRef<HTMLDivElement>(null);
  const previous = useRef(editor);
  const [confirm, setConfirm] = useState<number>();
  const [validation, setValidation] = useState("");
  const initial = editor === "new" ? undefined : editor;
  const busy = create.isPending || update.isPending || remove.isPending;
  const writing = editor && canWriteNonFuel && (!initial || canChangeRecord(initial.createdBy));
  const [dirty, setDirty] = useState(false);
  const { requestClose, discardDialog } = useDiscardChanges({ dirty, busy, onClose: () => edit() });
  useLayoutEffect(() => {
    onDirty(!!writing && dirty);
    return () => onDirty(false);
  }, [dirty, writing, onDirty]);
  useLayoutEffect(() => {
    if (editor) container.current?.querySelector<HTMLInputElement>('input[name="name"]')?.focus();
  }, [editor]);
  useEffect(() => {
    const origin = previous.current;
    previous.current = editor;
    if (editor || !origin) return;

    const selector = origin === "new" ? "[data-workshop-new]" : `[data-workshop-edit="${origin.id}"]`;
    // Let the discard dialog release focus before restoring the workshop action.
    const frame = requestAnimationFrame(() => {
      container.current?.querySelector<HTMLButtonElement>(selector)?.focus();
    });
    return () => cancelAnimationFrame(frame);
  }, [editor]);

  function edit(item?: WorkshopSummary | "new") {
    setDirty(false);
    setValidation("");
    create.reset();
    update.reset();
    remove.reset();
    setConfirm(undefined);
    setEditor(item);
  }

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!writing || busy) return;
    const form = new FormData(event.currentTarget);
    const rating = form.get("rating");
    const body: WorkshopInput = {
      name: String(form.get("name") ?? "").trim(),
      masterName: String(form.get("masterName") ?? "").trim(),
      phone: String(form.get("phone") ?? "").trim(),
      address: String(form.get("address") ?? "").trim(),
      notes: String(form.get("notes") ?? "").trim(),
      rating: rating ? Number(rating) : null,
    };
    if (!body.name) { setValidation(t("MyWorkshops.enterTheWorkshopName")); return; }
    setValidation("");
    onBusy(true);
    try {
      if (initial) {
        const fields = [...textFields.map(field => field.key), "notes", "rating"] as const;
        const patch = Object.fromEntries(fields.filter(field => body[field] !== initial[field]).map(field => [field, body[field]]));
        if (Object.keys(patch).length) await update.mutateAsync({ id: initial.id, body: patch });
      } else await create.mutateAsync(body);
      edit();
    } catch {
      // The mutation exposes the error while the form retains the entered values.
    } finally {
      onBusy(false);
    }
  }

  async function deleteItem(item: WorkshopSummary) {
    if (busy || !canWriteNonFuel || !canChangeRecord(item.createdBy)) return;
    onBusy(true);
    try {
      await remove.mutateAsync(item.id);
      setConfirm(undefined);
    } catch {
      // Keep the confirmation open so the user can retry.
    } finally {
      onBusy(false);
    }
  }

  const saveError = create.error ?? update.error;
  return <div ref={container} className="own-stack my-workshops">
    {writing ? <form className="own-card own-stack" onSubmit={event => void save(event)}
      onChange={event => {
        const fields = new FormData(event.currentTarget);
        setDirty(textFields.some(({ key }) => fields.get(key) !== (initial?.[key] ?? "")) ||
          fields.get("notes") !== (initial?.notes ?? "") || fields.get("rating") !== String(initial?.rating ?? ""));
      }}>
      <h3>{initial ? t("MyWorkshops.editWorkshop") : t("MyWorkshops.addWorkshop")}</h3>
      <fieldset className="own-stack" disabled={busy}>
        {textFields.map(field => <label key={field.key}>{field.label}
          <input name={field.key} defaultValue={initial?.[field.key] ?? ""} required={field.key === "name"}
            maxLength={field.limit} type={field.key === "phone" ? "tel" : "text"} />
        </label>)}
        <label>{t("MyWorkshops.rating")}
          <select name="rating" defaultValue={initial?.rating ?? ""}>
            <option value="">{t("MyWorkshops.unrated")}</option>
            {[1, 2, 3, 4, 5].map(value => <option key={value} value={value}>★ {value}</option>)}
          </select>
        </label>
        <label>{t("MyWorkshops.notes")}<textarea name="notes" defaultValue={initial?.notes ?? ""} maxLength={500} rows={3} /></label>
      </fieldset>
      {validation && <p role="alert" className="own-error">{validation}</p>}
      {saveError && <p role="alert" className="own-error">{getErrorMessage(saveError)}</p>}
      <div className="own-actions">
        <button type="submit" className="own-primary" disabled={busy}>{busy ? t("MyWorkshops.saving") : t("MyWorkshops.save")}</button>
        <button type="button" disabled={busy} onClick={requestClose}>{t("MyWorkshops.cancel")}</button>
      </div>
      {discardDialog}
    </form> : <>
      {canWriteNonFuel && <button type="button" data-workshop-new="" className="own-primary" disabled={busy} onClick={() => edit("new")}>{t("MyWorkshops.addWorkshop")}</button>}
      {query.isPending && <p role="status">{query.isPaused ? t("App.waitingForConnection") : t("MyWorkshops.loadingWorkshops")}</p>}
      {query.isError && <p role="alert" className="own-error">{getErrorMessage(query.error)}{" "}
        <button type="button" onClick={() => void query.refetch()}>{t("MyWorkshops.retry")}</button>
      </p>}
      {query.data?.items.length === 0 && <p>{t("MyWorkshops.noWorkshopsSavedYet")}</p>}
      {query.data?.items.map(item => <article key={item.id} className="own-card own-stack">
        <WorkshopDetails item={item} />
        {canWriteNonFuel && canChangeRecord(item.createdBy) && (confirm === item.id ? <div className="own-stack">
          <p>{t("MyWorkshops.deleteWorkshopName", { name: item.name })}</p>
          {remove.isError && <p role="alert" className="own-error">{getErrorMessage(remove.error)}</p>}
          <div className="own-actions">
            <button type="button" className="own-danger" disabled={busy} onClick={() => void deleteItem(item)}>
              {busy ? t("MyWorkshops.deleting") : t("MyWorkshops.yesDelete")}
            </button>
            <button type="button" disabled={busy} onClick={() => edit()}>{t("MyWorkshops.cancel")}</button>
          </div>
        </div> : <div className="own-actions">
          <button type="button" data-workshop-edit={item.id} disabled={busy} onClick={() => edit(item)}>{t("MyWorkshops.edit")}</button>
          <button type="button" className="own-danger" disabled={busy} onClick={() => {
            remove.reset();
            setConfirm(item.id);
          }}>{t("MyWorkshops.delete")}</button>
        </div>)}
      </article>)}
    </>}
  </div>;
}
