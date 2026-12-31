import { ReadingInput } from "./ReadingInput.tsx";
import { regional } from "../lib/regional.ts";
import { distanceLabel } from "../lib/money.ts";
import { t } from "../lib/i18n.ts";
import { useDeferredValue, useRef, useState } from "react";
import type { Warranty, WarrantyTarget } from "@shared/types";
import { useGarageAccess } from "../lib/garage-access.tsx";
import { getErrorMessage } from "../lib/api.ts";
import { getCategoryMeta } from "../lib/categories.ts";
import { formatDateRu, todayIso } from "../lib/date.ts";
import { documentsWithoutWarranty, warrantyFollowUp, warrantySourceKey as sourceKey } from "../lib/warranty-review.ts";
import { generateIdempotencyKey } from "../lib/draft.ts";
import { nextMaintenanceDate, warrantyEnd } from "../lib/maintenance-format.ts";
import { formatKopecks, formatOdometerKm } from "../lib/money.ts";
import {
  useDeleteWarrantyMutation, useSaveWarrantyMutation, useSearchQuery, useWarrantiesQuery,
} from "../lib/queries.ts";
import { AttachmentSection } from "../features/expenses/AttachmentSection.tsx";
import { Icon } from "../ui/Icon.tsx";
import "./Warranties.css";

type Source = {
  target: WarrantyTarget;
  title: string;
  date: string;
  km: number | null;
};

function sourceFor(w: Warranty): Source {
  return {
    target: "expenseId" in w ? { expenseId: w.expenseId } : { serviceLogId: w.serviceLogId },
    title: w.title, date: w.startDate, km: w.startKm,
  };
}

function WarrantyPicker({ onPick, warranties }: { onPick: (source: Source) => void; warranties?: Warranty[] }) {
  const [documentsOnly, setDocumentsOnly] = useState(false);
  const [query, setQuery] = useState("");
  const search = useRef<HTMLInputElement>(null);
  const term = useDeferredValue(query.trim());
  const results = useSearchQuery({ q: term }, true);
  const choices = [
    ...(results.data?.serviceLogs ?? []).map((log) => ({
      target: { serviceLogId: log.id }, title: log.title, date: log.doneDate, km: log.odometerKm,
      kind: t("Warranties.service"), amount: log.amountKopecks, count: log.attachmentCount,
    })),
    ...(results.data?.expenses ?? []).map((expense) => ({
      target: { expenseId: expense.id }, title: expense.comment || getCategoryMeta(expense.category).label,
      date: expense.date, km: expense.odometerKm, kind: t("Warranties.expense"), amount: expense.amountKopecks, count: expense.attachmentCount,
    })),
  ].sort((a, b) => b.date.localeCompare(a.date));
  const pending = warranties && documentsWithoutWarranty(choices, warranties);
  const filtering = documentsOnly && !!pending;
  const visible = filtering ? pending : choices;
  const searching = results.isPending || term !== query.trim();

  return (
    <div className="warranty-panel">
      <label>{t("Warranties.chooseAnExpenseOrService")}
        <input ref={search} type="search" placeholder={t("Warranties.searchByNameOrNote")} value={query} onChange={(e) => setQuery(e.target.value)} />
      </label>
      {pending && (documentsOnly || pending.length > 0) && (
        <button type="button" className="section-action" onClick={() => setDocumentsOnly(!documentsOnly)}>
          {documentsOnly ? t("Warranties.showAllRecords") : t("Warranties.reviewDocuments") + " · " + pending.length}
        </button>
      )}
      {filtering && !pending.length && choices.length > 0 && <p role="status" className="maintenance-meta">{t("Warranties.noDocuments")}</p>}
      <div className="warranty-choices">
        {visible.map((entry) => (
          <button type="button" className="ios-row" key={sourceKey(entry.target)} onClick={() => onPick(entry)}>
            <span className="maintenance-row-text grid gap-1 min-w-0">
              <span className="maintenance-row-title">{entry.title}</span>
              <span className="maintenance-meta">
                {entry.kind} · {formatDateRu(entry.date, 0)}
                {entry.amount !== null && " · " + formatKopecks(entry.amount)}
                {entry.count > 0 && <> · <Icon name="clip" size={12} /> {entry.count}</>}
              </span>
            </span>
          </button>
        ))}
      </div>
      {!choices.length && <>
        <p className="maintenance-meta" role="status">
          {searching ? t("Warranties.searching") : results.isError ? getErrorMessage(results.error)
            : term ? t("Warranties.noResults") : t("Warranties.noRecordsAddAnExpenseOrCompletedService")}
        </p>
        {term && results.isSuccess && !searching &&
          <button type="button" className="section-action min-h-tap" onClick={() => {
            setQuery("");
            search.current?.focus();
          }}>{t("Warranties.clearSearch")}</button>}
      </>}
    </div>
  );
}

