import "../styles/records.css";
import "../styles/secondary.css";
import { t } from "../lib/i18n.ts";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useMutation } from "@tanstack/react-query";
import type { BankBatch, BankCategorizeRequest, BankResult } from "@shared/types";
import { getErrorMessage, isRetryableWriteError } from "../lib/api.ts";
import {
  bankNames, prepareReview, readBankFile, reconciliationForMonth, statementRange, summarizeSelection, type BankReview,
} from "../lib/bank-review.ts";
import { parseBankNotice } from "../lib/bank-notice.ts";
import type { BankStatement } from "../lib/bank-types.ts";
import { useCarScope } from "../lib/car-scope.ts";
import { useOfflineQueue } from "../lib/offline-queue-context.tsx";
import { formatDateRu, formatMonthRu, todayIso } from "../lib/date.ts";
import { generateIdempotencyKey } from "../lib/draft.ts";
import { formatKopecks } from "../lib/money.ts";
import { useAssistantStatusQuery, useBankHistoryQuery, useBankImportMutation, useUndoBankImportMutation, type BankImportRequest } from "../lib/queries.ts";
import { syncTelegramBackButton } from "../lib/telegram.ts";
import { BankReviewList } from "./BankReviewList.tsx";
import { AlertDialog } from "../ui/AlertDialog.tsx";
import { Sheet } from "../ui/Sheet.tsx";
import "./BankImportSheet.css";

interface Props {
  carName: string;
  initialMonth?: string;
  tgReadyTick: number;
  onImported: (month: string) => void;
  onOpenExpenses: () => void;
  onClose: () => void;
}

function importSummary(batch: BankBatch, skipped = 0) {
  return [
    batch.imported && t("BankImportSheet.newExpensesImported", { imported: batch.imported }),
    batch.linked && t("BankImportSheet.linkedToLogLinked", { linked: batch.linked }),
    skipped && t("BankImportSheet.alreadyRecordedSkipped", { skipped: skipped }),
  ].filter(Boolean).join("  /  ");
}

function UndoImport({ batch, onUndo, skipped }: { batch: BankBatch; onUndo: () => void; skipped?: number }) {
  const [confirm, setConfirm] = useState(false);
  const date = formatDateRu(todayIso(new Date(batch.createdAt)), 0);
  const markOnly = !batch.imported && !batch.linked;
  return (
    <div className="bank-card">
      <strong>{batch.reconciledMonth
        ? t("BankImportSheet.formatmonthruReconciledWithStatementDatedDate", { formatMonthRu: formatMonthRu(batch.reconciledMonth), date: date })
        : t("BankImportSheet.importedOnDate", { date: date })}</strong>
      {!markOnly && <p role="status">{importSummary(batch, skipped)}</p>}
      {confirm ? <>
        {markOnly ? <p>{t("BankImportSheet.markAsUnreconciledAllEntriesWillRemainIn")}</p> : (
          <p>{t("BankImportSheet.undoImport")}{batch.reconciledMonth && t("BankImportSheet.andMarkAsUnreconciled")}{t("BankImportSheet.thisRemovesNewExpensesAndLinksExistingEntries")}</p>
        )}
        <div className="bank-actions flex items-center justify-between gap-2.5">
          <button className="sheet-nav-btn" onClick={() => setConfirm(false)}>{t("BankImportSheet.keep")}</button>
          <button className="sheet-nav-btn bank-danger" onClick={onUndo}>{markOnly ? t("BankImportSheet.removeMark") : t("BankImportSheet.undoImport")}</button>
        </div>
      </> : <button className="sheet-nav-btn" onClick={() => setConfirm(true)}>
        {markOnly ? t("BankImportSheet.undoReconciliation") : t("BankImportSheet.undoLastImport")}
      </button>}
    </div>
  );
}

export default function BankImportSheet(props: Props) {
  const { currency } = useCarScope();
  if (currency === "RUB") return <RubleBankImportSheet {...props} />;
  return (
    <Sheet open onClose={props.onClose} title={t("BankImportSheet.bankStatement")}
      leftAction={<button className="sheet-nav-btn left" onClick={props.onClose}>{t("BankImportSheet.close")}</button>}>
      <p role="status">{t("BankImportSheet.bankStatementsAndNotificationsCanOnlyBeImported")}</p>
    </Sheet>
  );
}

