import { useEffect, useRef, useState } from "react";
import type { CsvConfirmation, CsvPreviewResponse, CsvValues } from "@shared/types";
import { getErrorMessage } from "../lib/api.ts";
import { useCarScope } from "../lib/car-scope.ts";
import { getCategoryMeta } from "../lib/categories.ts";
import { csvSelection } from "../lib/csv-review.ts";
import { useGarageAccess } from "../lib/garage-access.tsx";
import { locale, t } from "../lib/i18n.ts";
import { checkPreview, openJournal, packJournal, TransferError, type JournalPayload } from "../lib/journal-transfer.ts";
import { formatKopecks } from "../lib/money.ts";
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

function TransferPanel() {
  const { userId, carId, currency, api } = useCarScope();
  const save = useImportExpensesCsvMutation();
  const controller = useRef<AbortController | null>(null);
  const [busy, setBusy] = useState(false);
  const [prepared, setPrepared] = useState<Awaited<ReturnType<typeof packJournal>>>();
  const [review, setReview] = useState<Review>();
  const [confirmed, setConfirmed] = useState(false);
  const [error, setError] = useState("");
  const [status, setStatus] = useState("");
  useEffect(() => () => controller.current?.abort(), []);

  async function run(operation: (signal: AbortSignal) => Promise<void>) {
    if (controller.current) return;
    const request = controller.current = new AbortController();
    setBusy(true);
    setStatus("");
    setError("");
    setPrepared(undefined);
    setReview(undefined);
    setConfirmed(false);
    try {
      await operation(request.signal);
    } catch (err) {
      if (!request.signal.aborted) setError(explain(err));
    } finally {
      controller.current = null;
      if (!request.signal.aborted) setBusy(false);
    }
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
  return <details className="journal-transfer">
    <summary>{t("JournalTransfer.transferACheckInJournal")}</summary>
    <p>{t("JournalTransfer.onlyYourSavedExpensesForThisCarIncluding")}</p>
    <p>{t("JournalTransfer.theFileIsUnencryptedAChecksumDetectsCorruption")}</p>
    <button disabled={busy} type="button" onClick={() => void run(async signal => {
      const data = await api.getAllExpenses(signal);
      const packet = await packJournal(data.items, userId, currency);
      if (!signal.aborted) setPrepared(packet);
    })}>{t("JournalTransfer.prepareJournal")}</button>
    {prepared && <>
      <Scope payload={prepared.payload} />
      {prepared.payload.entries.length > 0 &&
        <button type="button" onClick={() => download(prepared.file)}>{t("JournalTransfer.downloadJournalJSON")}</button>}
    </>}
    <label>{t("JournalTransfer.checkAFileForThisCar")} · {currency}
      <input type="file" accept=".json,application/json" disabled={busy} onChange={event => {
        const file = event.target.files?.[0];
        event.target.value = "";
        if (!file) return;
        void run(async signal => {
          const { csv, payload } = await openJournal(file, currency);
          if (signal.aborted) return;
          const preview = await api.previewExpensesCsv(csv, signal, "journal-transfer");
          const decisions = checkPreview(preview, payload, carId);
          if (!signal.aborted) setReview({ file: csv, payload, preview, decisions });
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
              <input type="checkbox" checked={review.decisions[row] === "include"} onChange={event => {
                const decision = event.target.checked ? "include" : "skip";
                setConfirmed(false);
                setReview({ ...review, decisions: { ...review.decisions, [row]: decision } });
              }} />
              {t("CsvPreview.add")} · {t("CsvPreview.row2")} {row}
            </label>
          </div>)}
      </details>}
      {marked.length > 0 && <label>
        <input type="checkbox" checked={confirmed} onChange={event => setConfirmed(event.target.checked)} />
        {t("JournalTransfer.removeReconciliationMarks")} · {marked.join(", ")}
      </label>}
      {selection.count > 0 && <button type="button" disabled={busy || (marked.length > 0 && !confirmed)}
        onClick={() => void run(async signal => {
          const result = await save.mutateAsync({ file: review.file, mode: "journal-transfer", confirmation: {
            token: review.preview.token, decisions: review.decisions, unitsConfirmed: false,
            removeReconciliation: marked.length > 0 && confirmed,
          } });
          if (!signal.aborted) setStatus(t("JournalTransfer.entriesAdded") + " · " + result.imported);
        })}>{t("JournalTransfer.importVerifiedExpenses")}</button>}
    </>}
    {busy && <p role="status">{t("JournalTransfer.processingJournal")}</p>}
    {error && <p role="alert">{error}</p>}
    {status && <p role="status">{status}</p>}
  </details>;
}

export function JournalTransfer() {
  const access = useGarageAccess();
  const { userId, carId, currency } = useCarScope();
  if (!access.manageCar || access.editor || access.readOnly || access.userId !== userId) return null;
  return <TransferPanel key={[userId, carId, currency].join(":")} />;
}