function WarrantyEditor({ source, item, onClose }: {
  source: Source;
  item?: Warranty;
  onClose: (notice?: string) => void;
}) {
  const [id] = useState(() => item?.id ?? generateIdempotencyKey());
  const [title, setTitle] = useState(() => source.title.replace(/\s+/g, " ").slice(0, 120));
  const [date, setDate] = useState(source.date);
  const [months, setMonths] = useState(String(item?.months ?? ""));
  const [distance, setDistance] = useState(String(item?.distanceKm ?? ""));
  const [km, setKm] = useState(String(source.km ?? ""));
  const [confirm, setConfirm] = useState(false);
  const save = useSaveWarrantyMutation();
  const remove = useDeleteWarrantyMutation();
  const busy = save.isPending || remove.isPending;
  const end = Number(months) >= 1 && Number(months) <= 120 ? nextMaintenanceDate(date, Number(months)) : null;
  const valid = title.trim() && end && date <= todayIso() &&
    (!distance || (/^\d{1,7}$/.test(km) && Number(distance) > 0 && Number(distance) <= 1000000));

  function submit() {
    if (!valid || busy || confirm) return;
    save.mutate({ id, body: {
      ...source.target, title: title.trim(), startDate: date, months: Number(months),
      distanceKm: distance ? Number(distance) : null, startKm: distance ? Number(km) : null,
    } }, { onSuccess: () => onClose(t("Warranties.warrantySaved")) });
  }

  return (
    <div className="warranty-panel" role="group" aria-label={t("Warranties.warrantyTerms")} onKeyDown={(e) => {
      if (e.key === "Enter" && e.target instanceof HTMLInputElement) {
        e.preventDefault();
        submit();
      }
    }}>
      <label>{t("Warranties.partOrService")}
        <input disabled={busy || confirm} maxLength={120} placeholder={t("Warranties.eGBattery")} value={title} onChange={(e) => setTitle(e.target.value)} />
      </label>
      <div className="warranty-fields grid gap-3">
        <label>{t("Warranties.warrantyStart")}
          <input disabled={busy || confirm} type="date" max={todayIso()} value={date} onChange={(e) => setDate(e.target.value)} />
        </label>
        <label>{t("Warranties.durationMonths")}
          <input disabled={busy || confirm} inputMode="numeric" maxLength={3} placeholder="1–120" value={months} onChange={(e) => setMonths(e.target.value.replace(/\D/g, ""))} />
        </label>
      </div>
      <div className="warranty-fields grid gap-3">
        <label>{distanceLabel(t("Warranties.limitKm"))}
          <ReadingInput disabled={busy || confirm} unit={regional.distance} inputMode="numeric" placeholder={t("Warranties.noLimit")} value={distance} onReading={setDistance} />
        </label>
        {distance && <label>{distanceLabel(t("Warranties.startingMileageKm"))}
          <ReadingInput disabled={busy || confirm} unit={regional.distance} inputMode="numeric" placeholder={t("Warranties.required")} value={km} onReading={setKm} />
        </label>}
      </div>
      <p className="maintenance-meta" aria-live="polite">
        {valid && end ? <>{t("Warranties.until")} {formatDateRu(end, 0)}{distance && t("Warranties.or") + formatOdometerKm(Number(km) + Number(distance))}. </> : null}
        {Number(distance) > 1000000 ? t("Warranties.maximum1000000Km") : t("Warranties.receiptsForThisRecordWillBeAvailableWith")}
      </p>
      {(save.isError || remove.isError) && <div role="alert" className="sheet-error-box">{getErrorMessage(save.error ?? remove.error)}</div>}
      {confirm && <p className="maintenance-meta">{t("Warranties.deleteWarrantyReceiptsWillStayWithTheRecord")}</p>}
      <div className="maintenance-actions">
        {confirm ? (
          <button className="maintenance-action danger" type="button" disabled={busy}
            onClick={() => remove.mutate(id, { onSuccess: () => onClose(t("Warranties.warrantyDeleted")) })}>{t("Warranties.yesDelete")}</button>
        ) : (
          <button className="maintenance-action primary" type="button" disabled={busy || !valid} onClick={submit}>{t("Warranties.saveWarranty")}</button>
        )}
        <button className="maintenance-action" type="button" disabled={busy} onClick={() => confirm ? setConfirm(false) : onClose()}>{t("Warranties.cancel")}</button>
        {item && !confirm && <button className="maintenance-action danger" type="button" disabled={busy} onClick={() => setConfirm(true)}>{t("Warranties.deleteWarranty")}</button>}
      </div>
    </div>
  );
}

