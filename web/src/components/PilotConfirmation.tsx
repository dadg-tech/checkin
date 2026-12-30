import { ledgerLabel } from "../lib/money.ts";
import { ReadingInput } from "./ReadingInput.tsx";
import { regional, fromMetric } from "../lib/regional.ts";
import { distanceLabel } from "../lib/money.ts";
import { t } from "../lib/i18n.ts";
import { useState } from "react";
import type { Expense, PilotConfirm, PilotReport, PilotRequest, SupplyUse } from "@shared/types";
import { useGarageAccess } from "../lib/garage-access.tsx";
import { formatKopecks, kopecksToInputString, parseOdometerKm } from "../lib/money.ts";
import { visitPayments, type PaymentDraft, type VisitCost } from "../lib/pilot-visit.ts";
import { useServiceMapQuery } from "../lib/queries.ts";
import { formatSupplyQuantity, parseSupplyQuantity, supplyQuantityInput } from "../lib/supplies.ts";
import { availablePayments, paymentLabel } from "./WorkPaymentField.tsx";

interface Props {
  request: PilotRequest;
  report: PilotReport;
  cost: VisitCost;
  changed: boolean;
  disabled: boolean;
  odometerKm: number;
  submit: (input: PilotConfirm) => void;
}

export function PilotConfirmation(props: Props) {
  return props.request.kind === "maintenance" || props.request.kind === "issue"
    ? <RepairConfirmation {...props} /> : <Confirmation {...props} changed={false} />;
}

function RepairConfirmation(props: Props) {
  const { canChangeRecord } = useGarageAccess();
  const map = useServiceMapQuery();
  const available = availablePayments(map.data).filter(expense => canChangeRecord(expense.createdBy));
  return (
    <>
      {map.isError && <div role="alert">
        {t("PilotConfirmation.couldNotCheckPaymentsInTheLog")}<button type="button" onClick={() => void map.refetch()}>{t("PilotConfirmation.retry")}</button>
      </div>}
      {map.isLoading && <p role="status">{t("PilotConfirmation.checkingPaymentsInTheLog")}</p>}
      <Confirmation {...props} available={available} disabled={props.disabled || map.isError || map.isLoading} />
    </>
  );
}

function PaymentFields({ available, rows, setRows, disabled }: {
  available: Expense[];
  rows: PaymentDraft[];
  setRows: (rows: PaymentDraft[]) => void;
  disabled: boolean;
}) {
  return (
    <>
      <strong>{t("PilotConfirmation.actualPayments")}</strong>
      <p>{t("PilotConfirmation.payPartnersDirectlyIfYouVeAlreadyLogged")}</p>
      {rows.map((row, i) => {
        const replace = (next: PaymentDraft) => setRows(rows.map((item, index) => i === index ? next : item));
        const selected = available.find(item => item.id === row.expenseId);
        const missing = !!row.expenseId && (!selected || kopecksToInputString(selected.amountKopecks) !== row.amount);
        return (
          <div className="pilot-card-payment grid grid-cols-1 gap-2" key={i}>
            <div className="pilot-card-line flex items-baseline flex-wrap justify-between">
              <b>{t("PilotConfirmation.payment")}{i + 1}</b>
              {rows.length > 1 && <button type="button" aria-label={t("PilotConfirmation.removePaymentValue", { value: i + 1 })} disabled={disabled}
                onClick={() => setRows(rows.filter((_, index) => index !== i))}>{t("PilotConfirmation.remove")}</button>}
            </div>
            {available.length || missing ? (
              <select aria-label={t("PilotConfirmation.paymentValue", { value: i + 1 })} value={missing ? "stale" : row.expenseId ?? ""} disabled={disabled}
                onChange={event => {
                  const existing = available.find(item => item.id === Number(event.target.value));
                  replace(existing ? { expenseId: existing.id, amount: kopecksToInputString(existing.amountKopecks) } : { amount: row.amount });
                }}>
                <option value="">{t("PilotConfirmation.newExpense")}</option>
                {missing && <option value="stale" disabled>{t("PilotConfirmation.selectThePaymentAgain")}</option>}
                {available.map(expense => (
                  <option value={expense.id} key={expense.id}
                    disabled={rows.some((item, index) => index !== i && item.expenseId === expense.id)}>
                    {paymentLabel(expense)}
                  </option>
                ))}
              </select>
            ) : null}
            {row.expenseId ? (
              selected && <p>{paymentLabel(selected)}</p>
            ) : (
              <label className="pilot-card-input grid items-center gap-2">
                {ledgerLabel(t("PilotConfirmation.newExpense2"))}
                <input inputMode="decimal" aria-label={ledgerLabel(t("PilotConfirmation.paymentValueAmount", { value: i + 1 }))} disabled={disabled} value={row.amount}
                  onChange={event => replace({ amount: event.target.value })} />
              </label>
            )}
          </div>
        );
      })}
      {rows.length < 20 && <button type="button" disabled={disabled}
        onClick={() => setRows([...rows, { amount: "" }])}>{t("PilotConfirmation.addPayment")}</button>}
    </>
  );
}

