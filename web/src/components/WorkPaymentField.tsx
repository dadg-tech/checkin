import type { Expense, ServiceMapResponse } from "@shared/types";
import { formatDateRu, todayIso } from "../lib/date.ts";
import { useGarageAccess } from "../lib/garage-access.tsx";
import { t } from "../lib/i18n.ts";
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
  return [formatDateRu(expense.date, 0), money(expense.amountKopecks), expense.comment || t("Service.service"), "#" + expense.id].join(" · ");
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
        {t("WorkPaymentField.loadError")}
        <button type="button" className="section-action" onClick={() => void map.refetch()}>{t("Service.retry")}</button>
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
      <MaintenanceField label={t("WorkPaymentField.payment")} error={missing ? t("WorkPaymentField.chooseAnother") : undefined}>
        {attrs => (
          <select {...attrs} value={expenseId ?? ""} disabled={disabled} onChange={event => choose(event.target.value)}>
            <option value="">{t("WorkPaymentField.newOrNone")}</option>
            {missing && <option value={expenseId} disabled>{t("WorkPaymentField.unavailable")}</option>}
            {available.map(expense => (
              <option key={expense.id} value={expense.id}>{paymentLabel(expense)}</option>
            ))}
          </select>
        )}
      </MaintenanceField>
      {expenseId && !missing && <p className="maintenance-note">{t("WorkPaymentField.linkHint")}</p>}
    </>
  );
}
