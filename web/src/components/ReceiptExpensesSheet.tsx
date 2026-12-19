import { useId, useLayoutEffect, useRef, useState, type FormEvent, type RefObject } from "react";
import type { Expense, ExpenseCategory } from "@shared/types";
import { ApiError, getErrorMessage } from "../lib/api.ts";
import { CATEGORIES } from "../lib/categories.ts";
import type { ExpenseDraft } from "../lib/draft.ts";
import { formatKopecks } from "../lib/money.ts";
import { useCreateReceiptExpensesMutation } from "../lib/queries.ts";
import { receiptExpenses, receiptRow, receiptTotals, type ReceiptRow } from "../lib/receipt.ts";
import { telegramHaptic } from "../lib/telegram.ts";
import type { ReceiptUpload } from "./ExpenseFeedback.ts";
import { DraggableSheet } from "./DraggableSheet.tsx";
import { PlusIcon } from "./Icons.tsx";
import type { RecognizedReceiptFields } from "./ReceiptFilePicker.tsx";
import "./ReceiptExpensesSheet.css";

export interface SplitDraft {
  rows: ReceiptRow[];
  details: Parameters<typeof receiptExpenses>[1];
  confirmed: boolean;
  retry: boolean;
}

interface ReceiptExpensesSheetProps {
  resume?: SplitDraft;
  back: RefObject<(() => void) | null>;
  draft: ExpenseDraft;
  fields?: RecognizedReceiptFields;
  file: File | null;
  idempotencyKey: string;
  onClose: (review: SplitDraft) => void;
  onBack: () => void;
  onSubmitting: () => void;
  onSaveFailed: () => void;
  onSaved: (expense: Expense, isNew: boolean, message?: string, receipt?: ReceiptUpload) => void;
}

