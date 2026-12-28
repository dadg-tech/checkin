import { useEffect, useRef, useState } from "react";
import type { ExpenseExchange } from "@shared/types";
import { getFXRate } from "../lib/api.ts";
import { todayIso } from "../lib/date.ts";
import { LatestFXRequest } from "../lib/fx-lookup.ts";
import { currencies, convertedMinor, readExchange } from "../lib/exchange.ts";
import { formatKopecks, kopecksToInputString } from "../lib/money.ts";
import { t } from "../lib/i18n.ts";

function rateInputValue(micros: number): string {
  const whole = Math.floor(micros / 1e6);
  const fraction = String(micros % 1e6).padStart(6, "0").replace(/0+$/, "");
  return fraction ? `${whole}.${fraction}` : String(whole);
}

export function ExchangeAmount({ ledgerCurrency, date, value, apply }: {
  ledgerCurrency: string;
  date?: string;
  value?: ExpenseExchange;
  apply: (amount: string, exchange: ExpenseExchange) => void;
}) {
  const [currency, setCurrency] = useState(value?.currency ?? (ledgerCurrency === "USD" ? "EUR" : "USD"));
  const [amount, setAmount] = useState(value ? kopecksToInputString(value.amountMinor) : "");
  const [rate, setRate] = useState(value ? String(value.rateMicros / 1e6) : "");
  const [officialRateLoading, setOfficialRateLoading] = useState(false);
  const [officialRateError, setOfficialRateError] = useState(false);
  const lookupKey = `${currency}|${ledgerCurrency}|${date ?? ""}`;
  const guardRef = useRef<LatestFXRequest | null>(null);
  if (!guardRef.current) guardRef.current = new LatestFXRequest(lookupKey);
  guardRef.current.updateKey(lookupKey);
  useEffect(() => {
    guardRef.current?.invalidate();
    setOfficialRateLoading(false);
    setOfficialRateError(false);
    return () => guardRef.current?.invalidate();
  }, [lookupKey]);
  const exchange = readExchange(currency, amount, rate);
  const converted = exchange && convertedMinor(exchange);

  async function useOfficialRate() {
    if (officialRateLoading) return;
    const currentRequest = guardRef.current!.start(lookupKey);
    setOfficialRateLoading(true);
    setOfficialRateError(false);
    try {
      const official = await getFXRate({ from: currency, to: ledgerCurrency, date: date ?? todayIso() });
      if (!guardRef.current!.isCurrent(currentRequest, lookupKey)) return;
      setRate(rateInputValue(official.rateMicros));
    } catch {
      if (guardRef.current!.isCurrent(currentRequest, lookupKey)) setOfficialRateError(true);
    } finally {
      if (guardRef.current!.isCurrent(currentRequest, lookupKey)) setOfficialRateLoading(false);
    }
  }

  return (
    <details className="form-group" onKeyDown={event => {
      if (event.key === "Enter" && event.target instanceof HTMLInputElement) {
        event.preventDefault();
        event.currentTarget.querySelector<HTMLButtonElement>("button.form-cell")?.click();
      }
    }}>
      <summary className="form-cell">{t("ExchangeAmount.foreignCurrency")}</summary>
      <label className="form-cell">{t("ExchangeAmount.currency")}
        <select value={currency} onChange={e => setCurrency(e.target.value)}>
          {currencies.filter(code => code !== ledgerCurrency).map(code => <option key={code}>{code}</option>)}
        </select>
      </label>
      <label className="form-cell">{t("ExchangeAmount.amount")} ({currency})
        <input inputMode="decimal" value={amount} maxLength={16} onChange={e => setAmount(e.target.value)} />
      </label>
      <div className="form-cell">
        <label>{ledgerCurrency} / {currency}
          <input inputMode="decimal" value={rate} maxLength={15} onChange={e => {
            guardRef.current?.invalidate();
            setOfficialRateLoading(false);
            setRate(e.target.value);
            setOfficialRateError(false);
          }} />
        </label>
        <button type="button" className="record-template-link" disabled={officialRateLoading} onClick={() => void useOfficialRate()}>
          {officialRateLoading ? t("ExchangeAmount.loadingRate") : t("ExchangeAmount.useOfficialRate")}
        </button>
        {officialRateError && <span role="alert">{t("ExchangeAmount.officialRateUnavailable")}</span>}
      </div>
      <button type="button" className="form-cell" disabled={!converted}
        onClick={e => {
          if (!converted || !exchange) return;
          apply(kopecksToInputString(converted), exchange);
          e.currentTarget.closest("details")!.open = false;
        }}>
        {t("ExchangeAmount.apply")} {converted ? formatKopecks(converted, { currency: ledgerCurrency }) : ""}
      </button>
    </details>
  );
}
