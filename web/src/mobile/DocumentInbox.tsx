import "../styles/secondary.css";
import { useLayoutEffect, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { AttachmentSection } from "../features/expenses/AttachmentSection.tsx";
import type { CarNote, InboundEmailDraft, MobileRecords } from "@shared/types";
import { useCarScope } from "../lib/car-scope.ts";
import { CATEGORIES, getCategoryMeta } from "../lib/categories.ts";
import { formatDateRu } from "../lib/date.ts";
import { useGarageAccess } from "../lib/garage-access.tsx";
import { locale, t } from "../lib/i18n.ts";
import { formatWrappableKopecks } from "../lib/money.ts";
import { useEstimatesQuery, useServiceMapQuery, useWarrantiesQuery } from "../lib/queries.ts";
import { useMobile } from "./context.ts";
import { ConfirmAction, PendingDraftsQueue } from "./PendingDraftsQueue.tsx";
import { Glyph } from "./ui.tsx";
import type { useInboundDraftReview } from "./useInboundDraftReview.ts";
import "./DocumentInbox.css";

type Review = { key: string; title: string; detail: string; amountKopecks?: number | null; open: (trigger: HTMLButtonElement) => void; staysInInbox?: boolean };

type InboundReview = ReturnType<typeof useInboundDraftReview>;

function InboundDraftRow({ draft, review, edit }: { draft: InboundEmailDraft; review: InboundReview; edit: () => void }) {
  const source = draft.source === "bank_notice" || draft.sourceLabel === "Уведомление банка"
    ? t("DocumentInbox.bankNotice") : t("InboundEmailSection.emailReceipt");
  const title = draft.merchant || source;
  const choice = review.choices[draft.id];
  const matches = draft.candidateMatches ?? [];
  const linkId = choice?.linkExpenseId;
  const rowError = review.rowErrors[draft.id];
  const [opened, setOpened] = useState(false);
  const change = (patch: Parameters<InboundReview["change"]>[1]) => review.change(draft.id, patch);
  return <details className="inbox-draft" open={opened || Boolean(rowError)} onToggle={event => setOpened(event.currentTarget.open)}>
    <summary className="r-row cursor-pointer list-none">
      <span className="op-ico tint-teal"><Glyph name="doc" /></span>
      <span className="r-main">
        <span className="r-title">{title}</span>
        <span className="r-meta">{source} · {formatDateRu(draft.date, 0)}</span>
      </span>
      <span className="r-val">{formatWrappableKopecks(draft.amountKopecks, { currency: "RUB" })}</span>
      <Glyph name="chevron-right" className="sm chev" />
    </summary>
    <div className="inbox-draft-fields grid gap-2 min-w-0 px-3 pb-3">
      {draft.comment && draft.comment !== title && <p>{draft.comment}</p>}
      {review.canWrite && <fieldset disabled={review.busy} className="inbox-draft-fields grid gap-2 min-w-0 border-none m-0 p-0">
        <label className="inbox-draft-checkbox flex min-h-tap min-w-0 flex-wrap items-center gap-2">
          <input type="checkbox" checked={choice?.selected ?? false} onChange={event => change({ selected: event.target.checked })} />
          {t("DocumentInbox.selectDraft")}
        </label>
        {matches.length > 0 && <label className="grid min-w-0 gap-1">
          {matches.some(match => match.ambiguous) ? t("DocumentInbox.ambiguousMatches") : t("DocumentInbox.possibleMatch")}
          <select className="input" value={linkId ?? ""}
            onChange={event => change({ linkExpenseId: Number(event.target.value) || undefined })}>
            <option value="">{t("BankReviewList.createASeparateExpense")}</option>
            {matches.map(match => <option key={match.expenseId} value={match.expenseId}>
              {formatDateRu(match.date, 0)} · {getCategoryMeta(match.category).label}
              {match.description ? " · " + match.description : ""} · #{match.expenseId}
              {match.merchantMatch ? " · " + t("DocumentInbox.merchantMatch") : ""}
            </option>)}
          </select>
        </label>}
        {!linkId && <>
          <label className="grid min-w-0 gap-1">{t("DocumentInbox.category")}
            <select className="input" value={choice?.category ?? draft.category}
              onChange={event => change({ category: event.target.value as InboundEmailDraft["category"] })}>
              {CATEGORIES.map(category => <option key={category.id} value={category.id}>{category.label}</option>)}
            </select>
          </label>
          <label className="grid min-w-0 gap-1">{t("BankReviewList.mileage")}
            <input className="input" type="number" inputMode="numeric" min={1} max={9999999} step={1} value={choice?.mileage ?? ""}
              onChange={event => change({ mileage: event.target.value })} />
          </label>
        </>}
        <div className="inbox-draft-actions flex min-w-0 flex-wrap items-center gap-2">
          <button type="button" className="btn-primary" onClick={() => void review.confirm(draft)}>
            {linkId ? t("BankReviewList.linkToEntry") : t("InboundEmailSection.save")}
          </button>
          <button type="button" className="btn-ghost" onClick={edit}>{t("PendingDrafts.edit")}</button>
          <ConfirmAction className="btn-ghost" label={t("InboundEmailSection.hide")} confirmLabel={t("InboundEmailSection.hide")} question={t("DocumentInbox.confirmHide")}
            disabled={review.busy || !review.canWrite} onConfirm={() => void review.hide(draft.id)} />
        </div>
      </fieldset>}
      {rowError && <p className="mobile-inbox-error py-1 text-(--danger) text-caption leading-[1.4]" role="alert">{rowError}</p>}
    </div>
  </details>;
}

export default function DocumentInbox({ records, close, onNote, inbound, mark, warrantyId }: {
  records: MobileRecords; close: () => void; onNote: (note: CarNote, trigger: HTMLButtonElement) => void; inbound: InboundReview;
  warrantyId?: string;
  mark: { mutate: (keys: string[]) => void; variables?: string[]; isPending: boolean; isError: boolean };
}) {
  const mobile = useMobile();
  const scope = useCarScope();
  const { api, key } = scope;
  const { canChangeRecord, canWriteNonFuel } = useGarageAccess();
  const inbox = useQuery({ queryKey: key(["document-inbox"]), queryFn: ({ signal }) => api.getDocumentInbox(signal), gcTime: 0 });
  const warranties = useWarrantiesQuery();
  const estimates = useEstimatesQuery();
  const map = useServiceMapQuery();
  const [expanded, setExpanded] = useState<string | null>(warrantyId ?? null);
  const target = useRef<HTMLButtonElement>(null);
  const [limit, setLimit] = useState(5);
  const [history, setHistory] = useState(false);
  const canCapture = mobile.isOnline && !mobile.readOnly && !mobile.isArchived;
  const canReview = canCapture && canWriteNonFuel;
  const rows: Review[] = [];
  for (const { expense, attachmentId } of inbox.data?.expenses ?? []) {
    const visit = canReview && canChangeRecord(expense.createdBy) && expense.category === "service" &&
      map.data?.expenses.some(item => item.id === expense.id) && !map.data.unavailablePaymentIds?.includes(expense.id);
    rows.push({
      key: "inbox:file:" + attachmentId,
      title: expense.comment || getCategoryMeta(expense.category).label,
      amountKopecks: expense.amountKopecks,
      detail: (visit ? t("DocumentInbox.reviewOrder") : t("DocumentInbox.receipt")) + " · " + formatDateRu(expense.date, 0),
      open: () => visit ? mobile.forms.openMaintenanceSheet({ kind: "ownership", section: "visit", expense }) : mobile.expenses.handleOpenEditExpense(expense),
    });
  }
  for (const { serviceLog, attachmentId } of inbox.data?.serviceLogs ?? []) {
    rows.push({ key: "inbox:file:" + attachmentId, title: serviceLog.title,
      amountKopecks: serviceLog.amountKopecks,
      detail: t("DocumentInbox.service") + " · " + formatDateRu(serviceLog.doneDate, 0), open: () => mobile.sheets.handleOpenServiceLog(serviceLog) });
  }
  for (const note of records.notes) {
    if (note.fileName) rows.push({ key: "inbox:note:" + note.id, title: note.fileName,
      detail: t("Home.note") + " · " + formatDateRu(note.createdAt.slice(0, 10), 0), staysInInbox: true, open: trigger => onNote(note, trigger) });
  }
  for (const estimate of estimates.data?.items ?? []) {
    if (estimate.expenseId == null && canReview) rows.push({ key: "inbox:estimate:" + estimate.id,
      title: estimate.text.split("\n", 1)[0]?.slice(0, 100) || t("DocumentInbox.estimate"),
      detail: t("DocumentInbox.estimate") + " · " + formatDateRu(estimate.createdAt.slice(0, 10), 0),
      open: () => mobile.forms.openMaintenanceSheet({ kind: "ownership", section: "estimate", estimateId: estimate.id }) });
  }
  const read = new Set(records.readEvents);
  const hasReviewed = rows.some(row => read.has(row.key));
  const visible = rows.filter(row => read.has(row.key) === history);
  const page = visible.slice(0, limit);
  const owner = mobile.selectedCar.accessRole === "owner";
  const sources = [
    { query: inbox, label: t("DocumentInbox.receiptFiles") },
    { query: warranties, label: t("DocumentInbox.warranties") },
    { query: estimates, label: t("DocumentInbox.estimates"), onlineOnly: true },
    { query: map, label: t("DocumentInbox.serviceOrders") },
    ...(owner ? [{ query: inbound.query, label: t("DocumentInbox.emailDrafts"), onlineOnly: true }] : []),
  ];
  const offline = !mobile.isOnline || sources.some(({ query }) => query.isPaused);
  const unavailable = sources.filter(({ query, onlineOnly }) => onlineOnly || !query.data || query.isError)
    .map(source => source.label);
  const failures = sources.filter(({ query }) => query.isError);
  const due = warranties.data?.items.filter(item => item.dueSoon && !item.expired) ?? [];
  const hasTarget = due.some(item => item.id === warrantyId);
  useLayoutEffect(() => {
    if (!hasTarget) return;
    const frame = requestAnimationFrame(() => {
      target.current?.focus({ preventScroll: true });
      target.current?.scrollIntoView({ block: "nearest" });
    });
    return () => cancelAnimationFrame(frame);
  }, [hasTarget]);
  const loading = !offline && sources.some(({ query }) => query.isLoading);
  const empty = !offline && sources.every(({ query }) => query.isSuccess) && page.length === 0 && (history || due.length === 0);
  const emptyState = empty && <p className="mobile-inbox-empty py-4 text-center text-secondary text-caption leading-[1.4]" role="status">
    {history ? t("DocumentInbox.noReviewedRecordsYet")
      : hasReviewed || (owner && inbound.undoEntries.length > 0) ? t("DocumentInbox.youReAllCaughtUp")
      : t("DocumentInbox.noDocumentsYet")}
  </p>;
  function markAction(keys: string[], describedBy?: string) {
    const failed = mark.isError && mark.variables && (describedBy
      ? mark.variables.length === 1 && mark.variables[0] === keys[0] : mark.variables.length > 1);
    return <>
      <ConfirmAction key={JSON.stringify(keys)} describedBy={describedBy} className={describedBy ? "section-action" : "r-row"}
        label={describedBy ? t("DocumentInbox.markAsReviewed") : t("DocumentInbox.reviewed") + " · " + keys.length}
        question={t("DocumentInbox.confirmReview", { count: keys.length })} disabled={mark.isPending} onConfirm={() => mark.mutate(keys)} />
      {failed && <p className="mobile-inbox-error py-2 text-(--danger) text-caption leading-[1.4]" role="alert">
        {t(describedBy ? "R5Book.reviewFailure" : "R5Book.reviewBatchFailure")}
      </p>}
    </>;
  }
  function button(item: Review, titleId?: string) {
    return <button key={item.key} type="button" className="r-row" onClick={event => { if (!item.staysInInbox) close(); item.open(event.currentTarget); }}>
      <span className="op-ico tint-teal"><Glyph name="doc" /></span>
      <span className="r-main"><span id={titleId} className="r-title">{item.title}</span><span className="r-meta">{item.detail}</span></span>
      {item.amountKopecks != null && <span className="r-val">{formatWrappableKopecks(item.amountKopecks)}</span>}
      <Glyph name="chevron-right" className="sm chev" />
    </button>;
  }
  const disclosureId = (id: string) => "document-inbox-warranty-" + id;
  return <section className="mobile-inbox" aria-label={t("DocumentInbox.title")}>
    {history ? emptyState : <PendingDraftsQueue embedded onBeforeEdit={close} emptyState={emptyState}
      renderInbound={(draft, edit) => <InboundDraftRow key={draft.id} draft={draft} review={inbound} edit={() => edit(inbound.choices[draft.id])} />} />}
    <div className="r-list mobile-flat-list">
      {loading && <p className="mobile-inbox-status py-3 text-secondary text-caption leading-[1.4]" role="status">{t("Events.loading")}</p>}
      {offline ? <p className="mobile-inbox-status py-3 text-secondary text-caption leading-[1.4]" role="status">
        {t("DocumentInbox.offlineSources", { sources: new Intl.ListFormat(locale).format(unavailable) })}
      </p> : failures.length > 0 && <button type="button" className="r-row text-(--danger)"
        disabled={failures.some(({ query }) => query.isFetching)} onClick={() => failures.forEach(({ query }) => void query.refetch())}>
        <Glyph name="alert" className="sm" /><span role="alert">{t("DocumentInbox.retry")}</span>
      </button>}
      {!history && due.map(item => <div key={item.id} className="mobile-inbox-item">
        <button type="button" ref={warrantyId === item.id ? target : undefined} className="r-row mobile-inbox-disclosure" aria-expanded={expanded === item.id} aria-controls={disclosureId(item.id)}
          onClick={() => setExpanded(expanded === item.id ? null : item.id)}><span className="op-ico tint-amber"><Glyph name="shield" /></span>
          <span className="r-main"><span className="r-title">{item.title}</span><span className="r-meta">{t("DocumentInbox.expiring")} · {(item.estimatedDate ? t("Warranties.byMileage") + " " + formatDateRu(item.estimatedDate, 0) : formatDateRu(item.endDate, 0))}</span></span>
          <Glyph name="chevron-right" className="sm chev" />
        </button>
        <div id={disclosureId(item.id)} className="mobile-inbox-warranty" hidden={expanded !== item.id}>
          {expanded === item.id && <>
            <p className="maintenance-meta">{item.attachmentCount ? t("Warranties.reviewTerms") : t("Warranties.findReceipt")}</p>
            <AttachmentSection target={"expenseId" in item ? { expenseId: item.expenseId } : { serviceLogId: item.serviceLogId }} onNotify={mobile.notify} />
          </>}
        </div>
      </div>)}
      {!history && inbound.selected.length > 0 && inbound.canWrite && <button type="button" className="r-row"
        disabled={inbound.busy} aria-busy={inbound.busy || undefined} onClick={() => void inbound.confirm()}>
        {t("DocumentInbox.confirmSelected")} · {inbound.selected.length}
      </button>}
      {!history && owner && inbound.undoEntries.filter(entry => entry.expiresAt > Date.now()).map(entry => <div className="inbox-draft-actions flex min-w-0 flex-wrap items-center gap-2" key={entry.confirmationId}>
        <span role="status">{t("DocumentInbox.confirmed")} · {entry.label}</span>
        <button type="button" className="btn-ghost min-h-tap" disabled={inbound.busy || !inbound.canWrite}
          aria-busy={inbound.busy || undefined}
          aria-label={t("DocumentInbox.undoConfirmation") + " · " + entry.label}
          onClick={() => void inbound.undoConfirmation(entry)}>{t("DocumentInbox.undoConfirmation")}</button>
      </div>)}
      {!history && inbound.actionError && <p className="mobile-inbox-error py-2 text-(--danger) text-caption leading-[1.4]" role="alert">{inbound.actionError}</p>}
      {page.map((row, index) => {
        const titleId = "document-inbox-row-" + index;
        return <div key={row.key} className="mobile-inbox-item">
          {button(row, titleId)}
          {!history && canReview && markAction([row.key], titleId)}
        </div>;
      })}
      {visible.length > limit && <button className="r-row" type="button" onClick={() => setLimit(limit + 10)}>{t("DocumentInbox.more")} · {visible.length - limit}</button>}
      {!history && canReview && page.length > 1 && markAction(page.slice(0, 200).map(row => row.key))}
      {(history || hasReviewed) && <button type="button" className="r-row" onClick={() => { setHistory(!history); setLimit(5); }}>
        {history ? t("DocumentInbox.pending") : t("DocumentInbox.history")}
      </button>}
      {!history && canCapture && <>
        <button className="r-row" type="button" onClick={() => { close(); mobile.openComposer("camera"); }}>
          <span className="op-ico tint-teal"><Glyph name="camera" /></span>{t("Composer.photographAReceipt")}
        </button>
        <button className="r-row" type="button" onClick={() => { close(); mobile.openComposer("file"); }}>
          <span className="op-ico tint-violet"><Glyph name="clip" /></span>{t("MobileExpenseReceiptActions.chooseFile")}
        </button>
      </>}
    </div>
  </section>;
}