function Confirmation({ request, report, cost, changed, disabled, odometerKm, submit, available }: Props & { available?: Expense[] }) {
  const canUseStock = request.booking?.mode === "basket" || request.booking?.mode === "original";
  const stock = canUseStock ? request.needs.filter(need => need.supplyId && need.fromStock) : [];
  const [amounts, setAmounts] = useState(() => stock.map(need => supplyQuantityInput({ unit: need.unit, quantity: need.fromStock! })));
  const [km, setKm] = useState("");
  const [error, setError] = useState("");
  const [accepted, setAccepted] = useState(false);
  const [rows, setRows] = useState<PaymentDraft[]>(() => [report.amountKopecks, ...cost.shops.values()]
    .map(amount => ({ amount: kopecksToInputString(amount) })));
  const result = available && visitPayments(rows, available, report.date);
  const matches = result?.payments.filter(payment => payment.expectedMatches) ?? [];
  const matchingIds = available?.filter(e => e.date === report.date && matches.some(p => p.amountKopecks === e.amountKopecks)).map(e => e.id);
  const review = matches.length > 0 ? JSON.stringify([rows, matchingIds]) : "";
  const [acceptedMatches, setAcceptedMatches] = useState("");
  const difference = result && report.amountKopecks + cost.external - result.linked - result.created;
  const ready = !disabled && (!available || difference === 0) && (!changed || accepted) && (!review || acceptedMatches === review);

  function confirm() {
    if (!ready) return;
    const supplies: SupplyUse[] = [];
    for (const [i, need] of stock.entries()) {
      const value = amounts[i]!.trim();
      if (!value || value === "0") continue;
      const quantity = parseSupplyQuantity(value, need.unit);
      if (!quantity || quantity > need.fromStock!) {
        const maximum = formatSupplyQuantity({ unit: need.unit, quantity: need.fromStock! });
        setError(t("PilotConfirmation.nameEnterAValueFrom0ToMaximum", { name: need.name, maximum: maximum }));
        return;
      }
      supplies.push({ supplyId: need.supplyId!, quantity });
    }
    const odometer = parseOdometerKm(km);
    if (km.trim() && !odometer) {
      setError(t("PilotConfirmation.enterAWholeNumberOdometerReadingFrom1"));
      return;
    }
    setError("");
    submit({ report, supplies, odometerKm: odometer ?? undefined, payments: result?.payments, acceptChanges: changed || undefined });
  }

  return (
    <div className="pilot-card-stack">
      {available && (
        <>
          <PaymentFields available={available} rows={rows} setRows={setRows} disabled={disabled} />
          {review && (
            <div className="pilot-card-terms">
              <p>{t("PilotConfirmation.theLogHasMatchingPaymentsOnTheVisit")}{matches.map(p => formatKopecks(p.amountKopecks)).join(", ")}{t("PilotConfirmation.selectThemAboveOrConfirmTheNewPayments")}</p>
              <label className="pilot-card-consent flex items-center gap-2.5">
                <input type="checkbox" disabled={disabled} checked={acceptedMatches === review}
                  onChange={event => setAcceptedMatches(event.target.checked ? review : "")} />
                {t("PilotConfirmation.theseAreSeparateExpenses")}
              </label>
            </div>
          )}
          {!result ? <p role="alert">{t("PilotConfirmation.checkTheAmountsAndAvailablePaymentsIfA")}</p> : (
            <div aria-live="polite">
              <div className="pilot-card-line flex items-baseline flex-wrap justify-between"><span>{t("PilotConfirmation.alreadyInTheLog")}</span><b>{formatKopecks(result.linked)}</b></div>
              <div className="pilot-card-line flex items-baseline flex-wrap justify-between"><span>{t("PilotConfirmation.toBeAddedToExpenses")}</span><b>{formatKopecks(result.created)}</b></div>
              {difference ? <p className="pilot-card-warning">{difference > 0 ? t("PilotConfirmation.shortfall") : t("PilotConfirmation.excess")} · {formatKopecks(Math.abs(difference))}</p> : null}
            </div>
          )}
        </>
      )}
      {stock.length > 0 && <strong>{t("PilotConfirmation.deductFromGarageStock")}</strong>}
      {stock.map((need, i) => (
        <label key={need.supplyId} className="pilot-card-input grid items-center gap-2">
          {need.name}, {need.unit === "ml" ? t("PilotConfirmation.l") : t("PilotConfirmation.pcs")}
          <input inputMode={need.unit === "ml" ? "decimal" : "numeric"} disabled={disabled} value={amounts[i]}
            onChange={(event) => setAmounts(amounts.map((amount, index) => index === i ? event.target.value : amount))} />
        </label>
      ))}
      <label className="pilot-card-input grid items-center gap-2">
        {distanceLabel(t("PilotConfirmation.odometerAtVisitKmOptional"))}
        <ReadingInput unit={regional.distance} inputMode="numeric" value={km} disabled={disabled} placeholder={odometerKm ? t("PilotConfirmation.previousReadingFromMetric", { fromMetric: fromMetric(String(odometerKm), regional.distance) }) : t("PilotConfirmation.optional")}
          onReading={reading => setKm(reading)} />
      </label>
      {changed && <label className="pilot-card-consent flex items-center gap-2.5">
        <input type="checkbox" checked={accepted} disabled={disabled} onChange={event => setAccepted(event.target.checked)} />
        {t("PilotConfirmation.iConfirmTheWorkOrderChangesAndTotal")}{formatKopecks(report.amountKopecks + cost.external)}
      </label>}
      {error && <p role="alert">{error}</p>}
      <button type="button" className="pilot-card-primary" disabled={!ready} onClick={confirm}>{t("PilotConfirmation.confirmAndSaveToGarage")}</button>
    </div>
  );
}