export function ReceiptExpensesSheet({
  draft, fields, file, idempotencyKey, onClose, onBack, onSubmitting, onSaveFailed, onSaved, resume, back,
}: ReceiptExpensesSheetProps) {
  const formId = useId();
  const [rows, setRows] = useState(() => {
    if (resume) return resume.rows;
    if (fields?.items?.length) return fields.items.map(receiptRow);
    return [{ ...receiptRow(), category: draft.category, name: draft.comment, litersInput: draft.litersInput }];
  });
  const [details, setDetails] = useState(resume?.details ?? {
    date: draft.date,
    source: fields?.source ?? "photo",
    odometerInput: draft.odometerInput,
    isFullTank: draft.isFullTank,
    missedPrevious: draft.missedPrevious,
  });
  const [error, setError] = useState("");
  const [retry, setRetry] = useState(resume?.retry ?? false);
  const [confirmed, setConfirmed] = useState(resume?.confirmed ?? false);
  const submitting = useRef(false);
  const create = useCreateReceiptExpensesMutation();
  const busy = create.isPending;
  function close() {
    if (!busy && !submitting.current) onClose({ rows, details, confirmed, retry });
  }
  useLayoutEffect(() => {
    back.current = close;
    return () => { back.current = null; };
  });
  const total = fields?.amountKopecks ?? null;
  const { included, excluded, difference } = receiptTotals(rows, total);
  const excludedTotal = excluded + (confirmed ? Math.max(0, difference ?? 0) : 0);
  const selected = rows.filter((row) => row.included);
  const hasFuel = selected.some((row) => row.category === "fuel");
  const needsCheck = difference !== null && difference !== 0;
  const canSubmit = !busy && included > 0 && (!needsCheck || confirmed);

  function changeRow(index: number, patch: Partial<ReceiptRow>) {
    setRows((previous) => previous.map((row, i) => i === index ? { ...row, ...patch } : row));
    setConfirmed(false);
    setError("");
  }

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (submitting.current || !canSubmit) return;
    const result = receiptExpenses(rows, details);
    if (!result.ok) {
      onSaveFailed();
      telegramHaptic("error");
      setError(result.error);
      return;
    }
    submitting.current = true;
    setError("");
    try {
      onSubmitting();
      const { items } = await create.mutateAsync({ body: result.body, idempotencyKey });
      const first = items[0];
      if (!first) throw new Error();
      onSaved(first, true, `На машину записано ${formatKopecks(included)}`,
        file && first.attachmentCount === 0 ? { file, idempotencyKey } : undefined);
    } catch (err) {
      onSaveFailed();
      telegramHaptic("error");
      const uncertain = !(err instanceof ApiError) || err.status >= 500;
      setRetry(uncertain);
      setError(uncertain ? "Нет подтверждения от сервера. Повторите отправку, дублей не будет." : getErrorMessage(err));
    } finally {
      submitting.current = false;
    }
  }

  return (
    <DraggableSheet
      open
      formLayout
      swipeToDismiss
      focusOnOpen
      title="Разбор чека"
      dismissDisabled={busy}
      onClose={close}
      bottomAction={error && <div className="sheet-error-box" role="alert">{error}</div>}
      leftAction={
        <button type="button" className="sheet-nav-btn left" onClick={retry ? close : onBack} disabled={busy}>
          {retry ? "Закрыть" : "Назад"}
        </button>
      }
      rightAction={
        <button type="submit" form={formId} className="sheet-nav-btn right" disabled={!canSubmit}>
          {busy ? "…" : retry ? "Повторить" : "Сохранить"}
        </button>
      }
    >
      <form id={formId} className="expense-sheet-form receipt-review" onSubmit={submit} noValidate>
        <div className="receipt-summary" role="status">
          <span>На машину</span>
          <strong className="tnum">{formatKopecks(included)}</strong>
          <div>
            {total !== null && <span>Весь чек {formatKopecks(total)}</span>}
            <span>Исключено {formatKopecks(excludedTotal)}</span>
          </div>
        </div>

        {fields?.items?.length ? (
          fields.needsReview && <p className="receipt-note">Часть цен не распознана. Проверьте список и добавьте пропущенные покупки.</p>
        ) : (
          <p className="receipt-note">Введите цены покупок для машины. Остаток можно исключить.</p>
        )}
        <fieldset className="form-group receipt-lines" disabled={busy || retry}>
          <legend className="sr-only">Покупки для машины</legend>
          {rows.map((row, index) => {
            const label = row.name.trim() || `Позиция ${index + 1}`;
            return (
              <div key={index} className="receipt-line" data-included={row.included}>
                <label className="receipt-check">
                  <input
                    type="checkbox"
                    aria-label={`Учесть ${label}`}
                    checked={row.included}
                    onChange={(event) => changeRow(index, { included: event.target.checked })}
                  />
                </label>
                <input
                  type="text"
                  aria-label={`Название позиции ${index + 1}`}
                  className="receipt-name"
                  placeholder="Покупка"
                  maxLength={500}
                  value={row.name}
                  onChange={(event) => changeRow(index, { name: event.target.value })}
                />
                <label className="receipt-price">
                  <input
                    type="text"
                    inputMode="decimal"
                    className="tnum"
                    aria-label={`Сумма в рублях, ${label}`}
                    placeholder="0"
                    value={row.amountInput}
                    onChange={(event) => changeRow(index, { amountInput: event.target.value })}
                  /> ₽
                </label>
                {row.included ? (
                  <select
                    aria-label={`Категория, ${label}`}
                    value={row.category}
                    onChange={(event) => {
                      telegramHaptic("selection");
                      changeRow(index, { category: event.target.value as ExpenseCategory });
                    }}
                  >
                    {CATEGORIES.map(({ id, label }) => <option key={id} value={id}>{label}</option>)}
                  </select>
                ) : (
                  <span className="receipt-excluded">{row.personal ? "Личное" : "Не учтено"}</span>
                )}
                {row.included && row.category === "fuel" && (
                  <label className="receipt-volume">
                    <input
                      type="text"
                      inputMode="decimal"
                      aria-label={`Литры, ${label}`}
                      placeholder="Объём"
                      value={row.litersInput}
                      onChange={(event) => changeRow(index, { litersInput: event.target.value })}
                    /> л
                  </label>
                )}
              </div>
            );
          })}
          {rows.length < 50 && (
            <button type="button" className="disclosure-btn" onClick={() => {
              setRows([...rows, receiptRow()]);
              setConfirmed(false);
              setError("");
            }}>
              <PlusIcon /> Добавить позицию
            </button>
          )}
        </fieldset>

        {!selected.length && <p className="receipt-note">Отметьте покупки, которые относятся к машине.</p>}
        {needsCheck && (
          <label className="form-group form-cell fuel-flag">
            <span>
              {difference > 0
                ? `Не учитывать остаток ${formatKopecks(difference)}`
                : `Сумма позиций больше итога на ${formatKopecks(-difference)}. Суммы проверены`}
            </span>
            <input type="checkbox" checked={confirmed} disabled={busy || retry} onChange={(e) => setConfirmed(e.target.checked)} />
          </label>
        )}
        <fieldset className="form-group" disabled={busy || retry} onChange={() => setError("")}>
          <label className="form-cell">
            Дата расхода
            <input type="date" value={details.date} onChange={(e) => setDetails({ ...details, date: e.target.value })} />
          </label>
          <label className="form-cell">
            Пробег, км
            <input type="text" inputMode="numeric" placeholder="необязательно" value={details.odometerInput}
              onChange={(e) => setDetails({ ...details, odometerInput: e.target.value })} />
          </label>
          {hasFuel && (
            <>
              <label className="form-cell fuel-flag">
                Полный бак
                <input type="checkbox" checked={details.isFullTank} onChange={(e) => setDetails({ ...details, isFullTank: e.target.checked })} />
              </label>
              <label className="form-cell fuel-flag">
                Предыдущая заправка пропущена
                <input type="checkbox" checked={details.missedPrevious} onChange={(e) => setDetails({ ...details, missedPrevious: e.target.checked })} />
              </label>
            </>
          )}
        </fieldset>
        {file && <p className="receipt-note">Весь чек прикрепится к первой отмеченной покупке.</p>}
      </form>
    </DraggableSheet>
  );
}
