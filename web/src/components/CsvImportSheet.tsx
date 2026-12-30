import "../styles/records.css";
import "../styles/secondary.css";
import { language, t } from "../lib/i18n.ts";
import { useEffect, useRef, useState } from "react";
import type { CsvConfirmation, CsvImportReport, CsvPreviewResponse } from "@shared/types";
import { ApiError, getErrorMessage, isRetryableWriteError } from "../lib/api.ts";
import { useCarScope } from "../lib/car-scope.ts";
import { csvSelection, retainedCsvDecisions } from "../lib/csv-review.ts";
import { formatDateRu, formatMonthRu } from "../lib/date.ts";
import { formatWrappableKopecks } from "../lib/money.ts";
import { useImportExpensesCsvMutation } from "../lib/queries.ts";
import { recordCount } from "../lib/service-map.ts";
import { getTelegramWebApp, isTelegramMiniApp, syncTelegramBackButton } from "../lib/telegram.ts";
import { VehicleMigration, sources } from "./VehicleMigration.tsx";
import type { MigrationOptions } from "../lib/vehicle-migration.ts";
import { CsvOriginalError, CsvPreview } from "./CsvPreview.tsx";
import { Sheet } from "../ui/Sheet.tsx";
import { Icon } from "../ui/Icon.tsx";
import { useDiscardChanges } from "../ui/useDiscardChanges.tsx";
import "./CsvImportSheet.css";

interface Props {
  carName: string;
  tgReadyTick: number;
  onClose: () => void;
  onOpenJournal: (month: string) => void;
}

function ExampleLink() {
  const { currency } = useCarScope();
  return (
    <a className="csv-download flex items-center justify-center gap-2 min-h-12" href={`/api/v1/expenses/csv/example?currency=${currency}&lang=${language}`} download
      onClick={(event) => {
        const telegram = getTelegramWebApp();
        if (isTelegramMiniApp() && telegram?.openLink) {
          telegram.openLink(event.currentTarget.href);
          event.preventDefault();
        }
      }}>
      <Icon name="download" size={20} /> {t("CsvImportSheet.downloadSampleSpreadsheet")}
    </a>
  );
}

function Instructions() {
  const { currency } = useCarScope();
  return <>
    <h3 className="csv-lead">{t("CsvImportSheet.importExpensesFromAnotherAppOrSpreadsheet")}</h3>
    <div className="csv-group csv-guide">
      <strong>{t("CsvImportSheet.requiredColumns")}</strong>
      <div className="csv-between"><span>{t("CsvImportSheet.date")}</span><span>08.03.2026</span></div>
      <div className="csv-between"><span>{t("CsvImportSheet.category")}</span><span>{t("CsvImportSheet.fuel")}</span></div>
      <div className="csv-between"><span>{language === "ru" && currency === "RUB" ? "Сумма_руб" : `amount_${currency.toLowerCase()}`}</span><span>2 840,00</span></div>
      <p>{t("CsvImportSheet.optionallyAddLitersMileageInKilometersNotesAnd")}</p>
      <details>
        <summary>{t("CsvImportSheet.allColumnsAndFormatting")}</summary>
        <p>{t("CsvImportSheet.useASingleExcelSheetWithoutFormulasXlsx")}</p>
        <p>{t("CsvImportSheet.includeExpensesForOneCarPutHeadersIn")}</p>
        <p>{t("CsvImportSheet.datesCanBe08032026Or2026")}</p>
        <p>{t("CsvImportSheet.enterAmountsInTheCarSCurrencyWith")}</p>
        <p>{t("CsvImportSheet.useWholeKilometersForOdometerKmAndUp")}</p>
        <p>{t("CsvImportSheet.fullTankDefaultsToYesEnterNoFor")}</p>
      </details>
      <ExampleLink />
    </div>
    <p className="csv-note">{t("CsvImportSheet.chooseACsvOrXlsxFileUpTo")}</p>
    <p className="csv-note">{t("CsvImportSheet.reviewDuplicatesBeforeConfirmingOnlyConfirmedRecordsAppear")}</p>
  </>;
}

