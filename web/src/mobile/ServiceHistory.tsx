import type { ReactNode } from "react";
import type { ServiceMapLog } from "@shared/types";
import { useCarScope } from "../lib/car-scope.ts";
import { useGarageAccess } from "../lib/garage-access.tsx";
import { t } from "../lib/i18n.ts";
import { formatKopecks } from "../lib/money.ts";
import { resolveOnboardingRole } from "../lib/onboarding.ts";
import { useAttachmentsQuery, useExpenseQuery, type useServiceMapQuery } from "../lib/queries.ts";
import { useMobile } from "./context.ts";
import { resolveServiceEmptyActions, resolveServiceEmptyState } from "./empty-states.ts";
import { MobileSheet } from "./MobileSheet.tsx";
import { serviceDay, serviceKm } from "./ServiceData.ts";
import { Glyph } from "./ui.tsx";

export function ServiceStatus({ pending, error, offline, retry }: {
  pending: boolean;
  error: boolean;
  offline?: boolean;
  retry: () => void;
}) {
  if (error) return <p className="mobile-empty" role="status">
    {t("Service.couldNotLoadData")} {" "}
    <button type="button" className="link" onClick={retry}>{t("Service.retry")}</button>
  </p>;
  if (offline) return <p className="mobile-empty" role="status">{t("Service.offlineUnavailable")}</p>;
  if (pending) return <p className="mobile-empty" role="status">{t("Service.loading")}</p>;
  return null;
}

function Row({ title, meta, right, warn, soft, tint, icon, onOpen, selected }: {
  title: string;
  meta: ReactNode;
  right: ReactNode;
  warn?: boolean;
  soft?: boolean;
  tint: string;
  icon: string;
  onOpen?: (row: HTMLButtonElement) => void;
  selected?: boolean;
}) {
  const content = <>
    <span className={`op-ico tint-${tint}`}><Glyph name={icon} /></span>
    <div className="r-main"><div className="r-title">{title}</div><div className="r-meta">{meta}</div></div>
    <span className={`r-val${warn ? " warn" : soft ? " soft" : ""}`}>{right}</span>
    {onOpen && <Glyph name="chevron-right" className="sm chev" />}
  </>;
  return onOpen ? <button className={`r-row${selected ? " is-selected" : ""}`} type="button"
    aria-current={selected ? "true" : undefined} onClick={event => onOpen(event.currentTarget)}>{content}</button>
    : <div className="r-row">{content}</div>;
}

export const emptyStateClass = "plan-empty mt-3 grid justify-items-center gap-4 rounded-(--r-card) bg-(--panel-soft) px-4 py-[clamp(32px,7dvh,52px)] text-center text-secondary";

export const emptyHintClass = "plan-empty-hint max-w-[34rem] text-balance! text-caption leading-[1.45] text-secondary";

export function WorkHistory({ logs, onOpen, onRecordWork, selectedId }: {
  logs: ReturnType<typeof useServiceMapQuery>;
  onOpen: (log: ServiceMapLog, row: HTMLButtonElement) => void;
  onRecordWork: () => void;
  selectedId?: number;
}) {
  const { currency } = useCarScope();
  const { manageCar, editor, canAssignMaintenance } = useGarageAccess();
  const { isOnline, isArchived, openLastOrder, openEstimate, sheets } = useMobile();
  const rows = logs.data?.logs ?? [];
  const role = resolveOnboardingRole({ manageCar, editor, readOnly: !canAssignMaintenance, archived: isArchived });
  const emptyState = resolveServiceEmptyState({
    hasData: logs.data !== undefined,
    isPending: logs.isPending,
    isError: logs.isError,
    isPaused: logs.isPaused,
    isOnline,
    canWrite: role !== "guest",
  });
  const emptyActions = resolveServiceEmptyActions({ role, isOnline });
  return <section className="auto-section">
    <div className="auto-section-title">
      <h2>{t("Service.workHistory")}</h2>
      <button type="button" className="link inline-flex items-center gap-1 min-h-tap" onClick={event => sheets.handleOpenServiceBook(event.currentTarget, "service")}>
        {t("ServiceBook.serviceBook")} <Glyph name="chevron-right" className="sm" />
      </button>
    </div>
    {rows.length ? <div className="r-list mobile-flat-list service-rows">{rows.map(log => {
      const paid = !!log.amountKopecks;
      return <Row key={log.id} title={log.title} tint={log.kind === "repair" ? "amber" : "teal"} icon="wrench"
        meta={<>
          {log.comment && log.comment !== log.title && <span className="service-work-description line-clamp-2 wrap-anywhere">{log.comment}</span>}
          {[serviceDay(log.doneDate), log.odometerKm ? serviceKm(log.odometerKm) : ""].filter(Boolean).join(" · ")}
        </>}
        right={paid ? <span className="mobile-service-money whitespace-nowrap tabular-nums">{formatKopecks(log.amountKopecks!, { currency })}</span> : t("Service.noExpense")}
        soft={!paid} selected={selectedId === log.id} onOpen={row => onOpen(log, row)} />;
    })}</div>
      : emptyState === "error" || emptyState === "loading" || emptyState === "offline_unavailable"
        ? <ServiceStatus pending={emptyState === "loading"} error={emptyState === "error"} offline={emptyState === "offline_unavailable"} retry={() => void logs.refetch()} />
      : <div className={emptyStateClass} role={emptyState !== "actionable" ? "status" : undefined}>
        <div aria-hidden="true"><Glyph name="history" /></div>
        <p>{t("Service.noCompletedWorkYet")}</p>
        {emptyState !== "actionable" && <p className={emptyHintClass}>
          {emptyState === "readonly" ? t("Service.historyReadOnlyHint")
            : t("Service.historyOfflineHint")}
        </p>}
        {emptyState === "actionable" && <div className="plan-empty-actions flex flex-wrap justify-center gap-2 history-actions">
          {emptyActions.canRecordWork && <button type="button" className="btn-primary" onClick={onRecordWork}>{t("Service.recordWork")}</button>}
          {emptyActions.canUploadWorkOrder && openLastOrder && <button type="button" className="btn-ghost" onClick={openLastOrder}>{t("Service.uploadWorkOrder")}</button>}
        </div>}
        {emptyState === "actionable" && emptyActions.canCheckEstimate && openEstimate &&
          <button type="button" className="service-estimate-link" onClick={openEstimate}>{t("Service.checkEstimate")}</button>}
      </div>}
  </section>;
}

