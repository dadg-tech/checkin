import { useId, useState } from "react";
import { formatLiters, formatWrappableKopecks as money } from "../lib/money.ts";
import { tripBudget, type TripInputs } from "../lib/trip-budget.ts";
import "../styles/trip-budget.css";

const fields = [
  ["distance", "Весь путь, км", "—"],
  ["consumption", "Расход, л/100 км", "—"],
  ["price", "Цена, ₽/л", "—"],
  ["extras", "Доплаты, ₽", "0"],
  ["people", "Человек в поездке", "1"],
] as const;

export function TripBudget() {
  const statusId = useId();
  const [values, setValues] = useState<TripInputs>({ distance: "", consumption: "", price: "", extras: "", people: "" });
  const result = tripBudget(values);

  return (
    <div className="club-trip-budget form-group">
      {fields.map(([field, label, placeholder]) => (
        <label key={field} className="form-cell">
          <span>{label}</span>
          <input
            className="tnum"
            inputMode={field === "people" ? "numeric" : "decimal"}
            placeholder={placeholder}
            autoComplete="off"
            value={values[field]}
            onChange={event => setValues({ ...values, [field]: event.currentTarget.value })}
            aria-invalid={result?.field === field || undefined}
            aria-describedby={result?.field === field ? statusId : undefined}
          />
        </label>
      ))}
      <output className="club-trip-total tnum" id={statusId}>
        {!result ? "Укажите путь, расход и цену топлива. К доплатам можно отнести платные дороги и парковки."
          : "error" in result ? result.error
          : <>
            <strong>Итого {money(result.totalKopecks)}</strong>
            <span>На дорогу нужно {result.liters < 0.005 ? "меньше 0,01 л" : formatLiters(result.liters)} топлива</span>
            {result.shareKopecks !== null && <span>На человека ≈ {money(result.shareKopecks)}</span>}
          </>}
      </output>
    </div>
  );
}
