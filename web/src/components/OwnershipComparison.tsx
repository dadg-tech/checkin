import { useState } from "react";
import { useCarScope } from "../lib/car-scope.ts";
import { t } from "../lib/i18n.ts";
import { distanceLabel, formatWrappableKopecks as money } from "../lib/money.ts";
import { ownershipEstimate, parseEstimate, runningDefaults } from "../lib/ownership-comparison.ts";
import { distanceFactor } from "../lib/regional.ts";
import type { TcoSimulationResult } from "../lib/tco-simulator.ts";
import "./OwnershipComparison.css";

type Props = { projection: TcoSimulationResult; plannedTotal?: number };
type Inputs = Partial<Record<"value" | "resale" | "running" | "insurance" | "fees" | "balance" | "rate" | "term", string>> & { financed?: boolean };
type Defaults = ReturnType<typeof runningDefaults>;

function readInputs(inputs: Inputs, defaults?: Defaults) {
  const valueToday = parseEstimate(inputs.value ?? "");
  const resaleValue = parseEstimate(inputs.resale ?? "");
  const annualRunning = inputs.running?.trim() ? parseEstimate(inputs.running) : defaults?.annualRunning ?? null;
  const annualInsurance = inputs.insurance?.trim() ? parseEstimate(inputs.insurance) : defaults?.annualInsurance ?? null;
  const fees = parseEstimate(inputs.fees?.trim() || "0");
  const balance = inputs.financed ? parseEstimate(inputs.balance ?? "") : 0;
  const rate = inputs.financed ? parseEstimate(inputs.rate ?? "") : 0;
  const months = /^\d{1,3}$/.test(inputs.term ?? "") ? Number(inputs.term) : 0;
  const invalid = {
    value: valueToday === null, resale: resaleValue === null, running: annualRunning === null,
    insurance: annualInsurance === null, fees: fees === null, balance: balance === null,
    rate: rate === null || rate > 10_000, term: !!inputs.financed && (months < 1 || months > 600),
  };
  const estimate = valueToday === null || resaleValue === null || annualRunning === null || annualInsurance === null ||
    fees === null || balance === null || rate === null || invalid.rate || invalid.term ? null : {
      valueToday, resaleValue, annualRunning, annualInsurance, fees,
      loan: inputs.financed ? { balance, ratePercent: rate / 100, months } : undefined,
    };
  return { invalid, estimate };
}

function ScenarioFields({ inputs, onChange, defaults, invalid }: {
  inputs: Inputs;
  onChange: (next: Inputs) => void;
  defaults?: Defaults;
  invalid: ReturnType<typeof readInputs>["invalid"];
}) {
  const field = (name: keyof typeof invalid, label: string, fallback?: number) => (
    <label>
      {label}
      <input type="text" inputMode={name === "term" ? "numeric" : "decimal"} autoComplete="off"
        required={fallback === undefined} placeholder={fallback === undefined ? undefined : money(fallback)}
        value={inputs[name] ?? ""} aria-invalid={!!inputs[name] && invalid[name]}
        onChange={e => onChange({ ...inputs, [name]: e.target.value })} />
      {inputs[name] && invalid[name] && <span role="alert">
        {name === "term" || name === "rate" ? t("OwnershipComparison.checkTheAllowedRange") :
          t("OwnershipComparison.enterUpToTenDigitsAndUpTo")}
      </span>}
    </label>
  );
  return (
    <fieldset>
      <legend>{defaults ? t("OwnershipComparison.keep") : t("OwnershipComparison.replace")}</legend>
      {field("value", defaults ? t("OwnershipComparison.saleValueToday") : t("OwnershipComparison.purchasePrice"))}
      {field("resale", t("OwnershipComparison.resaleAtPeriodEnd"))}
      {field("running", t("OwnershipComparison.annualRunningCostsAndTax"), defaults?.annualRunning)}
      {field("insurance", t("OwnershipComparison.annualInsuranceAndDocuments"), defaults?.annualInsurance)}
      {field("fees", t("OwnershipComparison.oneTimeCostsAndFees"), 0)}
      <label className="ownership-loan">
        <input type="checkbox" checked={!!inputs.financed}
          onChange={e => onChange({ ...inputs, financed: e.target.checked })} />
        {t("OwnershipComparison.includeLoanInterest")}
      </label>
      {inputs.financed && <>
        {field("balance", defaults ? t("OwnershipComparison.outstandingPrincipal") : t("OwnershipComparison.amountBorrowed"))}
        {field("rate", t("OwnershipComparison.annualRate0100"))}
        {field("term", t("OwnershipComparison.remainingMonths1600"))}
      </>}
    </fieldset>
  );
}

