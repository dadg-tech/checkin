import { useCallback, useEffect, useRef, useState } from "react";
import { useMutation } from "@tanstack/react-query";
import type { BankBatch, BankCategorizeRequest, BankResult } from "@shared/types";
import { getErrorMessage, isConnectionError } from "../lib/api.ts";
import {
  bankNames, prepareReview, readBankFile, reconciliationForMonth, statementRange, summarizeSelection, type BankReview,
} from "../lib/bank-review.ts";
import { parseBankNotice } from "../lib/bank-notice.ts";
import type { BankStatement } from "../lib/bank-types.ts";
import { useCarScope } from "../lib/car-scope.ts";
import { formatDateRu, formatMonthRu, todayIso } from "../lib/date.ts";
import { generateIdempotencyKey } from "../lib/draft.ts";
import { formatKopecks } from "../lib/money.ts";
import { useAssistantStatusQuery, useBankHistoryQuery, useBankImportMutation, useUndoBankImportMutation, type BankImportRequest } from "../lib/queries.ts";
import { syncTelegramBackButton } from "../lib/telegram.ts";
import { BankReviewList } from "./BankReviewList.tsx";
import { DraggableSheet } from "./DraggableSheet.tsx";
import "./BankImportSheet.css";

interface Props {
  carName: string;
  initialMonth?: string;
  tgReadyTick: number;
  onImported: (month: string) => void;
  onClose: () => void;
}

function importSummary(batch: BankBatch, skipped = 0) {
  return [
    batch.imported && `Новые расходы · ${batch.imported}`,
    batch.linked && `Связано с журналом · ${batch.linked}`,
    skipped && `Уже учтено · ${skipped}`,
  ].filter(Boolean).join("  /  ");
}

function UndoImport({ batch, onUndo, skipped }: { batch: BankBatch; onUndo: () => void; skipped?: number }) {
  const [confirm, setConfirm] = useState(false);
  const date = formatDateRu(todayIso(new Date(batch.createdAt)), 0);
  const markOnly = !batch.imported && !batch.linked;
  return (
    <div className="bank-card">
      <strong>{batch.reconciledMonth
        ? `${formatMonthRu(batch.reconciledMonth)} · Сверено по выписке от ${date}`
        : `Загрузка от ${date}`}</strong>
      {!markOnly && <p role="status">{importSummary(batch, skipped)}</p>}
      {confirm ? <>
        {markOnly ? <p>Снять отметку о сверке? Все записи останутся в журнале.</p> : (
          <p>Отменить загрузку{batch.reconciledMonth && " и снять отметку о сверке"}? Новые расходы и привязки удалятся. Старые записи останутся в журнале.</p>
        )}
        <div className="bank-actions">
          <button className="sheet-nav-btn" onClick={() => setConfirm(false)}>Оставить</button>
          <button className="sheet-nav-btn bank-danger" onClick={onUndo}>{markOnly ? "Снять отметку" : "Отменить загрузку"}</button>
        </div>
      </> : <button className="sheet-nav-btn" onClick={() => setConfirm(true)}>
        {markOnly ? "Отменить сверку" : "Отменить последнюю загрузку"}
      </button>}
    </div>
  );
}

