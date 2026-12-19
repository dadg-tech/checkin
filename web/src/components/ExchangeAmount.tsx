import { useState } from "react";
import { exchangeToKopecks } from "../lib/exchange.ts";
import { formatKopecks, kopecksToInputString } from "../lib/money.ts";
import { t } from "../lib/i18n.ts";

export function ExchangeAmount({ comment, apply }: {
  comment: string;
  apply: (amount: string, comment: string) => void;
}) {
  const [currency, setCurrency] = useState("USD");
  const [amount, setAmount] = useState("");
  const [rate, setRate] = useState("");
  const converted = exchangeToKopecks(amount, rate);
  const note = [comment, `${amount.trim()} ${currency} × ${rate.trim()} RUB`].filter(Boolean).join(" · ");
  return (
    <details className="form-group" onKeyDown={event => {
      if (event.key === "Enter" && event.target instanceof HTMLInputElement) {
        event.preventDefault();
        event.currentTarget.querySelector("button")?.click();
      }
    }}>
      <summary className="form-cell">{t("Другая валюта", "Foreign currency")}</summary>
      <label className="form-cell">{t("Валюта", "Currency")}
        <select value={currency} onChange={e => setCurrency(e.target.value)}>
          {["USD", "EUR", "GBP", "CNY", "KZT", "BYN", "GEL", "AMD", "TRY", "AED"].map(code => <option key={code}>{code}</option>)}
        </select>
      </label>
      <label className="form-cell">{t("Сумма", "Amount")} ({currency})
        <input inputMode="decimal" value={amount} maxLength={16} onChange={e => setAmount(e.target.value)} />
      </label>
      <label className="form-cell">RUB / {currency}
        <input inputMode="decimal" value={rate} maxLength={15} onChange={e => setRate(e.target.value)} />
      </label>
      {note.length > 500 && <p role="alert">{t("Сократите заметку", "Shorten the note")}</p>}
      <button type="button" className="form-cell" disabled={!converted || note.length > 500}
        onClick={e => {
          if (!converted) return;
          apply(kopecksToInputString(converted), note);
          e.currentTarget.closest("details")!.open = false;
          setAmount("");
        }}>
        {t("Применить", "Apply")} {converted ? formatKopecks(converted) : ""}
      </button>
    </details>
  );
}