export function ServiceMedia({ name, mime, url }: { name: string; mime: string; url: string }) {
  return mime.startsWith("image/") ? <figure className="operation-receipt"><img src={url} alt={name} /></figure>
    : <a className="compose-document" href={url} download={name}>{t("Service.download")} · {name}</a>;
}

export function WorkDetail({ log, onClose, mode = "sheet" }: { log: ServiceMapLog; onClose: () => void; mode?: "sheet" | "inline" }) {
  const { api, currency } = useCarScope();
  const { forms, sheets } = useMobile();
  const expenseId = log.expenseId ?? log.receipt?.expenseId ?? null;
  const expense = useExpenseQuery(expenseId);
  const workFiles = useAttachmentsQuery({ serviceLogId: log.id }, log.attachmentCount > 0);
  const paymentFiles = useAttachmentsQuery(expenseId ? { expenseId } : null, (expense.data?.attachmentCount ?? 0) > 0);
  const files = [...(workFiles.data?.items ?? []), ...(paymentFiles.data?.items ?? [])];
  const paymentText = expense.data?.comment;
  const otherText = paymentText && paymentText !== log.title && paymentText !== log.comment && paymentText !== `${log.title} · ${log.comment}`;
  const body = <>
    {log.amountKopecks != null && <div className="info-amount">{formatKopecks(log.amountKopecks, { currency })}</div>}
    {log.odometerKm ? <p className="expense-link">{t("Service.odometer")} · {serviceKm(log.odometerKm)}</p> : null}
    <button type="button" className="btn-ghost wide" aria-haspopup="dialog" onClick={() => {
      if (mode === "sheet") onClose();
      sheets.handleOpenServiceLog(log);
    }}>{t("Service.warrantyAndDocuments")}</button>
    {log.comment && <p className="compose-details">{log.comment}</p>}
    {otherText && <p className="compose-details">{paymentText}</p>}
    {files.map(file => <ServiceMedia key={file.id} name={file.originalName} mime={file.contentType} url={file.fileUrl} />)}
    {log.sharedAttachmentId != null && <a className="compose-document" href={api.attachmentDownloadUrl(log.sharedAttachmentId)} download>
      {t("Service.downloadTheCombinedWorkOrder")}
    </a>}
    {(workFiles.isError || paymentFiles.isError || expense.isError) && <ServiceStatus pending={false} error retry={() => {
      if (workFiles.isError) void workFiles.refetch();
      if (paymentFiles.isError) void paymentFiles.refetch();
      if (expense.isError) void expense.refetch();
    }} />}
  </>;
  const footer = expenseId && expense.data ? <button className="btn-ghost wide" type="button" onClick={() => {
    onClose();
    forms.serviceControls.onOpenReceipt(expenseId);
  }}>{t("Service.openExpense")}</button> : undefined;
  if (mode === "inline") return <aside className="master-detail-pane" aria-label={t("Service.workDetails")}>
    <header className="master-detail-head">
      <div className="master-detail-titles">
        <h2>{log.title}</h2>
        <p>{serviceDay(log.doneDate)}</p>
      </div>
      <button type="button" className="master-detail-close" onClick={onClose} aria-label={t("ui.close")}>
        <Glyph name="xmark" className="sm" />
      </button>
    </header>
    <div className="master-detail-body">{body}</div>
    {footer && <footer className="master-detail-foot">{footer}</footer>}
  </aside>;
  return <MobileSheet title={log.title} sub={serviceDay(log.doneDate)} onClose={onClose} footer={footer}>
    {body}
  </MobileSheet>;
}
