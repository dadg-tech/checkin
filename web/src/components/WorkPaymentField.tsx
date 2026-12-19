import type { Expense, ServiceMapResponse } from "@shared/types";
import { formatDateRu, todayIso } from "../lib/date.ts";
import { useGarageAccess } from "../lib/garage-access.tsx";
import { formatWrappableKopecks as money } from "../lib/money.ts";
import { useServiceMapQuery } from "../lib/queries.ts";
import { MaintenanceField } from "./MaintenanceFormSheet.tsx";

interface Props {
  expenseId?: number;
  currentKm: number;
  onSelect: (id: number | undefined, date: string, km: string) => void;
  disabled?: boolean;
}

export function paymentLabel(expense: Expense) {
  return [formatDateRu(expense.date, 0), money(expense.amountKopecks), expense.comment || "Сервис", "#" + expense.id].join(" · ");
}

export function availablePayments(map: ServiceMapResponse | undefined): Expense[] {
  if (!map) return [];
  const excluded = new Set(map.unavailablePaymentIds);
  return map.expenses.filter(expense => !excluded.has(expense.id));
}

export function WorkPaymentField({ expenseId, currentKm, onSelect, disabled }: Props) {
  const { canChangeRecord } = useGarageAccess();
  const map = useServiceMapQuery();
  const available = availablePayments(map.data).filter(expense => canChangeRecord(expense.createdBy));
  if (map.isError && !map.data) {
    return (
      <div className="maintenance-query-state" role="status">
        Не удалось загрузить платежи за сервис
        <button type="button" className="section-action" onClick={() => void map.refetch()}>Повторить</button>
      </div>
    );
  }
  if (!available.length && !expenseId) return null;
  const missing = !!expenseId && !available.some(expense => expense.id === expenseId);

  function choose(id: string) {
    const payment = available.find(expense => expense.id === Number(id));
    const today = todayIso();
    const date = payment?.date ?? today;
    const km = payment?.odometerKm ?? (date === today ? currentKm : 0);
    onSelect(payment?.id, date, km > 0 ? String(km) : "");
  }

  return (
    <>
      <MaintenanceField label="Платёж за работу" error={missing ? "Платёж недоступен. Выберите другой." : undefined}>
        {attrs => (
          <select {...attrs} value={expenseId ?? ""} disabled={disabled} onChange={event => choose(event.target.value)}>
            <option value="">Новая оплата или без оплаты</option>
            {missing && <option value={expenseId} disabled>Недоступный платёж</option>}
            {available.map(expense => (
              <option key={expense.id} value={expense.id}>{paymentLabel(expense)}</option>
            ))}
          </select>
        )}
      </MaintenanceField>
      {expenseId && !missing && <p className="maintenance-note">Свяжем работу с этим платежом. Сумма расходов не изменится.</p>}
    </>
  );
}
