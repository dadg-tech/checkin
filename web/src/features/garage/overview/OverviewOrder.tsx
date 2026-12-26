import { useId, useMemo, useState } from "react";
import { t } from "../../../lib/i18n.ts";
import { localStorageOrNull } from "../../../lib/runtime-guards.ts";

type OverviewOrder = "tasks" | "expenses";
const orders = ["tasks", "expenses"] as const;

export function useOverviewOrder(userId: number, carId: number) {
  const key = `checkin:overview-order:v1:${userId}:${carId}`;
  const initial = useMemo<OverviewOrder>(() => {
    try {
      return localStorageOrNull()?.getItem(key) === "expenses" ? "expenses" : "tasks";
    } catch {
      return "tasks";
    }
  }, [key]);
  const [selection, setSelection] = useState<{ key: string; order: OverviewOrder }>();
  const order = selection?.key === key ? selection.order : initial;
  function changeOrder(next: OverviewOrder) {
    setSelection({ key, order: next });
    try {
      localStorageOrNull()?.setItem(key, next);
    } catch {
      // The current view still honours the choice if storage is unavailable.
    }
  }
  return [order, changeOrder] as const;
}

export function OverviewOrderControl({ value, onChange }: { value: OverviewOrder; onChange: (order: OverviewOrder) => void }) {
  const name = useId();
  return (
    <fieldset className="overview-order">
      <legend>{t("OverviewTab.homeOrder")}</legend>
      <p className="overview-caption">{t("OverviewTab.homeOrderUrgentFirst")}</p>
      {orders.map(order => (
        <label key={order}>
          <input type="radio" name={name} checked={value === order} onChange={() => onChange(order)} />
          {order === "tasks" ? t("OverviewTab.homeOrderTasks") : t("OverviewTab.homeOrderExpenses")}
        </label>
      ))}
    </fieldset>
  );
}
