import { t } from "../lib/i18n.ts";
import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from "react";
import type { BankEntry, Expense } from "@shared/types";
import { getErrorMessage } from "../lib/api.ts";
import { useCarScope } from "../lib/car-scope.ts";
import { getCategoryMeta } from "../lib/categories.ts";
import { formatDateRu, todayIso } from "../lib/date.ts";
import { generateIdempotencyKey } from "../lib/draft.ts";
import { formatKopecks } from "../lib/money.ts";
import { useUploadAttachmentMutation } from "../lib/queries.ts";
import { DraggableSheet } from "./DraggableSheet.tsx";

interface ReceiptBankMatchProps {
  back: RefObject<(() => void) | null>;
  entries: BankEntry[];
  file: File | null;
  onEdit: (expense: Expense) => void;
  onNew: () => void;
}

export function ReceiptBankMatch({ entries, file, onEdit, onNew, back }: ReceiptBankMatchProps) {
  const { api } = useCarScope();
  const upload = useUploadAttachmentMutation();
  const request = useRef<AbortController | null>(null);
  const [opening, setOpening] = useState<number | null>(null);
  const [error, setError] = useState("");
  const [uploadKey] = useState(generateIdempotencyKey);
  useLayoutEffect(() => {
    back.current = () => { if (!request.current) onNew(); };
    return () => { back.current = null; };
  }, [back, onNew]);
  useEffect(() => () => request.current?.abort(), []);

  async function openExisting(entry: BankEntry) {
    if (request.current) return;
    request.current = new AbortController();
    const { signal } = request.current;
    setOpening(entry.expenseId);
    setError("");
    try {
      const expense = await api.getExpense(entry.expenseId, signal);
      if (signal.aborted) return;
      if (expense.date !== entry.date || expense.amountKopecks !== entry.amountKopecks) {
        setError(t("ReceiptBankMatch.thisEntryChangedCheckTheAmountAndDate"));
        return;
      }
      if (file) await upload.mutateAsync({
        file, target: { expenseId: expense.id }, idempotencyKey: `${uploadKey}-${expense.id}`,
      });
      if (!signal.aborted) onEdit(expense);
    } catch (err) {
      if (!signal.aborted) setError(getErrorMessage(err));
    } finally {
      request.current = null;
      if (!signal.aborted) setOpening(null);
    }
  }

  return (
    <DraggableSheet open focusOnOpen title={t("ReceiptBankMatch.similarExpense")} onClose={onNew} dismissDisabled={opening !== null}>
      <p className="receipt-note">{t("ReceiptBankMatch.theReceiptDateAndAmountMatchAnExisting")}</p>
      {entries.map((entry) => (
        <div key={entry.expenseId} className="form-group maintenance-confirm">
          <p><strong>{formatKopecks(entry.amountKopecks)}</strong> · {entry.merchant || entry.comment || getCategoryMeta(entry.category).label}</p>
          <p>
            {formatDateRu(entry.date, Number(todayIso().slice(0, 4)))} {entry.time?.slice(0, 5)}
            {(entry.merchant || entry.comment) && ` · ${getCategoryMeta(entry.category).label}`}
            {entries.length > 1 && ` · №${entry.expenseId}`}
          </p>
          <button type="button" className="sheet-primary-btn" disabled={opening !== null}
            onClick={() => void openExisting(entry)}>
            {opening === entry.expenseId ? t("ReceiptBankMatch.opening") : file ? t("ReceiptBankMatch.attachReceiptAndOpen") : t("ReceiptBankMatch.openEntry")}
          </button>
        </div>
      ))}
      {error && <div role="alert" className="sheet-error-box">{error}</div>}
      <button type="button" className="maintenance-action" onClick={onNew} disabled={opening !== null}>
        {t("ReceiptBankMatch.continueWithANewExpense")}
      </button>
    </DraggableSheet>
  );
}
