import { useState } from "react";
import { t } from "../lib/i18n.ts";
import { checkEstimate } from "../lib/estimate.ts";
import { loginGoal, loginGoals, selectLoginGoal } from "../lib/login-goals.ts";

export function LoginGoals() {
  const [goal, setGoal] = useState(() => loginGoal(new URLSearchParams(window.location.search)));
  const [feeIncluded, setFeeIncluded] = useState(false);
  const [duplicate, setDuplicate] = useState(false);
  const text = [t("LoginGoals.sampleRows"), feeIncluded && t("LoginGoals.feeRow"),
    duplicate && t("LoginGoals.duplicateRow"), t("LoginGoals.totalRow")].filter(Boolean).join("\n");
  const report = checkEstimate(text, [], [], "2026-01-01", [], "RUB");
  const total = report.totalKopecks / 100;
  const difference = ((report.quotedKopecks ?? report.totalKopecks) - report.totalKopecks) / 100;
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
        <label>
          <input type="checkbox" checked={duplicate} onChange={event => setDuplicate(event.target.checked)} />
          {t("LoginGoals.addDuplicate")}
        </label>
        <p className="auth-subtitle" role="status">
          {difference === 0 ? t("LoginGoals.match") : difference > 0 ?
            t("LoginGoals.difference", { total, difference }) : t("LoginGoals.over", { total, difference: -difference })}
        </p>
        {report.rows.some(row => row.duplicateOf) && <p className="auth-subtitle">{t("LoginGoals.duplicateFound")}</p>}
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
