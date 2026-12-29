import { useEffect, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { AttachmentSection } from "../components/AttachmentSection.tsx";
import type { CarNote, MobileRecords } from "@shared/types";
import { useCarScope } from "../lib/car-scope.ts";
import { getCategoryMeta } from "../lib/categories.ts";
import { formatDateRu } from "../lib/date.ts";
import { loadExpenseDrafts, observeExpenseDrafts } from "../lib/expense-drafts.ts";
import { useGarageAccess } from "../lib/garage-access.tsx";
import { t } from "../lib/i18n.ts";
import { useEstimatesQuery, useServiceMapQuery, useWarrantiesQuery } from "../lib/queries.ts";
import { useMobile } from "./context.ts";
import { Glyph } from "./ui.tsx";

type Review = { key: string; title: string; detail: string; open: () => void };

export default function DocumentInbox({ records, close, onNote }: {
  records: MobileRecords; close: () => void; onNote: (note: CarNote) => void;
}) {
  const mobile = useMobile();
  const scope = useCarScope();
  const { api, key } = scope;
  const client = useQueryClient();
  const { canChangeRecord } = useGarageAccess();
  const inbox = useQuery({ queryKey: key(["document-inbox"]), queryFn: ({ signal }) => api.getDocumentInbox(signal), gcTime: 0 });
  const warranties = useWarrantiesQuery();
  const estimates = useEstimatesQuery();
  const map = useServiceMapQuery();
  const [drafts, setDrafts] = useState(() => loadExpenseDrafts(scope));
  useEffect(() => observeExpenseDrafts(() => setDrafts(loadExpenseDrafts(scope))), [scope]);
  const [expanded, setExpanded] = useState<string | null>(null);
  const [limit, setLimit] = useState(5);
  const [history, setHistory] = useState(false);
  const canReview = mobile.isOnline && !mobile.readOnly && !mobile.isArchived;
  const mark = useMutation({
    mutationFn: (keys: string[]) => api.markEventsRead(keys),
    onSuccess: async (_, keys) => {
      const queryKey = key(["mobile-records"]);
      await client.cancelQueries({ queryKey });
      client.setQueryData<MobileRecords>(queryKey, current => current && ({
        ...current, readEvents: [...new Set([...current.readEvents, ...keys])],
      }));
      void client.invalidateQueries({ queryKey });
    },
  });
  const rows: Review[] = [];
  for (const { expense, attachmentId } of inbox.data?.expenses ?? []) {
    const visit = canReview && canChangeRecord(expense.createdBy) && expense.category === "service" &&
      map.data?.expenses.some(item => item.id === expense.id) && !map.data.unavailablePaymentIds?.includes(expense.id);
    rows.push({
      key: "inbox:file:" + attachmentId,
      title: expense.comment || getCategoryMeta(expense.category).label,
      detail: (visit ? t("DocumentInbox.reviewOrder") : t("DocumentInbox.receipt")) + " · " + formatDateRu(expense.date, 0),
      open: () => visit ? mobile.forms.openMaintenanceSheet({ kind: "ownership", section: "visit", expense }) : mobile.expenses.handleOpenEditExpense(expense),
    });
  }
  for (const { serviceLog, attachmentId } of inbox.data?.serviceLogs ?? []) {
    rows.push({ key: "inbox:file:" + attachmentId, title: serviceLog.title,
      detail: t("DocumentInbox.service") + " · " + formatDateRu(serviceLog.doneDate, 0), open: () => mobile.sheets.handleOpenServiceLog(serviceLog) });
  }
  for (const note of records.notes) {
    if (note.fileName) rows.push({ key: "inbox:note:" + note.id, title: note.fileName,
      detail: t("Home.note") + " · " + formatDateRu(note.createdAt.slice(0, 10), 0), open: () => onNote(note) });
  }
  for (const estimate of estimates.data?.items ?? []) {
    if (estimate.expenseId == null && canReview) rows.push({ key: "inbox:estimate:" + estimate.id,
      title: estimate.text.split("\n", 1)[0]?.slice(0, 100) || t("DocumentInbox.estimate"),
      detail: t("DocumentInbox.estimate") + " · " + formatDateRu(estimate.createdAt.slice(0, 10), 0),
      open: () => mobile.forms.openMaintenanceSheet({ kind: "ownership", section: "estimate", estimateId: estimate.id }) });
  }
  const read = new Set(records.readEvents);
  const visible = rows.filter(row => read.has(row.key) === history);
  const page = visible.slice(0, limit);
  const failures = [inbox, warranties, estimates, map].filter(query => query.isError);
  const due = warranties.data?.items.filter(item => item.dueSoon && !item.expired) ?? [];
  const loading = inbox.isLoading || warranties.isLoading || estimates.isLoading;
  const empty = !loading && failures.length === 0 && page.length === 0 &&
    (history || (due.length === 0 && !(canReview && drafts.length > 0)));
  function button(item: Review, titleId?: string) {
    return <button key={item.key} type="button" className="r-row" onClick={() => { close(); item.open(); }}>
      <span className="op-ico tint-teal"><Glyph name="doc" /></span>
      <span className="r-main"><span id={titleId} className="r-title">{item.title}</span><span className="r-meta">{item.detail}</span></span>
      <Glyph name="chevron-right" className="sm chev" />
    </button>;
  }
  const disclosureId = (id: string) => "document-inbox-warranty-" + id;
  return <section className="mobile-inbox" aria-label={t("DocumentInbox.title")}>
    <h3>{t("DocumentInbox.title")}</h3>
    <div className="r-list mobile-flat-list">
      {inbox.isLoading && <p className="mobile-inbox-status" role="status">{t("Events.loading")}</p>}
      {failures.length > 0 && <button type="button" className="r-row" onClick={() => failures.forEach(query => void query.refetch())}>{t("DocumentInbox.retry")}</button>}
      {!history && due.map(item => <div key={item.id} className="mobile-inbox-item">
        <button type="button" className="r-row mobile-inbox-disclosure" aria-expanded={expanded === item.id} aria-controls={disclosureId(item.id)}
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
      {!history && canReview && drafts.length > 0 && button({ key: "drafts", title: t("DocumentInbox.drafts") + " · " + drafts.length,
        detail: t("DocumentInbox.thisDevice"), open: () => mobile.openExpense() })}
      {page.map((row, index) => {
        const titleId = "document-inbox-row-" + index;
        return <div key={row.key} className="mobile-inbox-item">
          {button(row, titleId)}
          {!history && canReview && <button type="button" disabled={mark.isPending} className="section-action"
            aria-describedby={titleId} onClick={() => mark.mutate([row.key])}>{t("DocumentInbox.done")}</button>}
        </div>;
      })}
      {empty && <p className="mobile-inbox-empty" role="status">
        {history ? t("Проверенных записей пока нет.", "No reviewed records yet.") : t("Все документы проверены.", "You’re all caught up.")}
      </p>}
      {visible.length > limit && <button className="r-row" type="button" onClick={() => setLimit(limit + 10)}>{t("DocumentInbox.more")} · {visible.length - limit}</button>}
      {!history && canReview && page.length > 1 && <button type="button" disabled={mark.isPending} className="r-row" onClick={() => mark.mutate(page.slice(0, 200).map(row => row.key))}>
        {t("DocumentInbox.reviewed")} · {Math.min(200, page.length)}
      </button>}
      {mark.isError && <p className="mobile-inbox-error" role="alert">{t("Events.couldnTMarkEventsAsRead")}</p>}
      {(history || rows.some(row => read.has(row.key))) && <button type="button" className="r-row" onClick={() => { setHistory(!history); setLimit(5); }}>
        {history ? t("DocumentInbox.pending") : t("DocumentInbox.history")}
      </button>}
      {!history && canReview && <button className="r-row" type="button" onClick={() => { close(); mobile.openComposer("file"); }}>
        <span className="op-ico tint-violet"><Glyph name="plus" /></span>{t("DocumentInbox.add")}
      </button>}
    </div>
  </section>;
}
