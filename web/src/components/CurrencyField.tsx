import { currencies } from "../lib/exchange.ts";
import { t } from "../lib/i18n.ts";

export function CurrencyField({ value, onChange, disabled }: {
  value?: string;
  onChange: (value: string) => void;
  disabled: boolean;
}) {
  return <div className="setup-field">
    <label htmlFor="ledger-currency">{t("CurrencyField.accountingCurrency")}</label>
    <select id="ledger-currency" value={value ?? "RUB"} disabled={disabled}
      onChange={e => onChange(e.target.value)}>
      {currencies.map(code => <option key={code}>{code}</option>)}
    </select>
    <small>{t("CurrencyField.totalsUseThisCurrencyItCannotBeChanged")}</small>
  </div>;
}
