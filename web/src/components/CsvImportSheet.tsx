import { t } from "../lib/i18n.ts";
import { useCallback, useEffect, useRef, useState } from "react";
import type { CsvConfirmation, CsvImportReport, CsvPreviewResponse } from "@shared/types";
import { ApiError, getErrorMessage, isConnectionError } from "../lib/api.ts";
import { useCarScope } from "../lib/car-scope.ts";
import { csvSelection } from "../lib/csv-review.ts";
import { formatDateRu, formatMonthRu } from "../lib/date.ts";
import { formatWrappableKopecks } from "../lib/money.ts";
import { useImportExpensesCsvMutation } from "../lib/queries.ts";
import { recordCount } from "../lib/service-map.ts";
import { getTelegramWebApp, isTelegramMiniApp, syncTelegramBackButton } from "../lib/telegram.ts";
import { CsvPreview } from "./CsvPreview.tsx";
import { DraggableSheet } from "./DraggableSheet.tsx";
import { DownloadIcon, Icon } from "./Icons.tsx";
import "./CsvImportSheet.css";

interface Props {
  carName: string;
  tgReadyTick: number;
  onClose: () => void;
  onOpenJournal: (month: string) => void;
}

function ExampleLink() {
  return (
    <a className="csv-download" href="/api/v1/expenses/csv/example" download
      onClick={(event) => {
        const telegram = getTelegramWebApp();
        if (isTelegramMiniApp() && telegram?.openLink) {
          telegram.openLink(event.currentTarget.href);
          event.preventDefault();
        }
      }}>
      <DownloadIcon size={20} /> {t("Скачать образец таблицы", "Download sample spreadsheet")}
    </a>
  );
}

function Instructions() {
  return <>
    <h3 className="csv-lead">{t("Перенесите прошлые расходы из другого приложения или своей таблицы", "Import expenses from another app or spreadsheet")}</h3>
    <div className="csv-group csv-guide">
      <strong>{t("Обязательные колонки", "Required columns (use these Russian headers)")}</strong>
      <div className="csv-between"><span>{t("Дата", "Дата (date)")}</span><span>08.03.2026</span></div>
      <div className="csv-between"><span>{t("Категория", "Категория (category)")}</span><span>{t("Топливо", "Топливо (fuel)")}</span></div>
      <div className="csv-between"><span>{t("Сумма_руб", "Сумма_руб (RUB)")}</span><span>2 840,00</span></div>
      <p>{t("По желанию добавьте литры, пробег в километрах, комментарий и отметки о заправке.", "Optionally add liters, mileage in kilometers, notes and fill-up details.")}</p>
      <details>
        <summary>{t("Для продвинутых: все колонки и формат таблицы", "All columns and formatting")}</summary>
        <p>{t("Для Excel используйте один лист без формул (.xlsx) или «CSV UTF-8». В Google Таблицах скачайте её в формате CSV.", "Use a single Excel sheet without formulas (.xlsx) or CSV UTF-8. In Google Sheets, download as CSV.")}</p>
        <p>{t("Оставьте расходы одной машины. Первая строка — заголовки, каждая следующая — один расход.", "Include expenses for one car. Put headers in the first row and one expense per row below.")}</p>
        <p>{t("Даты подойдут в виде 08.03.2026 или 2026-03-08. Категории: «Топливо», «Мойка», «Сервис», «Парковка», «Страховка» и «Другое».", "Dates can be 08.03.2026 or 2026-03-08. Categories include Топливо (fuel), Мойка (wash), Сервис (service), Парковка (parking), Страховка (insurance) and Другое (other).")}</p>
        <p>{t("Суммы указывайте в рублях, копейки через точку или запятую. Разделитель колонок (запятая или точка с запятой) определим автоматически.", "Enter rubles with a dot or comma for decimals. CSV columns may be separated by commas or semicolons.")}</p>
        <p>{t("В «Пробег_км» — целые километры, в «Литры» — до трёх знаков после запятой. Валюта и единицы не пересчитываются.", "Use whole kilometers for Пробег_км and up to three decimal places for Литры. Currency and units are not converted.")}</p>
        <p>{t("Колонка «Полный_бак» по умолчанию считается «да» (для неполного укажите «нет»). Колонка «Пропуск_заправки» по умолчанию «нет» (при пропуске укажите «да»).", "Полный_бак (full tank) defaults to да (yes). Enter нет (no) for a partial fill. Пропуск_заправки (missed fill-up) defaults to нет. Enter да if you missed a fill-up.")}</p>
      </details>
      <ExampleLink />
    </div>
    <p className="csv-note">{t("Подойдёт файл .csv или .xlsx до 5 МБ и до 10 000 записей.", "Choose a .csv or .xlsx file up to 5 MB with up to 10,000 records.")}</p>
    <p className="csv-note">{t("Сначала покажем предпросмотр и дубли. Записи появятся в журнале только после вашего подтверждения.", "Review duplicates before confirming. Only confirmed records appear in your log.")}</p>
  </>;
}