function RubleBankImportSheet({ carName, initialMonth, tgReadyTick, onImported, onOpenExpenses, onClose }: Props) {
  const { isOnline } = useOfflineQueue();
  const { api } = useCarScope();
  const history = useBankHistoryQuery();
  const aiStatus = useAssistantStatusQuery(true);
  const categorize = useMutation({
    networkMode: "always",
    mutationFn: (items: BankCategorizeRequest["items"]) => api.categorizeBankAI({ consent: true, items }),
  });
  const [categorized, setCategorized] = useState<Set<number>>(() => new Set());
  const [categoryNotice, setCategoryNotice] = useState("");
  const save = useBankImportMutation();
  const undo = useUndoBankImportMutation();
  const [confirmed, setConfirmed] = useState(false);
  const [reviewDirty, setReviewDirty] = useState(false);
  const [leaveTo, setLeaveTo] = useState<"back" | "close" | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [noticeError, setNoticeError] = useState<{ message: string; invalid: boolean }>();
  const [review, setReview] = useState<BankReview | null>(null);
  const [month, setMonth] = useState("");
  const [result, setResult] = useState<BankResult | null>(null);
  const [retry, setRetry] = useState<BankImportRequest | null>(null);
  const controller = useRef<AbortController | null>(null);
  const picker = useRef<HTMLInputElement>(null);
  const noticeInput = useRef<HTMLTextAreaElement>(null);
  const busy = save.isPending || undo.isPending || categorize.isPending;
  const rows = useMemo(
    () => review?.rows.filter((r) => r.candidate.row.date.startsWith(month)) ?? [],
    [review, month],
  );
  const unknownMerchants = useMemo(
    () => rows.filter(({ candidate, category, merchant, index }) =>
      (candidate.state === "other" || candidate.state === "review") && !candidate.existing &&
      !candidate.category && !category && merchant && merchant !== t("BankImportSheet.untitled") && !categorized.has(index)),
    [rows, categorized],
  );
  const selection = useMemo(
    () => (review ? summarizeSelection(review.bank, rows) : { items: [], amount: 0, linked: 0, error: "" }),
    [review, rows],
  );
  const reconciliation = useMemo(
    () => (review && !selection.error ? reconciliationForMonth(review, month, selection.items) : undefined),
    [review, month, selection],
  );
  const reconcile = confirmed && !!reconciliation;
  const last = history.data?.last;
  const batch = result
    ? (result.batch.imported || result.batch.linked || result.batch.reconciledMonth ? result.batch : null)
    : (!initialMonth || last?.reconciledMonth === initialMonth ? last : null);

  const reviewing = review !== null;
  const discardReview = useCallback(() => {
    setReview(null);
    setRetry(null);
    setConfirmed(false);
    setError("");
    setMonth("");
    setReviewDirty(false);
  }, []);
  const back = useCallback(() => {
    if (busy) return;
    if (reviewing && reviewDirty) return setLeaveTo("back");
    if (!reviewing) return onClose();
    discardReview();
  }, [busy, discardReview, onClose, reviewing, reviewDirty]);
  const requestClose = useCallback(() => {
    if (busy) return;
    if (reviewing && reviewDirty) return setLeaveTo("close");
    discardReview();
    onClose();
  }, [busy, discardReview, onClose, reviewing, reviewDirty]);

  useEffect(() => syncTelegramBackButton(true, back), [back, tgReadyTick]);
  useEffect(() => {
    if (!leaveTo) return;
    return syncTelegramBackButton(true, () => setLeaveTo(null), 2);
  }, [leaveTo]);
  useEffect(() => () => controller.current?.abort(), []);
  useEffect(() => {
    if (noticeError && !loading) noticeInput.current?.focus();
  }, [noticeError, loading]);

  function confirmLeave() {
    const intent = leaveTo;
    setLeaveTo(null);
    discardReview();
    if (intent === "close") onClose();
  }

  async function preview(source: "file" | "notice", read: () => BankStatement | Promise<BankStatement>) {
    if (!isOnline || navigator.onLine === false) return;
    controller.current?.abort();
    const { signal } = controller.current = new AbortController();
    setError("");
    setNoticeError(undefined);
    setLoading(true);
    let local = true;
    try {
      const statement = await read();
      const range = statementRange(statement, initialMonth);
      local = false;
      if (signal.aborted) return;
      const ledger = await api.bankHistory(signal, range);
      const next = await prepareReview(statement, ledger, initialMonth);
      if (signal.aborted) return;
      setMonth(next.months.length === 1 ? next.months[0]! : "");
      setCategorized(new Set());
      setCategoryNotice("");
      setReviewDirty(false);
      if (noticeInput.current) noticeInput.current.value = "";
      setReview(next);
    } catch (err) {
      if (signal.aborted) return;
      if (source === "notice") {
        setNoticeError({ invalid: local, message: local ? t("bank-notice.couldNotIdentifyOnePurchasePasteANotification") : getErrorMessage(err) });
      } else {
        setError(!local ? getErrorMessage(err) : err instanceof Error && err.name === "Error" && err.message
          ? err.message : t("BankImportSheet.couldNotOpenTheFileCheckTheStatement"));
      }
    } finally {
      if (!signal.aborted) setLoading(false);
    }
  }

  function suggestCategories() {
    const items = unknownMerchants.slice(0, 40).map(({ index, merchant, candidate }) => ({
      index, merchant, amountKopecks: candidate.row.amountKopecks,
    }));
    setError("");
    setCategoryNotice("");
    categorize.mutate(items, {
      onSuccess: ({ items: suggestions }) => {
        const categories = new Map(suggestions.filter((item) => item.isAuto).map((item) => [item.index, item.category]));
        setReview((current) => current && {
          ...current,
          rows: current.rows.map((row) => {
            const category = categories.get(row.index);
            return category ? {
              ...row, category,
              candidate: {
                ...row.candidate,
                state: "review",
                reason: row.candidate.reason
                  ? t("BankImportSheet.reasonAISuggestedThisCategory", { reason: row.candidate.reason })
                  : t("BankImportSheet.aiSuggestedThisCategoryCheckItBeforeSaving"),
              },
            } : row;
          }),
        });
        setCategorized((current) => new Set([...current, ...items.map((item) => item.index)]));
        if (categories.size) setReviewDirty(true);
        setConfirmed(false);
        setCategoryNotice(categories.size ? t("BankImportSheet.categoriesSuggestedSize", { size: categories.size }) : t("BankImportSheet.aiFoundNoVehiclePurchasesInThisGroup"));
      },
      onError: (err) => setError(getErrorMessage(err)),
    });
  }

  function commit() {
    const request = retry ?? {
      items: selection.items, idempotencyKey: generateIdempotencyKey(),
      reconciliation: reconcile ? reconciliation : undefined,
    };
    setError("");
    save.mutate(request, {
      onSuccess: (data) => {
        setRetry(null);
        setReview(null);
        setReviewDirty(false);
        setLeaveTo(null);
        setResult(data);
        const latest = data.batch.reconciledMonth ?? request.items.map((item) => item.date.slice(0, 7)).sort().at(-1);
        if (latest) onImported(latest);
      },
      onError: (err) => {
        const uncertain = isRetryableWriteError(err);
        setRetry(uncertain ? request : null);
        if (uncertain) setReviewDirty(true);
        setError(getErrorMessage(err));
      },
    });
  }

  const done = result || undo.isSuccess;
  const saveLabel = retry ? t("BankImportSheet.retrySaving")
    : selection.amount > 0 ? t("BankImportSheet.add") + formatKopecks(selection.amount)
    : selection.linked ? t("BankImportSheet.linkToLog")
    : reconcile ? t("BankImportSheet.reconcileMonth") : t("BankImportSheet.selectPurchases");

  return (
    <Sheet open formLayout focusOnOpen dismissDisabled={busy} onClose={requestClose}
      title={review ? t("BankImportSheet.reconciliation") : done ? t("BankImportSheet.done") : initialMonth ? t("BankImportSheet.reconcileMonth") : t("BankImportSheet.bankStatement")}
      leftAction={<button className="sheet-nav-btn left" disabled={busy} onClick={back}>{review ? t("BankImportSheet.back") : t("BankImportSheet.close")}</button>}
      bottomAction={<>
        {!isOnline && <p role="status" className="sheet-section-note">{t("R5Capture.bankOffline")}</p>}
        {(error || selection.error) && <div role="alert" className="sheet-error-box">{error || selection.error}</div>}
        {loading ? <div role="status">{t("BankImportSheet.readingTransactionsAndCheckingYourLog")}</div>
          : done ? <button className="sheet-primary-btn" disabled={busy} onClick={onOpenExpenses}>{t("BankImportSheet.backToExpenses")}</button>
          : review ? <>
            {selection.items.length > 0 && <small className="bank-tally mb-2 text-center" aria-live="polite">
              {selection.items.length > selection.linked && t("BankImportSheet.newExpensesValue", { value: selection.items.length - selection.linked })}
              {selection.linked > 0 && t("BankImportSheet.linkToLogLinked", { linked: selection.linked })}
            </small>}
            <button className="sheet-primary-btn" disabled={!isOnline || busy || !!selection.error || (!selection.items.length && !reconcile)} onClick={commit}>
              {save.isPending ? t("BankImportSheet.saving") : saveLabel}
            </button>
          </> : <button className="sheet-primary-btn" disabled={!isOnline || busy} onClick={() => picker.current?.click()}>{t("BankImportSheet.chooseStatement")}</button>}
      </>}>
      <fieldset className="bank-form grid grid-cols-1 min-w-0 gap-3.5 m-0 p-0 border-0 text-content wrap-anywhere" disabled={!isOnline || busy || loading || !!retry} key={review ? "review" : done ? "done" : "start"}>
        <strong className="bank-car text-center">{carName}{initialMonth && !review && !done && " · " + formatMonthRu(initialMonth)}</strong>
        {undo.isSuccess ? <p role="status">{undo.variables.imported || undo.variables.linked
          ? t("BankImportSheet.importUndoneYourLogHasBeenUpdated") : t("BankImportSheet.monthMarkedAsUnreconciledEntriesUnchanged")}</p>
          : result ? (batch ? null : <p role="status">{t("BankImportSheet.allSelectedTransactionsAreAlreadyInYourLog")}</p>)
          : review ? (
            <>
              <div className="bank-period flex items-center justify-between gap-2.5">
                <strong>{bankNames[review.bank]}</strong>
                {review.months.length > 1 ? (
                  <select aria-label={t("BankImportSheet.importPeriod")} value={month} onChange={(e) => {
                    setMonth(e.target.value);
                    setConfirmed(false);
                    setError("");
                  }}>
                    <option value="">{t("BankImportSheet.allDates")}</option>
                    {review.months.map((m) => <option key={m} value={m}>{formatMonthRu(m)}</option>)}
                  </select>
                ) : <span>{formatMonthRu(review.months[0]!)}</span>}
              </div>
              <small>{t("BankImportSheet.onlySelectedPurchasesWithinThisPeriodWillBe")}
                {review.skipped > 0 && t("BankImportSheet.skippedRows") + review.skipped + "."}</small>
              {review.warnings.map((warning) => <small key={warning}>{warning}</small>)}
              {aiStatus.data?.ownerDraftsAvailable && (unknownMerchants.length > 0 || categorize.isPending) && (
                <div className="bank-card">
                  <small>{t("BankImportSheet.merchantNamesAndAmountsForUpTo40")}</small>
                  <button type="button" className="sheet-nav-btn" onClick={suggestCategories}>
                    {categorize.isPending ? t("BankImportSheet.checkingPurchases") : t("BankImportSheet.categorizeUnknownPurchasesWithAI")}
                  </button>
                </div>
              )}
              {categoryNotice && <small role="status">{categoryNotice}</small>}
              <BankReviewList key={month} rows={rows}
                remaining={review.remaining.filter((entry) => entry.date.startsWith(month))}
                change={(changed, patch) => {
                  const next = review.rows.slice();
                  for (const row of changed) next[row.index] = { ...row, ...patch };
                  setReview({ ...review, rows: next });
                  setReviewDirty(true);
                  setConfirmed(false);
                  setError("");
                }} />
              {reconciliation && (
                <label className="bank-remember bank-reconcile">
                  <input type="checkbox" checked={confirmed} onChange={(e) => {
                    setConfirmed(e.target.checked);
                    setReviewDirty(true);
                  }} />
                  <span>{t("BankImportSheet.markMonthAsReconciled")}
                    <small>{t("BankImportSheet.allVehicleExpensesFor")} {formatMonthRu(month).toLowerCase()} {t("BankImportSheet.areRecorded")}</small>
                  </span>
                </label>
              )}
              {!month && <small>{t("BankImportSheet.selectASingleMonthToMarkItAs")}</small>}
            </>
          ) : (
            <>
              <input ref={picker} type="file" hidden aria-label={t("BankImportSheet.bankStatement2")} accept=".csv,.pdf,.xlsx"
                onChange={(e) => {
                  const file = e.target.files?.[0];
                  e.target.value = "";
                  if (file) void preview("file", () => readBankFile(file));
                }} />
              <div className="bank-card bank-formats">
                <div><strong>{t("BankImportSheet.sber")}</strong><small>{t("BankImportSheet.debitCardAccountStatement")}</small><b>PDF</b></div>
                <div><strong>{t("BankImportSheet.tBankAlfaBankVTBRaiffeisen")}</strong><small>{t("BankImportSheet.transactionHistory")}</small><b>{t("BankImportSheet.spreadsheet")}</b></div>
                <div><strong>{t("BankImportSheet.ozonBank")}</strong><small>{t("BankImportSheet.cashFlowStatement")}</small><b>PDF</b></div>
                <div><strong>{t("BankImportSheet.yandexPay")}</strong><small>{t("BankImportSheet.contractStatement")}</small><b>PDF</b></div>
              </div>
              <small>{t("BankImportSheet.downloadAFullMonthSStatementAsA")}</small>
              {!initialMonth && <div className="bank-card bank-notice-input grid justify-items-start gap-2">
                <label htmlFor="bank-notice">{t("BankImportSheet.purchaseNotification")}</label>
                <textarea id="bank-notice" ref={noticeInput} rows={3} maxLength={1024} autoComplete="off" spellCheck={false}
                  aria-invalid={noticeError?.invalid || undefined} aria-describedby={noticeError ? "bank-notice-error" : undefined}
                  onChange={() => setNoticeError(undefined)} />
                {noticeError && <p id="bank-notice-error" className="text-danger" role="alert">{noticeError.message}</p>}
                <button type="button" className="sheet-nav-btn" onClick={() => {
                  const input = noticeInput.current;
                  if (!input) return;
                  void preview("notice", () => parseBankNotice(input.value));
                }}>{t("BankImportSheet.readNotification")}</button>
              </div>}
              <div className="bank-privacy">{t("BankImportSheet.theFileStaysOnThisDeviceReviewPurchases")}</div>
            </>
          )}
        {!review && !undo.isSuccess && batch && (
          <UndoImport key={batch.id} batch={batch} skipped={result?.skipped} onUndo={() => {
            setError("");
            undo.mutate(batch, { onError: (err) => setError(getErrorMessage(err)) });
          }} />
        )}
      </fieldset>
      {leaveTo && <AlertDialog
        title={t("BankImportSheet.leaveReviewConfirm")}
        cancelLabel={t("BankImportSheet.keepReviewing")}
        confirmLabel={t("BankImportSheet.leaveReview")}
        onCancel={() => setLeaveTo(null)}
        onConfirm={confirmLeave} />}
    </Sheet>
  );
}