function ComparisonForm({ projection, plannedTotal }: Props) {
  const [keep, setKeep] = useState<Inputs>({});
  const [replace, setReplace] = useState<Inputs>({});
  const [taxIncluded, setTaxIncluded] = useState(true);
  const [usePlan, setUsePlan] = useState(false);
  const defaults = runningDefaults(usePlan && plannedTotal != null
    ? { ...projection, annualTotalKopecks: plannedTotal } : projection, taxIncluded);
  const left = readInputs(keep, defaults);
  const right = readInputs(replace);
  const calculate = (model: typeof left) => model.estimate &&
    ownershipEstimate(model.estimate, projection.horizonYears, projection.annualKm);
  const current = calculate(left);
  const alternative = calculate(right);
  const delta = current && alternative ? current.total - alternative.total : null;
  const rows = [
    ["running", t("OwnershipComparison.runningCostsAndTax")],
    ["insurance", t("OwnershipComparison.insuranceAndDocuments")],
    ["depreciation", t("OwnershipComparison.depreciation")],
    ["interest", t("OwnershipComparison.interest")],
    ["fees", t("OwnershipComparison.oneTimeCosts")],
    ["total", t("OwnershipComparison.totalForPeriod")],
    ["monthly", t("OwnershipComparison.monthlyAverage")],
    ["perKm", distanceLabel(t("OwnershipComparison.costPerKm"))],
  ] as const;
  const renderAmount = (result: typeof current, key: (typeof rows)[number][0]) => {
    if (!result) return "—";
    return key === "perKm" ? money(Math.round(result[key] * distanceFactor), { alwaysShowKopecks: true }) : money(result[key]);
  };
  return (
    <>
      {plannedTotal != null && !keep.running?.trim() && (
        <label><input type="checkbox" checked={usePlan} onChange={event => setUsePlan(event.target.checked)} />
          {t("OwnershipComparison.servicePlan")}
        </label>
      )}
      {projection.insuranceAnnualKopecks > 0 && projection.annualTaxKopecks > 0 && !keep.running?.trim() &&
        <label><input type="checkbox" checked={taxIncluded} onChange={event => setTaxIncluded(event.target.checked)} />
          {t("OwnershipComparison.taxIncluded")}
        </label>}
      <div className="ownership-fields grid gap-3">
        <ScenarioFields inputs={keep} onChange={setKeep} defaults={defaults} invalid={left.invalid} />
        <ScenarioFields inputs={replace} onChange={setReplace} invalid={right.invalid} />
      </div>
      {(!current || !alternative) && <p className="expenses-meta">
        {t("OwnershipComparison.fillInFieldsWithoutPlaceholdersEnterNonnegativeAmounts")}
      </p>}
      {(current || alternative) && <table className="tnum">
        <caption>{t("OwnershipComparison.ownershipCostOverTheSelectedPeriod")}</caption>
        <thead><tr><th scope="col">{t("OwnershipComparison.item")}</th><th scope="col">{t("OwnershipComparison.keep")}</th><th scope="col">{t("OwnershipComparison.replace")}</th></tr></thead>
        <tbody>{rows.map(([key, label]) =>
          <tr key={key} className={key === "total" ? "ownership-total" : undefined}>
            <th scope="row">{label}</th><td>{renderAmount(current, key)}</td><td>{renderAmount(alternative, key)}</td>
          </tr>)}</tbody>
      </table>}
      <output aria-live="polite">
        {delta !== null && (delta === 0 ? t("OwnershipComparison.bothOptionsCostTheSame") :
          <>{delta > 0 ? t("OwnershipComparison.savingsFromReplacing") : t("OwnershipComparison.savingsFromKeeping")} · {money(Math.abs(delta))}</>)}
      </output>
      <button type="button" onClick={() => { setKeep({}); setReplace({}); setUsePlan(false); setTaxIncluded(true); }}>{t("OwnershipComparison.resetComparison")}</button>
    </>
  );
}

export function OwnershipComparison({ projection, plannedTotal }: Props) {
  const { currency, userId, carId } = useCarScope();
  return (
    <details className="ownership-comparison tco-simulator-more">
      <summary>{t("OwnershipComparison.keepOrReplaceYourCar")}</summary>
      <p className="expenses-meta">
        {currency} · {projection.horizonYears * 12} {t("OwnershipComparison.months")} · {t("OwnershipComparison.bothCarsUseThePeriodAndDistanceAbove")}
      </p>
      <p className="expenses-meta">
        {t("OwnershipComparison.annualAmountsForYourCarComeFromThe")}
      </p>
      <p className="expenses-meta">
        {t("OwnershipComparison.depreciationIsTodaySValueLessResaleOnly")}
      </p>
      <ComparisonForm key={[userId, carId, currency, projection.horizonYears].join(":")} projection={projection} plannedTotal={plannedTotal} />
    </details>
  );
}
