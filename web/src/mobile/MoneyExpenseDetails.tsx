import "../styles/secondary.css";
import { useLayoutEffect, useRef, useState } from "react";
import type { Expense, ServiceLog, Trip } from "@shared/types";
import { RecordByline } from "../components/RecordByline.tsx";
import { getErrorMessage } from "../lib/api.ts";
import { useCarScope } from "../lib/car-scope.ts";
import { formatExpenseDateRu, todayIso } from "../lib/date.ts";
import { exchangeLabel } from "../lib/exchange.ts";
import { useGarageAccess } from "../lib/garage-access.tsx";
import { t } from "../lib/i18n.ts";
import { formatKopecks, formatLiters, formatOdometerKm, volumeUnit } from "../lib/money.ts";
import { volumeFactor } from "../lib/regional.ts";
import { useAttachmentsQuery, useDeleteExpenseMutation, useExpenseQuery, useServiceLogsQuery } from "../lib/queries.ts";
import { useExpenseTrips } from "../lib/useExpenseTrips.ts";
import { useMobile } from "./context.ts";
import { formatLedgerFlow, isMoneyRefund, moneyCategories, moneyDay, signedMoneyAmount } from "./MoneyData.ts";
import { Glyph, MobileSheet } from "./ui.tsx";
import "./Money.css";
import "./master-detail.css";

interface Props {
  expense: Expense;
  confirmDelete?: boolean;
  mode?: "sheet" | "inline";
  onClose: () => void;
  onBack?: () => void;
  onEdit?: (expense: Expense) => void;
  trip?: Trip;
  onOpenTrip?: (trip: Trip) => void;
}

function LinkedTripButton({ trip, onOpen }: { trip: Trip; onOpen?: (trip: Trip) => void }) {
  const label = `${t("MoneyExpenseDetails.trip")} · ${trip.name}`;
  return onOpen ? <button className="expense-link money-operation-dest" type="button" aria-haspopup="dialog" onClick={() => onOpen(trip)}>
    {label} <Glyph name="chevron-right" className="sm" />
  </button> : <p className="expense-link">{label}</p>;
}

function MoneyTripLinks({ expense, onOpen }: { expense: Expense; onOpen: (trip: Trip) => void }) {
  const { linked } = useExpenseTrips(expense);
  return linked.map(trip => <LinkedTripButton key={trip.id} trip={trip} onOpen={onOpen} />);
}

function MoneyAttachments({ expense }: { expense: Expense }) {
  const { api } = useCarScope();
  const files = useAttachmentsQuery({ expenseId: expense.id }, true);
  return <>
    {files.isError || files.isPaused ? <div className="mobile-empty">
      <p role="alert">{files.error ? getErrorMessage(files.error) : t("MoneyExpenseDetails.attachmentsAreUnavailableOffline")}</p>
      <button type="button" className="mobile-text-button" onClick={() => void files.refetch()}>{t("MoneyExpenseDetails.retry")}</button>
    </div> : files.isPending && <p className="mobile-empty" role="status">{t("MoneyExpenseDetails.loadingAttachments")}</p>}
    {files.data?.items.map(file => file.contentType.startsWith("image/")
      ? <figure className="operation-receipt" key={file.id}><a href={api.attachmentDownloadUrl(file.id)} download
        aria-label={`${t("MoneyExpenseDetails.download")} · ${file.originalName}`}>
        <img src={file.fileUrl} alt={file.originalName} loading="lazy" />
      </a></figure>
      : <a key={file.id} className="compose-document" href={api.attachmentDownloadUrl(file.id)} download>{t("MoneyExpenseDetails.download")} · {file.originalName}</a>)}
  </>;
}

function LinkedExpenseLabel({ id, original }: { id: number; original: boolean }) {
  const { data } = useExpenseQuery(id);
  const { currency } = useCarScope();
  return <>{original ? t("MoneyExpenseDetails.originalExpense") : t("MoneyExpenseDetails.linkedExpense")}
    {data && ` · ${formatExpenseDateRu(data.date, data.datePrecision, Number(todayIso().slice(0, 4)))} · ${formatLedgerFlow(signedMoneyAmount(data), data.ledgerCurrency ?? currency)}`}
  </>;
}

