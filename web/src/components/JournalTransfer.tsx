import { useEffect, useRef, useState } from "react";
import type { CsvConfirmation, CsvPreviewResponse, CsvValues } from "@shared/types";
import { ApiError, getErrorMessage, isRetryableWriteError } from "../lib/api.ts";
import { useCarScope } from "../lib/car-scope.ts";
import { getCategoryMeta } from "../lib/categories.ts";
import { csvSelection, retainedCsvDecisions } from "../lib/csv-review.ts";
import { useGarageAccess } from "../lib/garage-access.tsx";
import { locale, t } from "../lib/i18n.ts";
import { checkPreview, openJournal, packJournal, TransferError, type JournalPayload } from "../lib/journal-transfer.ts";
import { formatKopecks } from "../lib/money.ts";
import { useOfflineQueue } from "../lib/offline-queue-context.tsx";
import { useImportExpensesCsvMutation } from "../lib/queries.ts";
import "./JournalTransfer.css";

function explain(error: unknown) {
  if (!(error instanceof TransferError)) return getErrorMessage(error);
  switch (error.reason) {
    case "secure": return t("JournalTransfer.openCheckInOverHTTPSOrLocalhostTo");
    case "size": return t("JournalTransfer.limitOf10000Entries8MiBJSON");
    case "currency": return t("JournalTransfer.theAccountingCurrenciesMustMatchNoConversionIs");
    case "checksum": return t("JournalTransfer.checksumMismatchDownloadTheJournalAgain");
    case "format": return t("JournalTransfer.chooseANonemptyCheckInV1JournalWithout");
    case "preview": return t("JournalTransfer.theServerCouldNotValidateTheJournalNo");
  }
}

function Scope({ payload }: { payload: JournalPayload }) {
  const { omitted } = payload;
  return <div className="journal-transfer-scope">
    <strong>{t("JournalTransfer.expensesInFile")} · {payload.entries.length} · {payload.currency}</strong>
    <p>{t("JournalTransfer.otherOrUnknownAuthorsExcluded")} · {omitted.otherAuthors}</p>
    <p>{t("JournalTransfer.refundsAndAffectedPurchasesExcluded")} · {omitted.refundRows}</p>
    <p>{t("JournalTransfer.attachmentsLinksAndBankIDsOmitted")} · {omitted.attachments} / {omitted.links} / {omitted.externalIds}</p>
  </div>;
}

const measurement = new Intl.NumberFormat(locale, { maximumFractionDigits: 3 });
const tankLabels = {
  full: "CsvPreview.fullTank",
  partial: "CsvPreview.partialTank",
  unknown: "JournalTransfer.unknownTank",
} as const;
const differenceLabels = {
  exchange: "JournalTransfer.exchangeDiffers",
  lineItems: "JournalTransfer.lineItemsDiffer",
  metadata: "JournalTransfer.metadataDiffers",
} as const;

function matchDetails(values: CsvValues, other: CsvValues) {
  const details = [getCategoryMeta(values.category).label];
  if (values.comment) details.push(values.comment);
  if ((values.subcategory ?? "") !== (other.subcategory ?? "")) {
    details.push(t("JournalTransfer.subcategoryValue", { value: values.subcategory || "—" }));
  }
  if (values.odometerKm !== other.odometerKm) {
    details.push(values.odometerKm == null ? t("JournalTransfer.noOdometer")
      : `${measurement.format(values.odometerKm)} ${t("money.km")}`);
  }
  if (values.litersMl !== other.litersMl) {
    details.push(values.litersMl == null ? t("JournalTransfer.noVolume")
      : `${measurement.format(values.litersMl / 1000)} ${t("money.l")}`);
  }
  if ((values.datePrecision ?? "day") !== (other.datePrecision ?? "day")) {
    details.push(t(values.datePrecision === "month" ? "JournalTransfer.monthOnly" : "JournalTransfer.exactDate"));
  }
  if (values.tankStatus !== other.tankStatus && values.category === "fuel") {
    details.push(t(tankLabels[values.tankStatus ?? (values.isFullTank ? "full" : "partial")]));
  }
  if (values.missedPrevious !== other.missedPrevious && values.category === "fuel") {
    details.push(t(values.missedPrevious ? "CsvPreview.missedFillUp" : "JournalTransfer.noMissedFillUp"));
  }
  return details.join(" · ");
}

