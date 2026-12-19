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
      <DownloadIcon size={20} /> Скачать образец таблицы
    </a>
  );
}

function Instructions() {
  return <>
    <h3 className="csv-lead">Перенесите прошлые расходы из другого приложения или своей таблицы</h3>
    <div className="csv-group csv-guide">
      <strong>Обязательные колонки</strong>
      <div className="csv-between"><span>Дата</span><span>08.03.2026</span></div>
      <div className="csv-between"><span>Категория</span><span>Топливо</span></div>
      <div className="csv-between"><span>Сумма_руб</span><span>2 840,00</span></div>
      <p>По желанию добавьте литры, пробег в километрах, комментарий и отметки о заправке.</p>
      <details>
        <summary>Для продвинутых: все колонки и формат таблицы</summary>
        <p>Для Excel используйте один лист без формул (.xlsx) или «CSV UTF-8». В Google Таблицах скачайте её в формате CSV.</p>
        <p>Оставьте расходы одной машины. Первая строка — заголовки, каждая следующая — один расход.</p>
        <p>Даты подойдут в виде 08.03.2026 или 2026-03-08. Категории: «Топливо», «Мойка», «Сервис», «Парковка», «Страховка» и «Другое».</p>
        <p>Суммы указывайте в рублях, копейки через точку или запятую. Разделитель колонок (запятая или точка с запятой) определим автоматически.</p>
        <p>В «Пробег_км» — целые километры, в «Литры» — до трёх знаков после запятой. Валюта и единицы не пересчитываются.</p>
        <p>Колонка «Полный_бак» по умолчанию считается «да» (для неполного укажите «нет»). Колонка «Пропуск_заправки» по умолчанию «нет» (при пропуске укажите «да»).</p>
      </details>
      <ExampleLink />
    </div>
    <p className="csv-note">Подойдёт файл .csv или .xlsx до 5 МБ и до 10 000 записей.</p>
    <p className="csv-note">Сначала покажем предпросмотр и дубли. Записи появятся в журнале только после вашего подтверждения.</p>
  </>;
}

