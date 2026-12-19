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
        Не удалось проверить платежи в журнале. <button type="button" onClick={() => void map.refetch()}>Повторить</button>
      </div>}
      {map.isLoading && <p role="status">Проверяем платежи в журнале…</p>}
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
      <strong>Фактические платежи</strong>
      <p>Платите партнёрам напрямую. Если расход уже в журнале, выберите его вместо нового.</p>
      {rows.map((row, i) => {
        const replace = (next: PaymentDraft) => setRows(rows.map((item, index) => i === index ? next : item));
        const selected = available.find(item => item.id === row.expenseId);
        const missing = !!row.expenseId && (!selected || kopecksToInputString(selected.amountKopecks) !== row.amount);
        return (
          <div className="pilot-card-payment" key={i}>
            <div className="pilot-card-line">
              <b>Платёж {i + 1}</b>
              {rows.length > 1 && <button type="button" aria-label={`Убрать платёж ${i + 1}`} disabled={disabled}
                onClick={() => setRows(rows.filter((_, index) => index !== i))}>Убрать</button>}
            </div>
            {available.length || missing ? (
              <select aria-label={`Платёж ${i + 1}`} value={missing ? "stale" : row.expenseId ?? ""} disabled={disabled}
                onChange={event => {
                  const existing = available.find(item => item.id === Number(event.target.value));
                  replace(existing ? { expenseId: existing.id, amount: kopecksToInputString(existing.amountKopecks) } : { amount: row.amount });
                }}>
                <option value="">Новый расход</option>
                {missing && <option value="stale" disabled>Обновите выбор платежа</option>}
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
              <label className="pilot-card-input">
                Новый расход, ₽
                <input inputMode="decimal" aria-label={`Сумма платежа ${i + 1}, ₽`} disabled={disabled} value={row.amount}
                  onChange={event => replace({ amount: event.target.value })} />
              </label>
            )}
          </div>
        );
      })}
      {rows.length < 20 && <button type="button" disabled={disabled}
        onClick={() => setRows([...rows, { amount: "" }])}>Добавить платёж</button>}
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
        setError(`${need.name} · укажите от 0 до ${maximum}.`);
        return;
      }
      supplies.push({ supplyId: need.supplyId!, quantity });
    }
    const odometer = parseOdometerKm(km);
    if (km.trim() && !odometer) {
      setError("Укажите пробег целым числом от 1 до 9 999 999 км.");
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
              <p>В журнале за день визита есть платежи на ту же сумму · {matches.map(p => formatKopecks(p.amountKopecks)).join(", ")}. Выберите их выше или подтвердите новые.</p>
              <label className="pilot-card-consent">
                <input type="checkbox" disabled={disabled} checked={acceptedMatches === review}
                  onChange={event => setAcceptedMatches(event.target.checked ? review : "")} />
                Это отдельные расходы
              </label>
            </div>
          )}
          {!result ? <p role="alert">Проверьте суммы и доступность платежей. Если платёж изменился, выберите его заново.</p> : (
            <div aria-live="polite">
              <div className="pilot-card-line"><span>Уже в журнале</span><b>{formatKopecks(result.linked)}</b></div>
              <div className="pilot-card-line"><span>Добавим в расходы</span><b>{formatKopecks(result.created)}</b></div>
              {difference ? <p className="pilot-card-warning">{difference > 0 ? "Не хватает" : "Лишняя сумма"} · {formatKopecks(Math.abs(difference))}</p> : null}
            </div>
          )}
        </>
      )}
      {stock.length > 0 && <strong>Списать из гаража</strong>}
      {stock.map((need, i) => (
        <label key={need.supplyId} className="pilot-card-input">
          {need.name}, {need.unit === "ml" ? "л" : "шт."}
          <input inputMode={need.unit === "ml" ? "decimal" : "numeric"} disabled={disabled} value={amounts[i]}
            onChange={(event) => setAmounts(amounts.map((amount, index) => index === i ? event.target.value : amount))} />
        </label>
      ))}
      <label className="pilot-card-input">
        Пробег при визите, км (по желанию)
        <input inputMode="numeric" value={km} disabled={disabled} placeholder={odometerKm ? `Было ${odometerKm}` : "Необязательно"}
          onChange={(event) => setKm(event.target.value)} />
      </label>
      {changed && <label className="pilot-card-consent">
        <input type="checkbox" checked={accepted} disabled={disabled} onChange={event => setAccepted(event.target.checked)} />
        Подтверждаю изменения в наряде и итог {formatKopecks(report.amountKopecks + cost.external)}
      </label>}
      {error && <p role="alert">{error}</p>}
      <button type="button" className="pilot-card-primary" disabled={!ready} onClick={confirm}>Подтвердить и записать в гараж</button>
    </div>
  );
}
