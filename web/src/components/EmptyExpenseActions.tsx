export interface EmptyExpenseActionsProps {
  onOpenReceipt?: () => void;
  onOpenLastOrder?: () => void;
  onOpenBank?: () => void;
  onAddExpense?: () => void;
}

export function EmptyExpenseActions({ onOpenReceipt, onOpenLastOrder, onOpenBank, onAddExpense }: EmptyExpenseActionsProps) {
  return (
    <div className="empty-actions">
      {onOpenReceipt && <button type="button" className="empty-cta" onClick={onOpenReceipt}>Фото чека</button>}
      {onOpenLastOrder && <button type="button" className="empty-cta secondary" onClick={onOpenLastOrder}>Заказ-наряд</button>}
      {onOpenBank && <button type="button" className="empty-cta secondary" onClick={onOpenBank}>Выписка</button>}
      {onAddExpense && <button type="button" className="empty-cta secondary" onClick={onAddExpense}>Вручную</button>}
    </div>
  );
}
