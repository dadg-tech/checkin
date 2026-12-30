import { Icon } from "../ui/Icon.tsx";
import { useId, useState } from "react";
import { t } from "../lib/i18n.ts";
import { formatKopecks } from "../lib/money.ts";
import { checkEstimate } from "../lib/estimate.ts";
import { loginGoal, loginGoals, selectLoginGoal } from "../lib/login-goals.ts";

export function LoginGoals() {
  const choiceLabelId = useId();
  const [goal, setGoal] = useState(() => loginGoal(new URLSearchParams(window.location.search)));
  const [feeIncluded, setFeeIncluded] = useState(false);
  const [duplicate, setDuplicate] = useState(false);
  const text = [t("LoginGoals.sampleRows"), feeIncluded && t("LoginGoals.feeRow"),
    duplicate && t("LoginGoals.duplicateRow"), t("LoginGoals.totalRow")].filter(Boolean).join("\n");
  const report = checkEstimate(text, [], [], "2026-01-01", [], "RUB");
  const quote = report.quotedKopecks ?? report.totalKopecks;
  const difference = quote - report.totalKopecks;
  const labels = {
    estimate: t("LoginGoals.estimate"),
    forecast: t("LoginGoals.forecast"),
    passport: t("LoginGoals.passport"),
  };
  return (
    <details className="auth-goals">
      <summary className="support-link">
        {t("LoginGoals.try")}
        <Icon name="chevron-down" size={16} />
      </summary>
      <div className="auth-actions flex flex-col gap-3">
        <p className="auth-subtitle">{t("LoginGoals.sample")}</p>
        <label>
          <input type="checkbox" checked={feeIncluded} onChange={event => setFeeIncluded(event.target.checked)} />
          {t("LoginGoals.fee")}
        </label>
        <label>
          <input type="checkbox" checked={duplicate} onChange={event => setDuplicate(event.target.checked)} />
          {t("LoginGoals.addDuplicate")}
        </label>
        <div role="status">
          <dl className="auth-quote-totals">
            <div><dt>{t("LoginGoals.itemTotal")}</dt><dd>{formatKopecks(report.totalKopecks, { currency: "RUB" })}</dd></div>
            <div><dt>{t("LoginGoals.shopTotal")}</dt><dd>{formatKopecks(quote, { currency: "RUB" })}</dd></div>
          </dl>
          <p className="auth-subtitle">
            {difference === 0 ? t("LoginGoals.match") : t(difference > 0 ? "LoginGoals.difference" : "LoginGoals.over", {
              difference: formatKopecks(Math.abs(difference), { currency: "RUB" }),
            })}
          </p>
        </div>
        {report.rows.some(row => row.duplicateOf) && <p className="auth-subtitle">{t("LoginGoals.duplicateFound")}</p>}
        <div className="flex flex-col gap-3" role="group" aria-labelledby={choiceLabelId}>
          <strong id={choiceLabelId}>{t("LoginGoals.goal")}</strong>
          {loginGoals.map(value => <button key={value} type="button" className="auth-secondary-btn"
            aria-pressed={goal === value} onClick={() => {
              const next = goal === value ? null : value;
              selectLoginGoal(next);
              setGoal(next);
            }}>
            {goal === value && <Icon name="check" size={16} />}{labels[value]}
          </button>)}
        </div>
        {goal && <p className="auth-subtitle" role="status">{t("LoginGoals.continue")}</p>}
      </div>
    </details>
  );
}
