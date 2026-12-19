import { volumeFactor } from "../lib/regional.ts";
import { t } from "../lib/i18n.ts";
import { useId, useState } from "react";
import { ledgerLabel, distanceLabel, economyUnit, volumeUnit, formatLiters, formatWrappableKopecks as money } from "../lib/money.ts";
import { tripBudget, type TripInputs } from "../lib/trip-budget.ts";
import "../styles/trip-budget.css";

const fields = [
  ["distance", distanceLabel(t("TripBudget.totalDistanceKm")), "—"],
  ["consumption", t("TripBudget.consumption") + economyUnit(), "—"],
  ["price", t("TripBudget.price") + volumeUnit(), "—"],
  ["extras", t("TripBudget.extras"), "0"],
  ["people", t("TripBudget.travelers"), "1"],
] as const;

export function TripBudget() {
  const statusId = useId();
  const [values, setValues] = useState<TripInputs>({ distance: "", consumption: "", price: "", extras: "", people: "" });
  const result = tripBudget(values);

  return (
    <div className="club-trip-budget form-group">
      {fields.map(([field, label, placeholder]) => (
        <label key={field} className="form-cell">
          <span>{ledgerLabel(label)}</span>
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
        {!result ? t("TripBudget.enterTheDistanceFuelConsumptionAndFuelPrice")
          : "error" in result ? result.error
          : <>
            <strong>{t("TripBudget.total")} {money(result.totalKopecks)}</strong>
            <span>{t("TripBudget.theTripNeeds")} {result.liters / volumeFactor < 0.005 ? t("TripBudget.lessThan001") + volumeUnit() : formatLiters(result.liters)} {t("TripBudget.ofFuel")}</span>
            {result.shareKopecks !== null && <span>{t("TripBudget.perPerson")} {money(result.shareKopecks)}</span>}
          </>}
      </output>
    </div>
  );
}
