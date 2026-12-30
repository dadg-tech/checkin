import { useEffect, useId, useRef, useState } from "react";
import type { ExpenseExchange } from "@shared/types";
import { getFXRate } from "../lib/api.ts";
import { todayIso } from "../lib/date.ts";
import { LatestFXRequest } from "../lib/fx-lookup.ts";
import { currencies, convertedMinor, parseRateMicros, readExchange } from "../lib/exchange.ts";
import { formatKopecks, kopecksToInputString, parseRublesToKopecks } from "../lib/money.ts";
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
  const lookupKey = `${currency}|${ledgerCurrency}|${date ?? ""}`;
  const [quote, setQuote] = useState(() => ({ key: lookupKey, rate: value ? rateInputValue(value.rateMicros) : "" }));
  const rate = quote.key === lookupKey ? quote.rate : "";
  const [attempted, setAttempted] = useState(false);
  const amountErrorId = useId();
  const rateErrorId = useId();
  const [officialRateLoading, setOfficialRateLoading] = useState(false);
  const [officialRateError, setOfficialRateError] = useState(false);
  const guardRef = useRef<LatestFXRequest | null>(null);
  if (!guardRef.current) guardRef.current = new LatestFXRequest(lookupKey);
  guardRef.current.updateKey(lookupKey);
  useEffect(() => {
    guardRef.current?.invalidate();
    setQuote(prev => prev.key === lookupKey ? prev : { key: lookupKey, rate: "" });
    setOfficialRateLoading(false);
    setOfficialRateError(false);
    return () => guardRef.current?.invalidate();
  }, [lookupKey]);
  const exchange = readExchange(currency, amount, rate);
  const converted = exchange && convertedMinor(exchange);
  const invalidAmount = Boolean(amount || attempted) && !parseRublesToKopecks(amount);
  const invalidRate = Boolean(rate || attempted) && !parseRateMicros(rate) && !officialRateLoading;

  async function useOfficialRate() {
    if (officialRateLoading) return;
    const currentRequest = guardRef.current!.start(lookupKey);
    setOfficialRateLoading(true);
    setOfficialRateError(false);
    try {
      const official = await getFXRate({ from: currency, to: ledgerCurrency, date: date ?? todayIso() });
      if (!guardRef.current!.isCurrent(currentRequest, lookupKey)) return;
      if (official.base !== currency || official.quote !== ledgerCurrency) {
        setOfficialRateError(true);
        return;
      }
      setQuote({ key: lookupKey, rate: rateInputValue(official.rateMicros) });
    } catch {
      if (guardRef.current!.isCurrent(currentRequest, lookupKey)) setOfficialRateError(true);
    } finally {
      if (guardRef.current!.isCurrent(currentRequest, lookupKey)) setOfficialRateLoading(false);
    }
  }

  return (
    <details className="form-group exchange-amount" onKeyDown={event => {
      if (event.key === "Enter" && event.target instanceof HTMLInputElement) {
        event.preventDefault();
        if (!converted) {
          setAttempted(true);
          event.currentTarget.querySelector<HTMLInputElement>(!parseRublesToKopecks(amount) ? "input" : ".exchange-rate input")?.focus();
          return;
        }
        event.currentTarget.querySelector<HTMLButtonElement>("button.form-cell")?.click();
      }
    }}>
      <summary className="form-cell">{t("ExchangeAmount.foreignCurrency")}</summary>
      <label className="form-cell">{t("ExchangeAmount.currency")}
        <select value={currency} onChange={e => {
          guardRef.current?.invalidate();
          setCurrency(e.target.value);
          setAttempted(false);
        }}>
          {currencies.filter(code => code !== ledgerCurrency).map(code => <option key={code}>{code}</option>)}
        </select>
      </label>
      <label className="form-cell">{t("ExchangeAmount.amount")} ({currency})
        <input inputMode="decimal" value={amount} maxLength={16} onChange={e => setAmount(e.target.value)}
          aria-invalid={invalidAmount || undefined} aria-describedby={invalidAmount ? amountErrorId : undefined} />
      </label>
      {invalidAmount && <p id={amountErrorId} className="expense-field-error" role="alert">{t("ExchangeAmount.invalidAmount")}</p>}
      <div className="form-cell exchange-rate">
        <label>{ledgerCurrency} / {currency}
          <input inputMode="decimal" value={rate} maxLength={15}
            aria-invalid={invalidRate || undefined} aria-describedby={invalidRate ? rateErrorId : undefined} onChange={e => {
            guardRef.current?.invalidate();
            setOfficialRateLoading(false);
            setQuote({ key: lookupKey, rate: e.target.value });
            setOfficialRateError(false);
          }} />
        </label>
        {invalidRate && <p id={rateErrorId} className="expense-field-error" role="alert">{t("ExchangeAmount.invalidRate")}</p>}
        <button type="button" className="record-template-link" disabled={officialRateLoading} onClick={() => void useOfficialRate()}>
          {officialRateLoading ? t("ExchangeAmount.loadingRate") : t("ExchangeAmount.useOfficialRate")}
        </button>
        {officialRateError && <span role="alert">{t("ExchangeAmount.officialRateUnavailable")}</span>}
      </div>
      {exchange && !converted && <p className="expense-field-error" role="alert">{t("ExchangeAmount.invalidTotal")}</p>}
      <button type="button" className="form-cell" disabled={!converted || officialRateLoading}
        onClick={e => {
          if (!converted || !exchange) return;
          apply(kopecksToInputString(converted), exchange);
          const details = e.currentTarget.closest("details")!;
          details.open = false;
          details.querySelector("summary")?.focus();
        }}>
        {t("ExchangeAmount.apply")} {converted ? formatKopecks(converted, { currency: ledgerCurrency }) : ""}
      </button>
    </details>
  );
}
