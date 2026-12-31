import { t } from "../../lib/i18n.ts";
import { ReadingInput } from "../../components/ReadingInput.tsx";
import { regional } from "../../lib/regional.ts";
import { ledgerLabel, distanceLabel, volumeLabel, volumeUnit } from "../../lib/money.ts";
import { useId, useLayoutEffect, useRef, useState, type FormEvent, type RefObject } from "react";
import type { Expense, ExpenseCategory } from "@shared/types";
import { ApiError, getErrorMessage, isRetryableWriteError } from "../../lib/api.ts";
import { CATEGORIES } from "../../lib/categories.ts";
import type { ExpenseDraft } from "../../lib/draft.ts";
import { formatKopecks } from "../../lib/money.ts";
import { useCreateReceiptExpensesMutation } from "../../lib/queries.ts";
import { receiptExpenses, receiptRow, receiptTotals, type ReceiptRow } from "../../lib/receipt.ts";
import { telegramHaptic } from "../../lib/telegram.ts";
import type { ReceiptUpload } from "../../components/ExpenseFeedback.ts";
import { Sheet } from "../../ui/Sheet.tsx";
import { Icon } from "../../ui/Icon.tsx";
import type { RecognizedReceiptFields } from "./ReceiptFilePicker.tsx";
import "../../components/ReceiptExpensesSheet.css";

export interface SplitDraft {
  rows: ReceiptRow[];
  details: Parameters<typeof receiptExpenses>[1];
  confirmed: boolean;
  retry: boolean;
  tripId?: number;
}

interface ReceiptExpensesSheetProps {
  resume?: SplitDraft;
  back: RefObject<(() => void) | null>;
  draft: ExpenseDraft;
  fields?: RecognizedReceiptFields;
  file: File | null;
  idempotencyKey: string;
  tripId?: number;
  onClose: (review: SplitDraft) => void;
  onBack: (review: SplitDraft) => void;
  onSubmitting: (tripId?: number) => void;
  onSaveFailed: () => void;
  onSaved: (expense: Expense, isNew: boolean, message?: string, receipt?: ReceiptUpload) => void;
}

