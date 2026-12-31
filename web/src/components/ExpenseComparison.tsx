import "./ExpenseAnalytics.css";
import { t } from "../lib/i18n.ts";
import { useTabFilter } from "../lib/tab-memory.ts";
import type { CompareAnalyticsResponse } from "@shared/types";
import { getErrorMessage } from "../lib/api.ts";
import { CATEGORIES, getCategoryMeta } from "../lib/categories.ts";
import { formatDateRu, todayIso } from "../lib/date.ts";
import { formatSignedKopecks, formatSignedPercent, formatWrappableKopecks, ledgerLabel } from "../lib/money.ts";
import { Icon } from "../ui/Icon.tsx";
import { useCompareAnalyticsQuery } from "../lib/queries.ts";
import { computePresetRanges, type ComparePreset } from "../lib/date-ranges.ts";

const PRESET_OPTIONS: ReadonlyArray<{ id: ComparePreset; label: string }> = [
  { id: "month_prev", label: t("ExpenseComparison.vsLastMonth") },
  { id: "month_yoy", label: t("ExpenseComparison.vsLastYear") },
  { id: "quarter_prev", label: t("ExpenseComparison.3Months") },
  { id: "year_yoy", label: t("ExpenseComparison.yearOverYear") },
  { id: "custom", label: t("ExpenseComparison.customPeriod") },
];

const DATE_FIELDS = [
  ["from", t("ExpenseComparison.periodStart")],
  ["to", t("ExpenseComparison.periodEnd")],
  ["compareFrom", t("ExpenseComparison.comparisonStart")],
  ["compareTo", t("ExpenseComparison.comparisonEnd")],
] as const;

function PeriodBar({ label, amount, max, baseline, caption }: {
  label: string;
  amount: number;
  max: number;
  baseline?: boolean;
  caption?: string;
}) {
  return (
    <div className="expenses-period" data-baseline={baseline} data-negative={amount < 0 || undefined}>
      <div className="expenses-ledger-line">
        <span>{label}</span>
        <strong className="tnum">{formatWrappableKopecks(amount)}</strong>
      </div>
      {caption ? <p className="expenses-meta">{caption}</p> : null}
      <div className="expenses-track" aria-hidden="true">
        <span style={{ width: `${max === 0 ? 0 : Math.abs(amount) / max * 100}%` }} />
      </div>
    </div>
  );
}

function PeriodDelta({ amount, percent }: { amount: number; percent: number | null }) {
  const signedPercent = formatSignedPercent(percent);

  return (
    <p className="expenses-period-delta tnum">
      <span>{t("ExpenseComparison.difference")}</span>
      <strong>{formatSignedKopecks(amount)}</strong>
      <span className="expenses-meta">
        {signedPercent ?? ledgerLabel(t("ExpenseComparison.percentageUndefinedFor0Baseline"))}
      </span>
    </p>
  );
}

function ComparisonResults({ comparison }: { comparison: CompareAnalyticsResponse }) {
  const { current, previous, deltaKopecks, deltaPercent, byCategory, categoryFilter } = comparison;
  const today = todayIso();
  const referenceYear = Number(today.slice(0, 4));
  const unfinished = current.to >= today || previous.to >= today;
  const maxTotal = Math.max(Math.abs(current.totalKopecks), Math.abs(previous.totalKopecks));
  const showBreakdown = categoryFilter === null && byCategory.length > 0;
  const maxCategory = showBreakdown
    ? byCategory.reduce((max, item) => Math.max(max, Math.abs(item.currentKopecks), Math.abs(item.previousKopecks)), 0)
    : 0;

  return (
    <div className="expenses-comparison-results">
      {unfinished && <p className="expenses-meta expenses-comparison-note">{t("ExpenseComparison.unfinishedPeriods")}</p>}
      <div className="expenses-period-totals">
        <PeriodBar
          label={t("ExpenseComparison.currentPeriod")}
          amount={current.totalKopecks}
          max={maxTotal}
          caption={`${formatDateRu(current.from, referenceYear)} – ${formatDateRu(current.to, referenceYear)} · ${t("ExpenseComparison.transactions")} ${current.entryCount}`}
        />
        <PeriodBar
          label={t("ExpenseComparison.comparisonPeriod")}
          amount={previous.totalKopecks}
          max={maxTotal}
          caption={`${formatDateRu(previous.from, referenceYear)} – ${formatDateRu(previous.to, referenceYear)} · ${t("ExpenseComparison.transactions")} ${previous.entryCount}`}
          baseline
        />
        {(current.entryCount > 0 || previous.entryCount > 0) && <PeriodDelta amount={deltaKopecks} percent={deltaPercent} />}
      </div>

      {current.entryCount === 0 && previous.entryCount === 0 ? (
        <p className="expenses-status">{t("ExpenseComparison.noExpensesInThesePeriods")}</p>
      ) : showBreakdown ? (
        <details className="expenses-compare-breakdown">
          <summary>{t("ExpenseComparison.categoryBreakdown")}</summary>
          <p className="expenses-meta">{t("ExpenseComparison.sameScaleForAllCategories")}</p>
          <ul className="expenses-list">
            {byCategory.map((item) => (
              <li key={item.category}>
                <h4>{getCategoryMeta(item.category).label}</h4>
                <PeriodBar label={t("ExpenseComparison.current")} amount={item.currentKopecks} max={maxCategory} />
                <PeriodBar label={t("ExpenseComparison.comparison")} amount={item.previousKopecks} max={maxCategory} baseline />
                <PeriodDelta amount={item.deltaKopecks} percent={item.deltaPercent} />
              </li>
            ))}
          </ul>
        </details>
      ) : null}
    </div>
  );
}