function Summary({ preview, report, amount, count }: { preview?: CsvPreviewResponse; report?: CsvImportReport; amount: number; count?: number }) {
  const { from, to } = preview ?? {};
  return <section className="csv-group csv-totals" aria-label={report ? "Результат загрузки" : "Итоги проверки"}>
    {report && <h3 role="status"><Icon name="check" size={23} />Расходы добавлены</h3>}
    <small>{report ? "Сумма добавленных расходов" : "Сумма новых расходов"}</small>
    <strong className="csv-amount">{formatWrappableKopecks(amount)}</strong>
    {from && <small>{formatDateRu(from, 0)}{to && from !== to && " — " + formatDateRu(to, 0)}</small>}
    {preview && <dl>
      <div><dt>Всего строк</dt><dd>{preview.total}</dd></div>
      <div><dt>Будет добавлено</dt><dd>{count}</dd></div>
      <div><dt>Точные дубли</dt><dd>{preview.duplicates}</dd></div>
      <div><dt>Возможные совпадения</dt><dd>{preview.possible}</dd></div>
      <div className={preview.invalid ? "csv-error" : ""}><dt>Строки с ошибками</dt><dd>{preview.invalid}</dd></div>
    </dl>}
    {report && <dl>
      <div><dt>Добавлено</dt><dd>{report.imported}</dd></div>
      <div><dt>Пропущено дублей</dt><dd>{report.skipped}</dd></div>
      <div><dt>Пропущено из-за ошибок</dt><dd>{report.invalid}</dd></div>
    </dl>}
    {report?.replayed && <p>Загрузка уже была выполнена. Повторных записей нет.</p>}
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
      setError("Файл больше 5 МБ. Разделите таблицу на несколько файлов с заголовками и загрузите по очереди.");
      return;
    }
    setLoading(true);
    try {
      if (/\.xlsx$/i.test(file.name)) {
        const { expenseCsv } = await import("../lib/expense-xlsx.ts");
        try {
          file = expenseCsv(new Uint8Array(await file.arrayBuffer()));
        } catch (err) {
          if (!signal.aborted) setError(err instanceof Error ? err.message : "Не удалось прочитать таблицу Excel.");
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

  const hint = selected?.pending ? "Выберите действие для каждого совпадения"
    : selected?.count && preview?.needsUnits && !units ? "Подтвердите валюту и единицы"
    : selected?.months.length && !removeMark ? "Подтвердите снятие сверки" : "";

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
      setError(uncertain ? "Не получили ответ от сервера. Повторите подтверждение — записи не задвоятся." : getErrorMessage(err));
    } finally {
      submitting.current = false;
    }
  }

  const pick = () => picker.current?.click();
  const canImport = !!selected && (selected.count > 0 || selected.pending > 0);
  const title = report ? "Готово" : review ? "Проверка таблицы" : "Загрузка из таблицы";
  return (
    <DraggableSheet key={title} open formLayout focusOnOpen dismissDisabled={busy} onClose={close} title={title}
      leftAction={<button className="sheet-nav-btn left" disabled={busy} onClick={close}>{report ? "Закрыть" : "Отмена"}</button>}
      bottomAction={<div className="csv-footer">
        {error && <div role="alert" className="sheet-error-box">{error}</div>}
        {loading ? <span role="status">Проверяем файл и сверяем с журналом…</span>
          : report ? <button className="sheet-primary-btn" onClick={() => onOpenJournal(report.lastMonth)}>Открыть операции</button>
          : stale && review ? <button className="sheet-primary-btn" onClick={() => void check(review.file)}>Проверить заново</button>
          : canImport && selected ? <>
            <span aria-live="polite">{hint || `Новые расходы · ${formatWrappableKopecks(selected.amount)}`}</span>
            <button className="sheet-primary-btn" disabled={busy || !!hint || !selected.count} onClick={() => void commit()}>
              {busy ? "Сохраняем…" : retry ? "Повторить подтверждение" : selected.count ? "Добавить " + recordCount(selected.count) : "Выберите записи"}
            </button>
          </> : <button className="sheet-primary-btn" onClick={pick}>{review ? "Загрузить другой файл" : "Выбрать файл"}</button>}
      </div>}>
      <input hidden ref={picker} type="file" aria-label="Таблица с расходами" accept=".csv,text/csv,.xlsx" disabled={busy || retry || loading}
        onChange={(event) => {
          const file = event.target.files?.[0];
          event.target.value = "";
          if (file) void check(file);
        }} />
      <fieldset className="csv-form" disabled={busy || retry || loading}>
        <div className="csv-between">
          <strong className="csv-car"><Icon name="car" />{carName}</strong>
          {canImport && <button className="sheet-nav-btn" onClick={pick}>Другой файл</button>}
        </div>
        {report ? <>
          <Summary report={report} amount={report.totalKopecks} />
          <button className="sheet-nav-btn" onClick={pick}>Загрузить другой файл</button>
        </> : review && preview && selected ? <>
          <small className="csv-filename">{review.file.name}</small>
          {!preview.headerErrors.length && <Summary preview={preview} amount={selected.amount} count={selected.count} />}
          {canImport && preview.needsUnits && <label className="csv-choice">
            <input type="checkbox" checked={units} onChange={(e) => setUnits(e.target.checked)} />
            <span>Подтверждаю валюту и единицы<small>Российские рубли, километры и литры</small></span>
          </label>}
          {selected.months.length > 0 && <label className="csv-choice">
            <input type="checkbox" checked={removeMark} onChange={(e) => setRemoveMark(e.target.checked)} />
            <span>Снять отметку о сверке
              <small>{selected.months.map((month) => formatMonthRu(month)).join(", ")}. После импорта проверьте расходы заново.</small>
            </span>
          </label>}
          <CsvPreview preview={preview} decisions={decisions} onDecide={(next) => {
            setDecisions(next);
            setRemoveMark(false);
          }} />
          {!canImport && !preview.invalid && <p className="csv-note">В файле нет новых расходов.</p>}
          {(preview.invalid > 0 || preview.headerErrors.length > 0) && <ExampleLink />}
        </> : <Instructions />}
      </fieldset>
    </DraggableSheet>
  );
}