function ExpenseDetail({ expense, confirmDelete, mode = "sheet", onClose, onBack, onEdit, backLabel, opener, trip, onOpenTrip, onOpenExpense }: Props & {
  backLabel: string; opener: HTMLElement | null; onOpenExpense: (id: number) => void;
}) {
  const { isOnline, expenses, sheets, openServiceBook } = useMobile();
  const { canChangeExpense } = useGarageAccess();
  const writable = canChangeExpense(expense);
  const scope = useCarScope();
  const currency = expense.ledgerCurrency ?? scope.currency;
  const deleteExpense = useDeleteExpenseMutation();
  const [confirming, setConfirming] = useState(Boolean(confirmDelete && writable));
  const [error, setError] = useState("");
  const keepRef = useRef<HTMLButtonElement>(null);
  const deleteRef = useRef<HTMLButtonElement>(null);
  const workLinkIds = new Set<number>();
  for (const link of expense.links ?? []) if (link.targetType === "service_log" || link.targetType === "document") workLinkIds.add(link.targetId);
  const logs = useServiceLogsQuery(expense.category === "service" || workLinkIds.size > 0);
  const works = logs.data?.items.filter(log => log.expenseId === expense.id || workLinkIds.has(log.id)) ?? [];
  const hasWorks = Boolean(works.length || workLinkIds.size || expense.links?.some(link => link.targetType === "work_order"));
  const linkedExpenses = new Set<number>();
  if (expense.refundOfExpenseId) linkedExpenses.add(expense.refundOfExpenseId);
  for (const link of expense.links ?? []) if (link.targetType === "expense" && link.targetId !== expense.id) linkedExpenses.add(link.targetId);
  const busy = deleteExpense.isPending;
  const money = (amount: number) => formatKopecks(amount, { currency });
  const amount = formatLedgerFlow(signedMoneyAmount(expense), currency);
  const title = works[0]?.title || moneyCategories[expense.category].label;
  const fuelPrice = expense.category === "fuel" && expense.liters != null && expense.liters > 0 && !isMoneyRefund(expense)
    ? formatKopecks(Math.round(expense.amountKopecks * volumeFactor / expense.liters), { currency, alwaysShowKopecks: true }) + "/" + volumeUnit()
    : null;
  const subtitle = [moneyDay(expense.date, todayIso(), expense.datePrecision),
    isMoneyRefund(expense) && t("ExpenseRow.refund"), expense.liters != null && formatLiters(expense.liters), fuelPrice,
    expense.odometerKm != null && formatOdometerKm(expense.odometerKm)].filter(Boolean).join(" · ");

  const heading = useRef<HTMLHeadingElement>(null);
  useLayoutEffect(() => {
    if (mode === "inline" && opener?.matches(":focus-visible")) heading.current?.focus();
  }, [mode, opener]);

  useLayoutEffect(() => {
    if (confirming) keepRef.current?.focus({ preventScroll: true });
  }, [confirming]);

  function cancelDelete() {
    if (confirmDelete) { onClose(); return; }
    setConfirming(false);
    setError("");
    requestAnimationFrame(() => deleteRef.current?.focus({ preventScroll: true }));
  }

  function showWork(log: ServiceLog) {
    onClose();
    sheets.handleOpenServiceLog(log);
    sheets.rememberSheetOpener(opener);
  }

  async function remove() {
    if (!writable || !isOnline || busy) return;
    setError("");
    try {
      const { tripId, canUndo } = await deleteExpense.mutateAsync(expense);
      if (onBack) onBack();
      else onClose();
      expenses.handleExpenseDeleted({ ...expense, tripId }, canUndo);
    } catch (err) {
      setError(getErrorMessage(err));
    }
  }

  const footer = (writable || onBack) && <div className="money-operation-foot">
    {confirming && writable ? <div className="money-operation-confirm" data-confirm-delete="">
      <strong>{t("MoneyExpenseDetails.deleteTheExpenseForAmount", { amount })}</strong>
      <p>{title} · {formatExpenseDateRu(expense.date, expense.datePrecision, Number(todayIso().slice(0, 4)))}</p>
      {hasWorks && <p>{t("MoneyExpenseDetails.theWorkEntryWillStayInHistory")}</p>}
      {expense.attachmentCount > 0 && <p>{t("MoneyExpenseDetails.attachmentsWillBePermanentlyDeleted")}</p>}
      {error && <p role="alert">{error}</p>}
      {!isOnline && <p role="status">{t("MoneyExpenseDetails.anInternetConnectionIsNeededToDeleteAn")}</p>}
      <div>
        <button type="button" ref={keepRef} className="btn-ghost" disabled={busy} onClick={cancelDelete}>{t("MoneyExpenseDetails.keep")}</button>
        <button type="button" className="btn-ghost text-danger" data-delete-expense="" disabled={busy || !isOnline || !writable} aria-busy={busy || undefined} onClick={() => void remove()}>{busy ? t("MoneyExpenseDetails.deleting") : t("MoneyExpenseDetails.delete")}</button>
      </div>
    </div> : <div className="expense-actions">
      {writable && <button type="button" className="btn-ghost" aria-label={t("MoneyExpenseDetails.editExpense")}
        title={t("MoneyExpenseDetails.editExpense")} data-edit-expense="" onClick={() => {
        if (onEdit) onEdit(expense);
        else onClose();
        expenses.handleOpenEditExpense(expense, opener ?? undefined);
      }}><Glyph name="edit" />{t("MobileExpenseTemplates.edit")}</button>}
      {writable && <button type="button" className="btn-ghost" ref={deleteRef} data-delete-expense=""
        aria-label={t("MoneyExpenseDetails.deleteExpense")} title={t("MoneyExpenseDetails.deleteExpense")}
        onClick={() => setConfirming(true)}><Glyph name="trash" />{t("MoneyExpenseDetails.delete")}</button>}
      {onBack && <button type="button" className="btn-ghost wide" data-trip-back="" onClick={onBack}>{backLabel}</button>}
    </div>}
  </div>;
  const body = <>
    <div className="info-amount">{amount}</div>
    {trip ? <LinkedTripButton trip={trip} onOpen={onOpenTrip} /> : onOpenTrip && expense.tripId !== 0 && <MoneyTripLinks expense={expense} onOpen={onOpenTrip} />}
    {works.map(log => <button type="button" key={log.id} className="expense-link money-operation-dest" aria-haspopup="dialog" onClick={() => showWork(log)}>
      {t("MoneyExpenseDetails.work")} · {log.title} <Glyph name="chevron-right" className="sm" />
    </button>)}
    {hasWorks && !works.length && <button type="button" className="expense-link money-operation-dest" onClick={() => {
      onClose();
      openServiceBook();
    }}>{t("MoneyExpenseDetails.workInTheServiceBook")} <Glyph name="chevron-right" className="sm" /></button>}
    {[...linkedExpenses].map(id => <button key={id} type="button" className="expense-link money-operation-dest" onClick={() => onOpenExpense(id)}>
      <LinkedExpenseLabel id={id} original={id === expense.refundOfExpenseId} /> <Glyph name="chevron-right" className="sm" />
    </button>)}
    <RecordByline author={expense.createdBy} />
    {expense.exchange && <p className="expense-link">{exchangeLabel(expense.exchange, currency)}</p>}
    {expense.comment.trim() && <p className="compose-details">{expense.comment}</p>}
    {expense.refundReason?.trim() && <p className="compose-details">{expense.refundReason}</p>}
    {!!expense.lineItems?.length && <ul className="money-items">{expense.lineItems.map((item, index) => <li key={index}>
      <span>{item.name}{item.quantity !== 1 ? ` × ${item.quantity}` : ""}</span><b>{money(item.amountKopecks)}</b>
    </li>)}</ul>}
    {expense.attachmentCount > 0 && <MoneyAttachments expense={expense} />}
  </>;
  if (mode === "inline") return <aside id="journal-operation-details" className="master-detail-pane" aria-label={t("Journal.operationDetails")}
    onKeyDown={event => {
      if (event.key === "Escape" && !busy) {
        event.stopPropagation();
        if (confirming) cancelDelete();
        else onClose();
      }
    }}>
    <header className="master-detail-head">
      <div className="master-detail-titles">
        <h2 ref={heading} tabIndex={-1}>{title}</h2>
        {subtitle && <p>{subtitle}</p>}
      </div>
      <button type="button" className="master-detail-close" onClick={confirming ? cancelDelete : onClose} disabled={busy} aria-label={t("ui.close")}>
        <Glyph name="xmark" className="sm" />
      </button>
    </header>
    <div className="master-detail-body">{body}</div>
    {footer && <footer className="master-detail-foot">{footer}</footer>}
  </aside>;
  return <MobileSheet title={title} sub={subtitle} sharedHeaderKey="expense-detail" footerClassName="stack" onClose={confirming ? cancelDelete : onClose} busy={busy} footer={footer}>
    {body}
  </MobileSheet>;
}

