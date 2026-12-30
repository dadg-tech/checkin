import { t } from "../lib/i18n.ts";
export interface EmptyExpenseActionsProps {
  onOpenReceipt?: () => void;
  onOpenLastOrder?: () => void;
  onOpenBank?: () => void;
  onAddExpense?: () => void;
}

export function EmptyExpenseActions({ onOpenReceipt, onOpenLastOrder, onOpenBank, onAddExpense }: EmptyExpenseActionsProps) {
  return (
    <div className="empty-actions flex flex-wrap justify-center gap-2">
      {onOpenReceipt && <button type="button" className="empty-cta" onClick={onOpenReceipt}>{t("EmptyExpenseActions.receiptPhoto")}</button>}
      {onOpenLastOrder && <button type="button" className="empty-cta secondary" onClick={onOpenLastOrder}>{t("EmptyExpenseActions.workOrder")}</button>}
      {onOpenBank && <button type="button" className="empty-cta secondary" onClick={onOpenBank}>{t("EmptyExpenseActions.statement")}</button>}
      {onAddExpense && <button type="button" className="empty-cta secondary" onClick={onAddExpense}>{t("EmptyExpenseActions.manual")}</button>}
    </div>
  );
}