export function ReceiptExpensesSheet({
  draft, fields, file, idempotencyKey, tripId: initialTripId, onClose, onBack, onSubmitting, onSaveFailed, onSaved, resume, back,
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
  const [tripId] = useState(() => resume?.retry ? resume.tripId : initialTripId);
  const [error, setError] = useState("");
  const [retry, setRetry] = useState(resume?.retry ?? false);
  const [confirmed, setConfirmed] = useState(resume?.confirmed ?? false);
  const submitting = useRef(false);
  const create = useCreateReceiptExpensesMutation();
  const busy = create.isPending;
  function leave(action: (review: SplitDraft) => void) {
    if (!busy && !submitting.current) action({ rows, details, confirmed, retry, tripId });
  }
  const close = () => leave(onClose);
  const goBack = () => leave(retry ? onClose : onBack);
  useLayoutEffect(() => {
    back.current = goBack;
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
      onSubmitting(tripId);
      const body = tripId === undefined ? result.body : { items: result.body.items.map(item => ({ ...item, tripId })) };
      const { items } = await create.mutateAsync({ body, idempotencyKey });
      const first = items[0];
      if (!first) throw new Error();
      onSaved(first, true, t("ReceiptExpensesSheet.recordedForVehicleFormatKopecks", { formatKopecks: formatKopecks(included) }),
        file && first.attachmentCount === 0 ? { file, idempotencyKey } : undefined);
    } catch (err) {
      onSaveFailed();
      telegramHaptic("error");
      const uncertain = !(err instanceof ApiError) || isRetryableWriteError(err);
      setRetry(uncertain);
      setError(uncertain ? t("ReceiptExpensesSheet.noConfirmationFromTheServerYouCanRetry") : getErrorMessage(err));
    } finally {
      submitting.current = false;
    }
  }

  return (
    <Sheet
      open
      formLayout
      swipeToDismiss
      focusOnOpen
      title={t("ReceiptExpensesSheet.receiptDetails")}
      dismissDisabled={busy}
      onClose={close}
      bottomAction={error && <div className="sheet-error-box" role="alert">{error}</div>}
      leftAction={
        <button type="button" className="sheet-nav-btn left" onClick={goBack} disabled={busy}>
          {retry ? t("ReceiptExpensesSheet.close") : t("ReceiptExpensesSheet.back")}
        </button>
      }
      rightAction={
        <button type="submit" form={formId} className="sheet-nav-btn right" disabled={!canSubmit}>
          {busy ? "…" : retry ? t("ReceiptExpensesSheet.retry") : t("ReceiptExpensesSheet.save")}
        </button>
      }
    >
      <form id={formId} className="expense-sheet-form receipt-review" onSubmit={submit} noValidate>
        <div className="receipt-summary" role="status">
          <span>{t("ReceiptExpensesSheet.forVehicle")}</span>
          <strong className="tnum">{formatKopecks(included)}</strong>
          <div>
            {total !== null && <span>{t("ReceiptExpensesSheet.receiptTotal")} {formatKopecks(total)}</span>}
            <span>{t("ReceiptExpensesSheet.excluded")} {formatKopecks(excludedTotal)}</span>
          </div>
        </div>

        {fields?.items?.length ? (
          fields.needsReview && <p className="receipt-note">{t("ReceiptExpensesSheet.somePricesWereNotRecognizedCheckTheList")}</p>
        ) : (
          <p className="receipt-note">{t("ReceiptExpensesSheet.enterPricesForVehiclePurchasesYouCanExclude")}</p>
        )}
        <fieldset className="form-group receipt-lines" disabled={busy || retry}>
          <legend className="sr-only">{t("ReceiptExpensesSheet.vehiclePurchases")}</legend>
          {rows.map((row, index) => {
            const label = row.name.trim() || t("ReceiptExpensesSheet.itemValue", { value: index + 1 });
            return (
              <div key={index} className="receipt-line grid items-center gap-x-1" data-included={row.included}>
                <label className="receipt-check grid place-items-center self-stretch">
                  <input
                    type="checkbox"
                    aria-label={t("ReceiptExpensesSheet.includeLabel", { label: label })}
                    checked={row.included}
                    onChange={(event) => changeRow(index, { included: event.target.checked })}
                  />
                </label>
                <input
                  type="text"
                  aria-label={t("ReceiptExpensesSheet.itemNameValue", { value: index + 1 })}
                  className="receipt-name"
                  placeholder={t("ReceiptExpensesSheet.purchase")}
                  maxLength={500}
                  value={row.name}
                  onChange={(event) => changeRow(index, { name: event.target.value })}
                />
                <label className="receipt-price">
                  <input
                    type="text"
                    inputMode="decimal"
                    className="tnum"
                    aria-label={ledgerLabel(t("ReceiptExpensesSheet.amountInRublesLabel", { label: label }))}
                    placeholder="0"
                    value={row.amountInput}
                    onChange={(event) => changeRow(index, { amountInput: event.target.value })}
                  /> {ledgerLabel("₽")}
                </label>
                {row.included ? (
                  <select
                    aria-label={t("ReceiptExpensesSheet.categoryLabel", { label: label })}
                    value={row.category}
                    onChange={(event) => {
                      telegramHaptic("selection");
                      changeRow(index, { category: event.target.value as ExpenseCategory });
                    }}
                  >
                    {CATEGORIES.map(({ id, label }) => <option key={id} value={id}>{label}</option>)}
                  </select>
                ) : (
                  <span className="receipt-excluded">{row.personal ? t("ReceiptExpensesSheet.personal") : t("ReceiptExpensesSheet.excluded2")}</span>
                )}
                {row.included && row.category === "fuel" && (
                  <label className="receipt-volume">
                    <ReadingInput unit={regional.volume}
                      type="text"
                      inputMode="decimal"
                      aria-label={`${volumeLabel()}, ${label}`}
                      placeholder={t("ReceiptExpensesSheet.volume")}
                      value={row.litersInput}
                      onReading={reading => changeRow(index, { litersInput: reading })}
                    /> {volumeUnit()}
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
              <Icon name="plus" size={16} /> {t("ReceiptExpensesSheet.addItem")}
            </button>
          )}
        </fieldset>

        {!selected.length && <p className="receipt-note">{t("ReceiptExpensesSheet.selectThePurchasesForYourVehicle")}</p>}
        {needsCheck && (
          <label className="form-group form-cell fuel-flag">
            <span>
              {difference > 0
                ? t("ReceiptExpensesSheet.excludeRemainingFormatKopecks", { formatKopecks: formatKopecks(difference) })
                : t("ReceiptExpensesSheet.itemsExceedTheReceiptTotalByFormatKopecksI", { formatKopecks: formatKopecks(-difference) })}
            </span>
            <input type="checkbox" checked={confirmed} disabled={busy || retry} onChange={(e) => setConfirmed(e.target.checked)} />
          </label>
        )}
        <fieldset className="form-group" disabled={busy || retry} onChange={() => setError("")}>
          <label className="form-cell">
            {t("ReceiptExpensesSheet.expenseDate")}
            <input type="date" value={details.date} onChange={(e) => setDetails({ ...details, date: e.target.value })} />
          </label>
          <label className="form-cell">
            {distanceLabel(t("ReceiptExpensesSheet.odometerKm"))}
            <ReadingInput unit={regional.distance} type="text" inputMode="numeric" placeholder={t("ReceiptExpensesSheet.optional")} value={details.odometerInput}
              onReading={reading => setDetails({ ...details, odometerInput: reading })} />
          </label>
          {hasFuel && (
            <>
              <label className="form-cell fuel-flag">
                {t("ReceiptExpensesSheet.fullTank")}
                <input type="checkbox" checked={details.isFullTank} onChange={(e) => setDetails({ ...details, isFullTank: e.target.checked })} />
              </label>
              <label className="form-cell fuel-flag">
                {t("ReceiptExpensesSheet.previousFillUpMissed")}
                <input type="checkbox" checked={details.missedPrevious} onChange={(e) => setDetails({ ...details, missedPrevious: e.target.checked })} />
              </label>
            </>
          )}
        </fieldset>
        {file && <p className="receipt-note">{t("ReceiptExpensesSheet.theFullReceiptWillBeAttachedToThe")}</p>}
      </form>
    </Sheet>
  );
}