function Summary({ preview, report, amount, count }: { preview?: CsvPreviewResponse; report?: CsvImportReport; amount: number; count?: number }) {
  const { from, to } = preview ?? {};
  return <section className="csv-group csv-totals" aria-label={report ? t("CsvImportSheet.importResults") : t("CsvImportSheet.reviewSummary")}>
    {report && <h3 role="status"><Icon name="check" size={23} />{t("CsvImportSheet.expensesAdded")}</h3>}
    <small>{report ? t("CsvImportSheet.totalImported") : t("CsvImportSheet.newExpensesTotal")}</small>
    <strong className="csv-amount block leading-[1.2] tracking-(--tracking-title)">{formatWrappableKopecks(amount)}</strong>
    {from && <small>{formatDateRu(from, 0)}{to && from !== to && " — " + formatDateRu(to, 0)}</small>}
    {preview && <dl>
      <div><dt>{t("CsvImportSheet.totalRows")}</dt><dd>{preview.total}</dd></div>
      <div><dt>{t("CsvImportSheet.toImport")}</dt><dd>{count}</dd></div>
      <div><dt>{t("CsvImportSheet.exactDuplicates")}</dt><dd>{preview.duplicates}</dd></div>
      <div><dt>{t("CsvImportSheet.possibleMatches")}</dt><dd>{preview.possible}</dd></div>
      <div className={preview.invalid ? "csv-error" : ""}><dt>{t("CsvImportSheet.rowsWithErrors")}</dt><dd>{preview.invalid}</dd></div>
    </dl>}
    {report && <dl>
      <div><dt>{t("CsvImportSheet.added")}</dt><dd>{report.imported}</dd></div>
      <div><dt>{t("CsvImportSheet.duplicatesSkipped")}</dt><dd>{report.skipped}</dd></div>
      <div><dt>{t("CsvImportSheet.invalidRowsSkipped")}</dt><dd>{report.invalid}</dd></div>
    </dl>}
    {report?.replayed && <p>{t("CsvImportSheet.alreadyImportedNoDuplicateRecordsWereCreated")}</p>}
  </section>;
}