type Review = {
  file: File;
  payload: JournalPayload;
  preview: CsvPreviewResponse;
  decisions: CsvConfirmation["decisions"];
};

interface JournalTransferProps {
  expanded?: boolean;
  onOpenJournal: (month: string) => void;
}

function TransferPanel({ expanded, onOpenJournal }: JournalTransferProps) {
  const { userId, carId, currency, api } = useCarScope();
  const { isOnline } = useOfflineQueue();
  const save = useImportExpensesCsvMutation();
  const controller = useRef<AbortController | null>(null);
  const [busy, setBusy] = useState(false);
  const [prepared, setPrepared] = useState<Awaited<ReturnType<typeof packJournal>>>();
  const [review, setReview] = useState<Review>();
  const [recovery, setRecovery] = useState<"stale" | "retry">();
  const [confirmed, setConfirmed] = useState(false);
  const [error, setError] = useState("");
  const [imported, setImported] = useState<{ count: number; lastMonth: string } | null>(null);
  useEffect(() => () => controller.current?.abort(), []);

  async function run(operation: (signal: AbortSignal) => Promise<void>, confirming = false) {
    if (!isOnline || controller.current) return;
    const request = controller.current = new AbortController();
    setBusy(true);
    setImported(null);
    setError("");
    setPrepared(undefined);
    try {
      await operation(request.signal);
    } catch (err) {
      if (request.signal.aborted) return;
      const retry = confirming && isRetryableWriteError(err);
      if (confirming) setRecovery(retry ? "retry" : err instanceof ApiError && err.code === "csv_changed" ? "stale" : undefined);
      setError(retry ? t("CsvImportSheet.noServerResponseConfirmAgainWithoutCreatingDuplicate") : explain(err));
    } finally {
      controller.current = null;
      if (!request.signal.aborted) setBusy(false);
    }
  }

  async function check(file: File, payload: JournalPayload, signal: AbortSignal) {
    const preview = await api.previewExpensesCsv(file, signal, "journal-transfer");
    if (signal.aborted) return;
    const decisions = checkPreview(preview, payload, carId);
    if (review?.file === file) Object.assign(decisions, retainedCsvDecisions(review.preview, preview, review.decisions));
    setReview({ file, payload, preview, decisions });
    setRecovery(undefined);
    setConfirmed(false);
  }

  function download(file: File) {
    const url = URL.createObjectURL(file);
    const link = document.createElement("a");
    link.href = url;
    link.download = file.name;
    document.body.append(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  const selection = review && csvSelection(review.preview, review.decisions);
  const marked = selection?.months ?? [];
  const content = <>
    <p>{t("JournalTransfer.onlyYourSavedExpensesForThisCarIncluding")}</p>
    <p>{t("JournalTransfer.theFileIsUnencryptedAChecksumDetectsCorruption")}</p>
    <button disabled={!isOnline || busy || recovery === "retry"} type="button" onClick={() => void run(async signal => {
      const data = await api.getAllExpenses(signal);
      const packet = await packJournal(data.items, userId, currency);
      if (signal.aborted) return;
      setReview(undefined);
      setRecovery(undefined);
      setConfirmed(false);
      setPrepared(packet);
    })}>{t("JournalTransfer.prepareJournal")}</button>
    {prepared && <>
      <Scope payload={prepared.payload} />
      {prepared.payload.entries.length > 0 &&
        <button type="button" onClick={() => download(prepared.file)}>{t("JournalTransfer.downloadJournalJSON")}</button>}
    </>}
    <label>{t("JournalTransfer.checkAFileForThisCar")} · {currency}
      <input type="file" accept=".json,application/json" disabled={!isOnline || busy || recovery === "retry"} onChange={event => {
        const file = event.target.files?.[0];
        event.target.value = "";
        if (!file) return;
        void run(async signal => {
          const { csv, payload } = await openJournal(file, currency);
          if (!signal.aborted) await check(csv, payload, signal);
        });
      }} />
    </label>
    {review && selection && <>
      <Scope payload={review.payload} />
      <p>{review.preview.from} – {review.preview.to}</p>
      <strong>{t("JournalTransfer.toAdd")} · {selection.count} · {formatKopecks(selection.amount, { currency })}</strong>
      <p>{t("JournalTransfer.duplicatesSkipped")} · {review.preview.duplicates}</p>
      {review.preview.possible > 0 && <details>
        <summary>{t("JournalTransfer.reviewPossibleMatches")} · {review.preview.possible}</summary>
        {review.preview.rows.map(({ status, row, values, match, journalDifferences }) => status === "possible" && values && match &&
          <div className="journal-transfer-scope" key={row}>
            <strong>{t("CsvPreview.row2")} {row} · {values.date} · {formatKopecks(values.amountKopecks, { currency })}</strong>
            <p>{t("JournalTransfer.fromFile")} · {matchDetails(values, match)}</p>
            <p>{t("CsvPreview.sameDateAndAmount")} {t("CsvPreview.inJournal")} · {matchDetails(match, values)}</p>
            {!!journalDifferences?.length && <p>{journalDifferences.map(field => t(differenceLabels[field])).join(" · ")}</p>}
            <label>
              <input type="checkbox" disabled={busy || !!recovery} checked={review.decisions[row] === "include"} onChange={event => {
                const decision = event.target.checked ? "include" : "skip";
                setConfirmed(false);
                setReview({ ...review, decisions: { ...review.decisions, [row]: decision } });
              }} />
              {t("CsvPreview.add")} · {t("CsvPreview.row2")} {row}
            </label>
          </div>)}
      </details>}
      {marked.length > 0 && <label>
        <input type="checkbox" disabled={busy || !!recovery} checked={confirmed} onChange={event => setConfirmed(event.target.checked)} />
        {t("JournalTransfer.removeReconciliationMarks")} · {marked.join(", ")}
      </label>}
      {recovery === "stale" ? <button type="button" disabled={!isOnline || busy}
        onClick={() => void run(signal => check(review.file, review.payload, signal))}>{t("HistoryTransfer.checkAgain")}</button>
      : selection.count > 0 && <button type="button" disabled={!isOnline || busy || (marked.length > 0 && !confirmed)}
        onClick={() => void run(async signal => {
          const result = await save.mutateAsync({ file: review.file, mode: "journal-transfer", confirmation: {
            token: review.preview.token, decisions: review.decisions, unitsConfirmed: false,
            removeReconciliation: marked.length > 0 && confirmed,
          } });
          if (!signal.aborted) {
            setReview(undefined);
            setRecovery(undefined);
            setConfirmed(false);
            setImported({ count: result.imported, lastMonth: result.lastMonth });
          }
        }, true)}>{recovery === "retry" ? t("CsvImportSheet.confirmAgain") : t("JournalTransfer.importVerifiedExpenses")}</button>}
    </>}
    {busy && <p role="status">{t("JournalTransfer.processingJournal")}</p>}
    {error && <p role="alert">{error}</p>}
    {imported && <>
      <p role="status">{`${t("JournalTransfer.entriesAdded")} · ${imported.count}`}</p>
      <button type="button" onClick={() => onOpenJournal(imported.lastMonth)}>{t("JournalTransfer.openTransactions")}</button>
    </>}
  </>;
  const title = t("JournalTransfer.transferACheckInJournal");
  return expanded
    ? <section className="journal-transfer"><h3 className="text-content text-ui-body">{title}</h3>{content}</section>
    : <details className="journal-transfer"><summary>{title}</summary>{content}</details>;
}

export function JournalTransfer(props: JournalTransferProps) {
  const access = useGarageAccess();
  const { userId, carId, currency } = useCarScope();
  if (!access.manageCar || access.editor || access.readOnly || access.userId !== userId) return null;
  return <TransferPanel key={[userId, carId, currency].join(":")} {...props} />;
}