function Summary({ preview, report, amount, count }: { preview?: CsvPreviewResponse; report?: CsvImportReport; amount: number; count?: number }) {
  const { from, to } = preview ?? {};
  return <section className="csv-group csv-totals" aria-label={report ? t("Результат загрузки", "Import results") : t("Итоги проверки", "Review summary")}>
    {report && <h3 role="status"><Icon name="check" size={23} />{t("Расходы добавлены", "Expenses added")}</h3>}
    <small>{report ? t("Сумма добавленных расходов", "Total imported") : t("Сумма новых расходов", "New expenses total")}</small>
    <strong className="csv-amount">{formatWrappableKopecks(amount)}</strong>
    {from && <small>{formatDateRu(from, 0)}{to && from !== to && " — " + formatDateRu(to, 0)}</small>}
    {preview && <dl>
      <div><dt>{t("Всего строк", "Total rows")}</dt><dd>{preview.total}</dd></div>
      <div><dt>{t("Будет добавлено", "To import")}</dt><dd>{count}</dd></div>
      <div><dt>{t("Точные дубли", "Exact duplicates")}</dt><dd>{preview.duplicates}</dd></div>
      <div><dt>{t("Возможные совпадения", "Possible matches")}</dt><dd>{preview.possible}</dd></div>
      <div className={preview.invalid ? "csv-error" : ""}><dt>{t("Строки с ошибками", "Rows with errors")}</dt><dd>{preview.invalid}</dd></div>
    </dl>}
    {report && <dl>
      <div><dt>{t("Добавлено", "Added")}</dt><dd>{report.imported}</dd></div>
      <div><dt>{t("Пропущено дублей", "Duplicates skipped")}</dt><dd>{report.skipped}</dd></div>
      <div><dt>{t("Пропущено из-за ошибок", "Invalid rows skipped")}</dt><dd>{report.invalid}</dd></div>
    </dl>}
    {report?.replayed && <p>{t("Загрузка уже была выполнена. Повторных записей нет.", "Already imported. No duplicate records were created.")}</p>}
  </section>;
}

