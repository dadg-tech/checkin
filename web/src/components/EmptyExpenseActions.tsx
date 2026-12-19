import { t } from "../lib/i18n.ts";
export interface EmptyExpenseActionsProps {
  onOpenReceipt?: () => void;
  onOpenLastOrder?: () => void;
  onOpenBank?: () => void;
  onAddExpense?: () => void;
}

export function EmptyExpenseActions({ onOpenReceipt, onOpenLastOrder, onOpenBank, onAddExpense }: EmptyExpenseActionsProps) {
  return (
    <div className="empty-actions">
      {onOpenReceipt && <button type="button" className="empty-cta" onClick={onOpenReceipt}>{t("Фото чека", "Receipt photo")}</button>}
      {onOpenLastOrder && <button type="button" className="empty-cta secondary" onClick={onOpenLastOrder}>{t("Заказ-наряд", "Work order")}</button>}
      {onOpenBank && <button type="button" className="empty-cta secondary" onClick={onOpenBank}>{t("Выписка", "Statement")}</button>}
      {onAddExpense && <button type="button" className="empty-cta secondary" onClick={onAddExpense}>{t("Вручную", "Manual")}</button>}
    </div>
  );
}