export function ExpenseComparison({ month, isOffline, inSheet }: { month: string; isOffline: boolean; inSheet?: boolean }) {
  const [preset, setPreset] = useTabFilter("comparison", "month_prev");
  const [category, setCategory] = useTabFilter("comparisonCategory", "");
  const [custom, setCustom] = useTabFilter("customRange", () => computePresetRanges("month_prev", month));

  const ranges = preset === "custom" ? custom : computePresetRanges(preset, month);
  const invalidFields = {
    from: !ranges.from || Boolean(ranges.to && ranges.from > ranges.to),
    to: !ranges.to || ranges.from > ranges.to,
    compareFrom: !ranges.compareFrom || Boolean(ranges.compareTo && ranges.compareFrom > ranges.compareTo),
    compareTo: !ranges.compareTo || ranges.compareFrom > ranges.compareTo,
  };
  const valid = !Object.values(invalidFields).some(Boolean);
  const query = useCompareAnalyticsQuery({ ...ranges, category: category || undefined }, valid);

  function selectPreset(next: ComparePreset) {
    if (next === "custom" && preset !== "custom") setCustom(ranges);
    setPreset(next);
  }

  return (
    <section className="expenses-panel" aria-labelledby="compare-heading">
      <h3 id="compare-heading" className={inSheet ? "sr-only" : "section-title"}><Icon name="layers" size={20} />{t("ExpenseComparison.comparePeriods")}</h3>
      <div className="expenses-compare-filters">
        <label className="expenses-field">
          {t("ExpenseComparison.comparisonPeriod")}
          <select value={preset} onChange={(event) => {
            const option = PRESET_OPTIONS.find(({ id }) => id === event.target.value);
            if (option) selectPreset(option.id);
          }}>
            {PRESET_OPTIONS.map(({ id, label }) => <option key={id} value={id}>{label}</option>)}
          </select>
        </label>
        <label className="expenses-field">
          {t("ExpenseComparison.comparisonCategory")}
          <select value={category} onChange={(event) => setCategory(CATEGORIES.find(({ id }) => id === event.target.value)?.id ?? "")}>
            <option value="">{t("ExpenseComparison.allCategories")}</option>
            {CATEGORIES.map(({ id, label }) => <option key={id} value={id}>{label}</option>)}
          </select>
        </label>
      </div>
      {preset === "custom" ? (
        <div className="expenses-date-fields grid gap-2">
          {DATE_FIELDS.map(([key, label]) => (
            <label key={key} className="expenses-field">
              {label}
              <input
                type="date"
                value={custom[key]}
                aria-invalid={invalidFields[key] || undefined}
                aria-describedby={invalidFields[key] ? "comparison-dates-error" : undefined}
                onChange={(event) => setCustom({ ...custom, [key]: event.target.value })}
              />
            </label>
          ))}
        </div>
      ) : null}

      {!valid ? (
        <p className="expenses-status" id="comparison-dates-error" role="status">
          {t("ExpenseComparison.enterAllDatesAndCheckThatEachPeriod")}
        </p>
      ) : query.data ? (
        <>
          {(query.isError || isOffline) && (
            <div className="expenses-notice flex flex-wrap items-center" role="status">
              <p>{t("ExpenseComparison.showingSavedComparison")}</p>
              {query.isError && <button type="button" className="expenses-control" onClick={() => void query.refetch()}>{t("ExpenseComparison.retry")}</button>}
            </div>
          )}
          <ComparisonResults comparison={query.data} />
        </>
      ) : query.isError || isOffline ? (
        <div className="expenses-status" role="status">
          <p>{isOffline ? t("ExpenseComparison.comparisonUnavailableOffline") : t("ExpenseComparison.couldNotComparePeriods")}</p>
          {query.isError && !isOffline ? <p>{getErrorMessage(query.error)}</p> : null}
          <button type="button" className="expenses-control" onClick={() => void query.refetch()}>{t("ExpenseComparison.retry")}</button>
        </div>
      ) : (
        <p className="expenses-status" role="status">{t("ExpenseComparison.comparing")}</p>
      )}
    </section>
  );
}