export default function CsvImportSheet({ carName, tgReadyTick, onClose, onOpenJournal }: Props) {
  const { api } = useCarScope();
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
  const [error, setError] = useState("");
  const [retry, setRetry] = useState(false);
  const [stale, setStale] = useState(false);
  const preview = review?.preview;
  const selected = preview && csvSelection(preview, decisions);
  const busy = save.isPending;
  const close = useCallback(() => {
    if (submitting.current) return;
    controller.current?.abort();
    onClose();
  }, [onClose]);
  useEffect(() => syncTelegramBackButton(true, close), [close, tgReadyTick]);
  useEffect(() => () => controller.current?.abort(), []);

  async function check(file: File) {
    controller.current?.abort();
    const { signal } = controller.current = new AbortController();
    setError("");
    setReview(null);
    setReport(null);
    setRetry(false);
    setStale(false);
    setDecisions({});
    setUnits(false);
    setRemoveMark(false);
    if (file.size > 5 * 1024 * 1024) {
      setLoading(false);
      setError(t("Файл больше 5 МБ. Разделите таблицу на несколько файлов с заголовками и загрузите по очереди.", "File exceeds 5 MB. Split it into smaller files with headers and upload one at a time."));
      return;
    }
    setLoading(true);
    try {
      if (/\.xlsx$/i.test(file.name)) {
        const { expenseCsv } = await import("../lib/expense-xlsx.ts");
        try {
          file = expenseCsv(new Uint8Array(await file.arrayBuffer()));
        } catch (err) {
          if (!signal.aborted) setError(err instanceof Error ? err.message : t("Не удалось прочитать таблицу Excel.", "Could not read the Excel spreadsheet."));
          return;
        }
        if (signal.aborted) return;
      }
      const result = await api.previewExpensesCsv(file, signal);
      if (!signal.aborted) setReview({ file, preview: result });
    } catch (err) {
      if (!signal.aborted) setError(getErrorMessage(err));
    } finally {
      if (!signal.aborted) setLoading(false);
    }
  }

  const hint = selected?.pending ? t("Выберите действие для каждого совпадения", "Choose an action for each match")
    : selected?.count && preview?.needsUnits && !units ? t("Подтвердите валюту и единицы", "Confirm currency and units")
    : selected?.months.length && !removeMark ? t("Подтвердите снятие сверки", "Confirm removal of reconciliation marks") : "";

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
      const uncertain = isConnectionError(err) || (err instanceof ApiError && err.status >= 500);
      setRetry(uncertain);
      setStale(err instanceof ApiError && err.code === "csv_changed");
      setError(uncertain ? t("Не получили ответ от сервера. Повторите подтверждение — записи не задвоятся.", "No server response. Confirm again without creating duplicate entries.") : getErrorMessage(err));
    } finally {
      submitting.current = false;
    }
  }

  const pick = () => picker.current?.click();
  const canImport = !!selected && (selected.count > 0 || selected.pending > 0);
  const title = report ? t("Готово", "Done") : review ? t("Проверка таблицы", "Review spreadsheet") : t("Загрузка из таблицы", "Import spreadsheet");
  return (
    <DraggableSheet key={title} open formLayout focusOnOpen dismissDisabled={busy} onClose={close} title={title}
      leftAction={<button className="sheet-nav-btn left" disabled={busy} onClick={close}>{report ? t("Закрыть", "Close") : t("Отмена", "Cancel")}</button>}
      bottomAction={<div className="csv-footer">
        {error && <div role="alert" className="sheet-error-box">{error}</div>}
        {loading ? <span role="status">{t("Проверяем файл и сверяем с журналом…", "Checking the file against your records…")}</span>
          : report ? <button className="sheet-primary-btn" onClick={() => onOpenJournal(report.lastMonth)}>{t("Открыть операции", "Open transactions")}</button>
          : stale && review ? <button className="sheet-primary-btn" onClick={() => void check(review.file)}>{t("Проверить заново", "Check again")}</button>
          : canImport && selected ? <>
            <span aria-live="polite">{hint || `${t("Новые расходы", "New expenses")} · ${formatWrappableKopecks(selected.amount)}`}</span>
            <button className="sheet-primary-btn" disabled={busy || !!hint || !selected.count} onClick={() => void commit()}>
              {busy ? t("Сохраняем…", "Saving…") : retry ? t("Повторить подтверждение", "Confirm again") : selected.count ? t("Добавить " + recordCount(selected.count), `Add ${selected.count} ${selected.count === 1 ? "record" : "records"}`) : t("Выберите записи", "Select records")}
            </button>
          </> : <button className="sheet-primary-btn" onClick={pick}>{review ? t("Загрузить другой файл", "Upload another file") : t("Выбрать файл", "Choose file")}</button>}
      </div>}>
      <input hidden ref={picker} type="file" aria-label={t("Таблица с расходами", "Expense spreadsheet")} accept=".csv,text/csv,.xlsx" disabled={busy || retry || loading}
        onChange={(event) => {
          const file = event.target.files?.[0];
          event.target.value = "";
          if (file) void check(file);
        }} />
      <fieldset className="csv-form" disabled={busy || retry || loading}>
        <div className="csv-between">
          <strong className="csv-car"><Icon name="car" />{carName}</strong>
          {canImport && <button className="sheet-nav-btn" onClick={pick}>{t("Другой файл", "Another file")}</button>}
        </div>
        {report ? <>
          <Summary report={report} amount={report.totalKopecks} />
          <button className="sheet-nav-btn" onClick={pick}>{t("Загрузить другой файл", "Upload another file")}</button>
        </> : review && preview && selected ? <>
          <small className="csv-filename">{review.file.name}</small>
          {!preview.headerErrors.length && <Summary preview={preview} amount={selected.amount} count={selected.count} />}
          {canImport && preview.needsUnits && <label className="csv-choice">
            <input type="checkbox" checked={units} onChange={(e) => setUnits(e.target.checked)} />
            <span>{t("Подтверждаю валюту и единицы", "Confirm currency and units")}<small>{t("Российские рубли, километры и литры", "Russian rubles, kilometers and liters")}</small></span>
          </label>}
          {selected.months.length > 0 && <label className="csv-choice">
            <input type="checkbox" checked={removeMark} onChange={(e) => setRemoveMark(e.target.checked)} />
            <span>{t("Снять отметку о сверке", "Remove reconciliation marks")}
              <small>{selected.months.map((month) => formatMonthRu(month)).join(", ")}{t(". После импорта проверьте расходы заново.", ". Reconcile expenses again after import.")}</small>
            </span>
          </label>}
          <CsvPreview preview={preview} decisions={decisions} onDecide={(next) => {
            setDecisions(next);
            setRemoveMark(false);
          }} />
          {!canImport && !preview.invalid && <p className="csv-note">{t("В файле нет новых расходов.", "No new expenses in this file.")}</p>}
          {(preview.invalid > 0 || preview.headerErrors.length > 0) && <ExampleLink />}
        </> : <Instructions />}
      </fieldset>
    </DraggableSheet>
  );
}
