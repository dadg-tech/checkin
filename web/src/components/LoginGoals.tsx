import { useState } from "react";
import { t } from "../lib/i18n.ts";
import { loginGoal, loginGoals, selectLoginGoal } from "../lib/login-goals.ts";

export function LoginGoals() {
  const [goal, setGoal] = useState(() => loginGoal(new URLSearchParams(window.location.search)));
  const [feeIncluded, setFeeIncluded] = useState(false);
  const total = 1800 + 1400 + (feeIncluded ? 100 : 0);
  const labels = {
    estimate: t("LoginGoals.estimate"),
    forecast: t("LoginGoals.forecast"),
    passport: t("LoginGoals.passport"),
  };
  return (
    <details className="auth-goals">
      <summary className="support-link">{goal ? labels[goal] : t("LoginGoals.try")}</summary>
      <div className="auth-actions">
        <p className="auth-subtitle">{t("LoginGoals.sample")}</p>
        <label>
          <input type="checkbox" checked={feeIncluded} onChange={event => setFeeIncluded(event.target.checked)} />
          {t("LoginGoals.fee")}
        </label>
        <p className="auth-subtitle" role="status">
          {total === 3300 ? t("LoginGoals.match") : t("LoginGoals.difference", { total, difference: 3300 - total })}
        </p>
        <strong>{t("LoginGoals.goal")}</strong>
        {loginGoals.map(value => <button key={value} type="button" className="auth-secondary-btn"
          aria-pressed={goal === value} onClick={() => {
            const next = goal === value ? null : value;
            selectLoginGoal(next);
            setGoal(next);
          }}>
          {goal === value && "✓ "}{labels[value]}
        </button>)}
        {goal && <p className="auth-subtitle" role="status">{t("LoginGoals.continue")}</p>}
      </div>
    </details>
  );
}