function WarrantyAction({ item }: { item: Warranty }) {
  const action = warrantyFollowUp(item);
  if (!action) return null;
  return <p className="warranty-panel maintenance-meta">
    {action === "reviewTerms" ? t("Warranties.reviewTerms") : action === "findReceipt" ? t("Warranties.findReceipt") : t("Warranties.attachReceipt")}
  </p>;
}

export function RecommendedWarranty({ id }: { id: string }) {
  const query = useWarrantiesQuery();
  const { manageCar } = useGarageAccess();
  if (query.isError) return <div role="alert" className="maintenance-query-state">
    {getErrorMessage(query.error)}
    <button type="button" className="section-action" onClick={() => void query.refetch()}>{t("Warranties.retry")}</button>
  </div>;
  if (query.isPending) return <p role="status">{query.isPaused ? t("Service.offlineUnavailable") : t("Service.loading")}</p>;
  const item = query.data.items.find(warranty => warranty.id === id);
  if (!item) return <p role="status">{t("Warranties.noWarrantiesFound")}</p>;
  return <section aria-label={t("Warranties.warrantyTerms")} className="grid gap-2 min-w-0">
    <strong>{t("Warranties.warrantyTerms")}</strong>
    <p className="maintenance-meta">{t("Warranties.from")} {formatDateRu(item.startDate, 0)} · {item.months} {t("Warranties.mo")}</p>
    <p className="maintenance-meta">{t("Warranties.until")} {warrantyEnd(item)}</p>
    {item.expired && <p className="maintenance-meta">{t("Warranties.expired")}</p>}
    {manageCar && <WarrantyAction item={item} />}
    <AttachmentSection target={sourceFor(item).target} />
  </section>;
}