export default function CsvImportSheet({ carName, tgReadyTick, onClose, onOpenJournal }: Props) {
  const { api, currency } = useCarScope();
  const [source, setSource] = useState<MigrationOptions["source"] | "">("");
  const [migrationEdited, setMigrationEdited] = useState(false);
  const picker = useRef<HTMLInputElement>(null);
  const controller = useRef<AbortController | null>(null);
  const submitting = useRef(false);
  const save = useImportExpensesCsvMutation();
  const [review, setReview] = useState<{ file: File; preview: CsvPreviewResponse } | null>(null);
  const [report, setReport] = useState<CsvImportReport | null>(null);
  const [decisions, setDecisions] = useState<CsvConfirmation["decisions"]>({});
  const [units, setUnits] = useState(false);
  const [removeMark, setRemoveMark] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | ApiError>("");
  const [retry, setRetry] = useState(false);
  const [stale, setStale] = useState(false);
  const preview = review?.preview;
  const selected = preview && csvSelection(preview, decisions);
  const busy = save.isPending;
  const { requestClose: close, requestLeave, discardDialog } = useDiscardChanges({
    dirty: !report && (loading || (!review && !!source) ||
      (!!review && (retry || units || removeMark || Object.keys(decisions).length > 0))),
    busy,
    onClose() {
      if (submitting.current) return;
      controller.current?.abort();
      onClose();
    },
  });
  useEffect(() => syncTelegramBackButton(true, close, 1), [close, tgReadyTick]);
  useEffect(() => () => controller.current?.abort(), []);

  const errorMessage = typeof error === "string" ? error : getErrorMessage(error);

  async function check(file: File) {
    controller.current?.abort();
    const { signal } = controller.current = new AbortController();
    setError("");
    if (!/\.(csv|xlsx)$/i.test(file.name)) {
      setLoading(false);
      setError(t("CsvImportSheet.chooseACSVOrXLSXFileServerArchives"));
      return;
    }
    if (file.size > 5 * 1024 * 1024) {
      setLoading(false);
      setError(t("CsvImportSheet.fileExceeds5MBSplitItIntoSmaller"));
      return;
    }
    setLoading(true);
    try {
      if (/\.xlsx$/i.test(file.name)) {
        const { expenseCsvAsync } = await import("../lib/expense-xlsx.ts");
        try {
          file = await expenseCsvAsync(new Uint8Array(await file.arrayBuffer()));
        } catch (err) {
          if (!signal.aborted) setError(err instanceof Error ? err.message : t("CsvImportSheet.couldNotReadTheExcelSpreadsheet"));
          return;
        }
        if (signal.aborted) return;
      }
      const result = await api.previewExpensesCsv(file, signal);
      if (!signal.aborted) {
        const rechecking = review?.file === file;
        setDecisions(rechecking ? retainedCsvDecisions(review.preview, result, decisions) : {});
        setUnits(rechecking && result.needsUnits && units);
        setRemoveMark(false);
        setReport(null);
        setRetry(false);
        setStale(false);
        setMigrationEdited(false);
        setReview({ file, preview: result });
      }
    } catch (err) {
      if (!signal.aborted) setError(err instanceof ApiError ? err : getErrorMessage(err));
    } finally {
      if (!signal.aborted) setLoading(false);
    }
  }

  const hint = selected?.pending ? t("CsvImportSheet.chooseAnActionForEachMatch")
    : selected?.count && preview?.needsUnits && !units ? t("CsvImportSheet.confirmCurrencyAndUnits")
    : selected?.months.length && !removeMark ? t("CsvImportSheet.confirmRemovalOfReconciliationMarks") : "";

  async function commit() {
    if (submitting.current || !review || !selected?.count || hint || stale) return;
    submitting.current = true;
    setError("");
    try {
      const result = await save.mutateAsync({
        file: review.file,
        confirmation: { token: review.preview.token, decisions, unitsConfirmed: units, removeReconciliation: removeMark },
      });
      setReview(null);
      setReport(result);
      setRetry(false);
    } catch (err) {
      const uncertain = isRetryableWriteError(err);
      setRetry(uncertain);
      setStale(err instanceof ApiError && err.code === "csv_changed");
      if (uncertain) {
        setError(t("CsvImportSheet.noServerResponseConfirmAgainWithoutCreatingDuplicate"));
      } else {
        setError(err instanceof ApiError ? err : getErrorMessage(err));
      }
    } finally {
      submitting.current = false;
    }
  }

  const pick = () => {
    if (!source) return picker.current?.click();
    setReview(null);
    setReport(null);
    setError("");
  };
  const canImport = !!selected && (selected.count > 0 || selected.pending > 0);
  const title = report ? t("CsvImportSheet.done") : review ? t("CsvImportSheet.reviewSpreadsheet") : t("CsvImportSheet.importSpreadsheet");
  return (
    <Sheet key={title} open formLayout focusOnOpen dismissDisabled={busy} onClose={close} title={title}
      leftAction={<button className="sheet-nav-btn left" disabled={busy} onClick={close}>{report ? t("CsvImportSheet.close") : t("CsvImportSheet.cancel")}</button>}
      bottomAction={<div className="csv-footer grid grid-cols-1 gap-2 text-center wrap-anywhere">
        {errorMessage && <div role="alert" className="sheet-error-box">
          {errorMessage}
          {language === "en" && error instanceof ApiError && error.status < 500 && error.message !== errorMessage &&
            <CsvOriginalError><p>{error.message}</p></CsvOriginalError>}
        </div>}
        {loading ? <span role="status">{t("CsvImportSheet.checkingTheFileAgainstYourRecords")}</span>
          : report ? <button className="sheet-primary-btn" onClick={() => onOpenJournal(report.lastMonth)}>{t("CsvImportSheet.openTransactions")}</button>
          : stale && review ? <button className="sheet-primary-btn" onClick={() => void check(review.file)}>{t("CsvImportSheet.checkAgain")}</button>
          : canImport && selected ? <>
            <span aria-live="polite">{hint || `${t("CsvImportSheet.newExpenses")} · ${formatWrappableKopecks(selected.amount)}`}</span>
            <button className="sheet-primary-btn" disabled={busy || !!hint || !selected.count} onClick={() => void commit()}>
              {busy ? t("CsvImportSheet.saving") : retry ? t("CsvImportSheet.confirmAgain") : selected.count ? t("Добавить " + recordCount(selected.count), `Add ${selected.count} ${selected.count === 1 ? "record" : "records"}`) : t("CsvImportSheet.selectRecords")}
            </button>
          </> : source && !review ? null : <button className="sheet-primary-btn" onClick={pick}>{review ? t("CsvImportSheet.uploadAnotherFile") : t("CsvImportSheet.chooseFile")}</button>}
      </div>}>
      {!source && <input hidden ref={picker} type="file" aria-label={t("CsvImportSheet.expenseSpreadsheet")} accept=".csv,text/csv,.xlsx" disabled={busy || retry || loading}
        onChange={(event) => {
          const file = event.target.files?.[0];
          event.target.value = "";
          if (file) void check(file);
        }} />}
      <fieldset className="csv-form grid grid-cols-1 min-w-0 gap-3 m-0 p-0 border-0 tabular-nums wrap-anywhere" disabled={busy || retry || loading}>
        <div className="csv-between">
          <strong className="csv-car flex items-center gap-2"><Icon name="car" />{carName}</strong>
          {canImport && <button className="sheet-nav-btn" onClick={pick}>{t("CsvImportSheet.anotherFile")}</button>}
        </div>
        {report ? <>
          <Summary report={report} amount={report.totalKopecks} />
          <button className="sheet-nav-btn" onClick={pick}>{t("CsvImportSheet.uploadAnotherFile")}</button>
        </> : review && preview && selected ? <>
          <small className="csv-filename -mt-3">{review.file.name}</small>
          {!preview.headerErrors.length && <Summary preview={preview} amount={selected.amount} count={selected.count} />}
          {canImport && preview.needsUnits && <label className="csv-choice flex gap-3 items-center min-h-tap">
            <input type="checkbox" checked={units} onChange={(e) => setUnits(e.target.checked)} />
            <span>{t("CsvImportSheet.confirmCurrencyAndUnits2")}<small>{currency}, {t("CsvImportSheet.kilometersAndLiters")}</small></span>
          </label>}
          {selected.months.length > 0 && <label className="csv-choice flex gap-3 items-center min-h-tap">
            <input type="checkbox" checked={removeMark} onChange={(e) => setRemoveMark(e.target.checked)} />
            <span>{t("CsvImportSheet.removeReconciliationMarks")}
              <small>{selected.months.map((month) => formatMonthRu(month)).join(", ")}{t("CsvImportSheet.reconcileExpensesAgainAfterImport")}</small>
            </span>
          </label>}
          <CsvPreview preview={preview} decisions={decisions} onDecide={(next) => {
            setDecisions(next);
            setRemoveMark(false);
          }} />
          {!canImport && !preview.invalid && <p className="csv-note">{t("CsvImportSheet.noNewExpensesInThisFile")}</p>}
          {(preview.invalid > 0 || preview.headerErrors.length > 0) && <ExampleLink />}
        </> : <>
          <label className="migration-source">{t("CsvImportSheet.importSource")}
            <select value={source} onChange={e => {
              const value = e.target.value;
              const changeSource = () => {
                setSource((Object.keys(sources) as MigrationOptions["source"][]).find(id => id === value) ?? "");
                setMigrationEdited(false);
                setError("");
              };
              if (migrationEdited) requestLeave(changeSource);
              else changeSource();
            }}>
              <option value="">{t("CsvImportSheet.checkInOrCSVExcelSpreadsheet")}</option>
              {Object.entries(sources).map(([id, name]) => <option key={id} value={id}>{name}</option>)}
            </select>
          </label>
          {source ? <VehicleMigration key={source} source={source} currency={currency}
            onEdit={() => setMigrationEdited(true)} preview={file => void check(file)} /> : <Instructions />}
        </>}
      </fieldset>
      {discardDialog}
    </Sheet>
  );
}