export function MoneyExpenseDetails({ expense, confirmDelete, mode = "sheet", onClose, onBack, onEdit, trip, onOpenTrip }: Props) {
  const [path, setPath] = useState<number[]>([]);
  const [pathExpenseId, setPathExpenseId] = useState(expense.id);
  if (pathExpenseId !== expense.id) {
    setPathExpenseId(expense.id);
    setPath([]);
  }
  const [opener] = useState(() => document.activeElement instanceof HTMLElement ? document.activeElement : null);
  const id = path.at(-1) ?? null;
  const linked = useExpenseQuery(id);
  const goUp = () => setPath(current => current.slice(0, -1));
  const backLabel = id == null ? t("MoneyExpenseDetails.backToTrip") : t("MoneyExpenseDetails.backToExpense");
  const operation = id == null ? expense : linked.data;
  if (!operation) {
    const loading = linked.isError || linked.isPaused ? <div className="mobile-empty">
      <p role="alert">{linked.error ? getErrorMessage(linked.error) : t("MoneyExpenseDetails.thisExpenseIsUnavailableOffline")}</p>
      <button type="button" className="mobile-text-button" disabled={linked.isFetching} aria-busy={linked.isFetching || undefined} onClick={() => void linked.refetch()}>{t("MoneyExpenseDetails.retry")}</button>
    </div> : <p className="mobile-empty" role="status">{t("MoneyExpenseDetails.loadingExpense")}</p>;
    const footer = <div className="money-operation-foot"><div className="expense-actions">
      <button type="button" className="btn-ghost wide" onClick={goUp}>{backLabel}</button>
    </div></div>;
    if (mode === "inline") return <aside id="journal-operation-details" className="master-detail-pane" aria-label={t("MoneyExpenseDetails.linkedExpense")}>
      <header className="master-detail-head">
        <div className="master-detail-titles"><h2>{t("MoneyExpenseDetails.linkedExpense")}</h2></div>
        <button type="button" className="master-detail-close" onClick={goUp} aria-label={t("ui.close")}>
          <Glyph name="xmark" className="sm" />
        </button>
      </header>
      <div className="master-detail-body">{loading}</div>
      <footer className="master-detail-foot">{footer}</footer>
    </aside>;
    return <MobileSheet title={t("MoneyExpenseDetails.linkedExpense")} onClose={goUp}
      footer={<button type="button" className="btn-ghost wide" onClick={goUp}>{backLabel}</button>}>
      {loading}
    </MobileSheet>;
  }

  return <ExpenseDetail key={operation.id} expense={operation} mode={mode} opener={opener} onClose={onClose} onEdit={onEdit ?? onClose}
    confirmDelete={id == null && confirmDelete}
    onBack={id == null ? onBack : goUp} backLabel={backLabel} trip={id == null ? trip : undefined} onOpenTrip={onOpenTrip}
    onOpenExpense={target => {
      if (target === expense.id) setPath([]);
      else setPath(current => current.includes(target) ? current.slice(0, current.indexOf(target) + 1) : [...current, target]);
    }} />;
}