export function Warranties({ source, onNotify, reminders }: {
  source?: Source;
  onNotify?: (notice: string) => void;
  reminders?: boolean;
}) {
  const { manageCar } = useGarageAccess();
  const query = useWarrantiesQuery();
  const [filter, setFilter] = useState("");
  const [adding, setAdding] = useState<Source | "pick" | null>(null);
  const [expanded, setExpanded] = useState<string | null>(null);
  const entries = (query.data?.items ?? []).filter((item) => !source || sourceKey(item) === sourceKey(source.target));
  const visible = entries.filter((item) => item.title.toLowerCase().includes(filter.trim().toLowerCase()))
    .sort((a, b) => Number(a.expired) - Number(b.expired) || (a.estimatedDate ?? a.endDate).localeCompare(b.estimatedDate ?? b.endDate));

  function close(notice?: string) {
    setAdding(null);
    setExpanded(null);
    if (notice) {
      setFilter("");
      onNotify?.(notice);
    }
  }

  if (source && !manageCar && query.data && !entries.length) return null;

  return (
    <section className={source ? "warranty-inline" : "section-block"} aria-label={t("Warranties.warranties")}>
      <div className="section-head flex items-center justify-between gap-2 flex-wrap">
        <h2 className="section-title"><Icon name="document" size={20} />{t("Warranties.warranties")}</h2>
        {manageCar && <button type="button" className="section-action" aria-label={adding ? t("Warranties.cancelNewWarranty") : t("Warranties.addWarranty")}
          onClick={() => { setExpanded(null); setAdding(adding ? null : source ?? "pick"); }}>
          {adding ? t("Warranties.close") : t("Warranties.add")}
        </button>}
      </div>
      <div className={source ? "form-group" : "ios-group"}>
        {!manageCar ? null : adding === "pick" ? <WarrantyPicker onPick={setAdding} warranties={query.isError ? undefined : query.data?.items} /> : adding ? (
          <>
            <WarrantyEditor source={adding} onClose={close} />
            {!source && <AttachmentSection target={adding.target} onNotify={onNotify} />}
          </>
        ) : null}
        {query.isError && <div role="alert" className="maintenance-query-state">
          {getErrorMessage(query.error)}
          <button type="button" className="section-action" onClick={() => void query.refetch()}>{t("Warranties.retry")}</button>
        </div>}
        {!source && !adding && query.data && (
          <div className="warranty-panel">
            {entries.length > 0 && <input type="search" aria-label={t("Warranties.searchWarranties")} placeholder={t("Warranties.findAPartOrService")} value={filter} onChange={(e) => setFilter(e.target.value)} />}
            {(!entries.length || reminders) && <p className="maintenance-meta">
              {!entries.length && (manageCar ? t("Warranties.addAWarrantyToAnExpenseOrA") : t("Warranties.noWarrantiesYet"))}
              {reminders && t("Warranties.theBotWillCheckIn14DaysBefore")}
            </p>}
            {filter && !visible.length && <p className="maintenance-meta">{t("Warranties.noWarrantiesFound")}</p>}
          </div>
        )}
        {visible.map((w) => (
          <div key={w.id} className="maintenance-row">
            <button type="button" className="ios-row maintenance-row-main" aria-expanded={expanded === w.id}
              onClick={() => { setAdding(null); setExpanded(expanded === w.id ? null : w.id); }}>
              <span className="maintenance-row-text grid gap-1 min-w-0">
                <span className="maintenance-row-title">{w.title}</span>
                <span className="maintenance-meta">{t("Warranties.until")} {warrantyEnd(w)}</span>
                {w.estimatedDate && <span className="maintenance-meta">{t("Warranties.byMileage")} {formatDateRu(w.estimatedDate, 0)}</span>}
              </span>
              {(w.expired || w.dueSoon) && <span className="maintenance-badge inline-flex items-center wrap-anywhere" data-level={w.expired ? "overdue" : "due_soon"}>{w.expired ? t("Warranties.expired") : t("Warranties.soon")}</span>}
              {!source && <span className="warranty-file-count maintenance-meta">
                {w.attachmentCount ? <><Icon name="clip" size={15} /> {w.attachmentCount}</> : t("Warranties.noReceipt")}
              </span>}
            </button>
            {expanded === w.id && (
              <>
                {manageCar && <WarrantyAction item={w} />}
                {!source && <AttachmentSection target={sourceFor(w).target} onNotify={onNotify} />}
                {manageCar ? <WarrantyEditor source={sourceFor(w)} item={w} onClose={close} /> : (
                  <p className="warranty-panel maintenance-meta">
                    {t("Warranties.from")} {formatDateRu(w.startDate, 0)} · {w.months} {t("Warranties.mo")}
                  </p>
                )}
              </>
            )}
          </div>
        ))}
      </div>
    </section>
  );
}