export default function BankImportSheet({ carName, initialMonth, tgReadyTick, onImported, onClose }: Props) {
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
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [review, setReview] = useState<BankReview | null>(null);
  const [month, setMonth] = useState("");
  const [result, setResult] = useState<BankResult | null>(null);
  const [retry, setRetry] = useState<BankImportRequest | null>(null);
  const controller = useRef<AbortController | null>(null);
  const picker = useRef<HTMLInputElement>(null);
  const noticeInput = useRef<HTMLTextAreaElement>(null);
  const busy = save.isPending || undo.isPending || categorize.isPending;
  const rows = review?.rows.filter((r) => r.candidate.row.date.startsWith(month)) ?? [];
  const unknownMerchants = rows.filter(({ candidate, category, merchant, index }) =>
    (candidate.state === "other" || candidate.state === "review") && !candidate.existing &&
    !candidate.category && !category && merchant && merchant !== "Без названия" && !categorized.has(index));
  const selection = review ? summarizeSelection(review.bank, rows) : { items: [], amount: 0, linked: 0, error: "" };
  const reconciliation = review && !selection.error ? reconciliationForMonth(review, month, selection.items) : undefined;
  const reconcile = confirmed && !!reconciliation;
  const last = history.data?.last;
  const batch = result
    ? (result.batch.imported || result.batch.linked || result.batch.reconciledMonth ? result.batch : null)
    : (!initialMonth || last?.reconciledMonth === initialMonth ? last : null);

  const reviewing = review !== null;
  const back = useCallback(() => {
    if (busy) return;
    if (!reviewing) return onClose();
    setReview(null);
    setRetry(null);
    setConfirmed(false);
    setError("");
    setMonth("");
  }, [busy, onClose, reviewing]);

  useEffect(() => syncTelegramBackButton(true, back), [back, tgReadyTick]);
  useEffect(() => () => controller.current?.abort(), []);

  async function preview(read: () => BankStatement | Promise<BankStatement>) {
    controller.current?.abort();
    const { signal } = controller.current = new AbortController();
    setError("");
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
      setReview(next);
    } catch (err) {
      if (signal.aborted) return;
      setError(local && err instanceof Error && /[А-Яа-я]/u.test(err.message)
        ? err.message : local ? "Не удалось открыть файл. Проверьте формат выписки." : getErrorMessage(err));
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
                  ? `${row.candidate.reason} Категория предложена ИИ.`
                  : "Категория предложена ИИ. Проверьте перед сохранением.",
              },
            } : row;
          }),
        });
        setCategorized((current) => new Set([...current, ...items.map((item) => item.index)]));
        setConfirmed(false);
        setCategoryNotice(categories.size ? `Предложено категорий · ${categories.size}` : "ИИ не распознал автомобильные покупки в этой группе.");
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
        setResult(data);
        const latest = data.batch.reconciledMonth ?? request.items.map((item) => item.date.slice(0, 7)).sort().at(-1);
        if (latest) onImported(latest);
      },
      onError: (err) => {
        setRetry(isConnectionError(err) ? request : null);
        setError(getErrorMessage(err));
      },
    });
  }

  const done = result || undo.isSuccess;
  const saveLabel = retry ? "Повторить сохранение"
    : selection.amount > 0 ? "Добавить " + formatKopecks(selection.amount)
    : selection.linked ? "Связать с журналом"
    : reconcile ? "Сверить месяц" : "Выберите покупки";

  return (
    <DraggableSheet open formLayout focusOnOpen dismissDisabled={busy} onClose={back}
      title={review ? "Сверка" : done ? "Готово" : initialMonth ? "Сверить месяц" : "Выписка из банка"}
      leftAction={<button className="sheet-nav-btn left" disabled={busy} onClick={back}>{review ? "Назад" : "Закрыть"}</button>}
      bottomAction={<>
        {(error || selection.error) && <div role="alert" className="sheet-error-box">{error || selection.error}</div>}
        {loading ? <div role="status">Читаем операции и сверяем с журналом…</div>
          : done ? <button className="sheet-primary-btn" disabled={busy} onClick={onClose}>К расходам</button>
          : review ? <>
            {selection.items.length > 0 && <small className="bank-tally" aria-live="polite">
              {selection.items.length > selection.linked && `Новые расходы · ${selection.items.length - selection.linked}`}
              {selection.linked > 0 && ` Связать с журналом · ${selection.linked}`}
            </small>}
            <button className="sheet-primary-btn" disabled={busy || !!selection.error || (!selection.items.length && !reconcile)} onClick={commit}>
              {save.isPending ? "Сохраняем…" : saveLabel}
            </button>
          </> : <button className="sheet-primary-btn" disabled={busy} onClick={() => picker.current?.click()}>Выбрать выписку</button>}
      </>}>
      <fieldset className="bank-form" disabled={busy || loading || !!retry} key={review ? "review" : done ? "done" : "start"}>
        <strong className="bank-car">{carName}{initialMonth && !review && !done && " · " + formatMonthRu(initialMonth)}</strong>
        {undo.isSuccess ? <p role="status">{undo.variables.imported || undo.variables.linked
          ? "Загрузка отменена. Журнал обновлён." : "Отметка о сверке снята. Записи не изменились."}</p>
          : result ? (batch ? null : <p role="status">Все выбранные операции уже есть в журнале.</p>)
          : review ? (
            <>
              <div className="bank-period">
                <strong>{bankNames[review.bank]}</strong>
                {review.months.length > 1 ? (
                  <select aria-label="Период импорта" value={month} onChange={(e) => {
                    setMonth(e.target.value);
                    setConfirmed(false);
                    setError("");
                  }}>
                    <option value="">Весь период</option>
                    {review.months.map((m) => <option key={m} value={m}>{formatMonthRu(m)}</option>)}
                  </select>
                ) : <span>{formatMonthRu(review.months[0]!)}</span>}
              </div>
              <small>В гараж попадут только отмеченные покупки за выбранный период.
                {review.skipped > 0 && " Пропущено строк в файле · " + review.skipped + "."}</small>
              {review.warnings.map((warning) => <small key={warning}>{warning}</small>)}
              {aiStatus.data?.ownerDraftsAvailable && (unknownMerchants.length > 0 || categorize.isPending) && (
                <div className="bank-card">
                  <small>Отправим ИИ названия продавцов и суммы до 40 покупок. Проверьте предложенные категории перед сохранением.</small>
                  <button type="button" className="sheet-nav-btn" onClick={suggestCategories}>
                    {categorize.isPending ? "Разбираем покупки…" : "Разобрать неизвестные через ИИ"}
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
                  setConfirmed(false);
                  setError("");
                }} />
              {reconciliation && (
                <label className="bank-remember bank-reconcile">
                  <input type="checkbox" checked={confirmed} onChange={(e) => setConfirmed(e.target.checked)} />
                  <span>Отметить месяц сверенным
                    <small>Все расходы на машину за {formatMonthRu(month).toLowerCase()} учтены.</small>
                  </span>
                </label>
              )}
              {!month && <small>Для отметки о сверке выберите один месяц.</small>}
            </>
          ) : (
            <>
              <input ref={picker} type="file" hidden aria-label="Выписка банка" accept=".csv,.pdf,.xlsx"
                onChange={(e) => {
                  const file = e.target.files?.[0];
                  e.target.value = "";
                  if (file) void preview(() => readBankFile(file));
                }} />
              <div className="bank-card bank-formats">
                <div><strong>Сбер</strong><small>Выписка по счёту дебетовой карты</small><b>PDF</b></div>
                <div><strong>Т-Банк, Альфа-Банк, ВТБ, Райффайзен</strong><small>История операций</small><b>Таблица</b></div>
                <div><strong>Озон Банк</strong><small>Справка о движении средств</small><b>PDF</b></div>
                <div><strong>Яндекс Пэй</strong><small>Выписка по договору</small><b>PDF</b></div>
              </div>
              <small>Скачайте выписку в PDF или таблице за весь месяц — Чек-ин сам определит банк и формат. Подойдёт файл до 10 МБ с текстом, без пароля.</small>
              {!initialMonth && <div className="bank-card bank-notice-input">
                <label htmlFor="bank-notice">Уведомление о покупке</label>
                <textarea id="bank-notice" ref={noticeInput} rows={3} maxLength={1024} autoComplete="off" spellCheck={false} />
                <button type="button" className="sheet-nav-btn" onClick={() => {
                  const input = noticeInput.current;
                  if (!input) return;
                  const raw = input.value;
                  input.value = "";
                  void preview(() => parseBankNotice(raw));
                }}>Разобрать уведомление</button>
              </div>}
              <div className="bank-privacy">Файл останется на устройстве.
                Перед сохранением вы увидите покупки и сможете сверить их с журналом.</div>
            </>
          )}
        {!review && !undo.isSuccess && batch && (
          <UndoImport key={batch.id} batch={batch} skipped={result?.skipped} onUndo={() => {
            setError("");
            undo.mutate(batch, { onError: (err) => setError(getErrorMessage(err)) });
          }} />
        )}
      </fieldset>
    </DraggableSheet>
  );
}
