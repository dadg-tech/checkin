import { useTabFilter } from "../lib/tab-memory.ts";
import type { CompareAnalyticsResponse } from "@shared/types";
import { getErrorMessage } from "../lib/api.ts";
import { CATEGORIES, getCategoryMeta } from "../lib/categories.ts";
import { formatDateRu, todayIso } from "../lib/date.ts";
import { formatWrappableKopecks } from "../lib/money.ts";
import { Icon } from "./Icons.tsx";
import { useCompareAnalyticsQuery } from "../lib/queries.ts";
import { computePresetRanges, formatSignedKopecks, formatSignedPercent, type ComparePreset } from "../lib/stage4.ts";

const PRESET_OPTIONS: ReadonlyArray<{ id: ComparePreset; label: string }> = [
  { id: "month_prev", label: "К прошлому мес." },
  { id: "month_yoy", label: "К прошлому году" },
  { id: "quarter_prev", label: "3 месяца" },
  { id: "year_yoy", label: "Год к году" },
  { id: "custom", label: "Свой период" },
];

const DATE_FIELDS = [
  ["from", "Начало периода"],
  ["to", "Конец периода"],
  ["compareFrom", "Начало периода сравнения"],
  ["compareTo", "Конец периода сравнения"],
] as const;

function PeriodBar({ label, amount, max, baseline, caption }: {
  label: string;
  amount: number;
  max: number;
  baseline?: boolean;
  caption?: string;
}) {
  return (
    <div className="expenses-period" data-baseline={baseline}>
      <div className="expenses-ledger-line">
        <span>{label}</span>
        <strong className="tnum">{formatWrappableKopecks(amount)}</strong>
      </div>
      {caption ? <p className="expenses-meta">{caption}</p> : null}
      <div className="expenses-track" aria-hidden="true">
        <span style={{ width: `${max === 0 ? 0 : amount / max * 100}%` }} />
      </div>
    </div>
  );
}

function PeriodDelta({ amount, percent }: { amount: number; percent: number | null }) {
  const signedPercent = formatSignedPercent(percent);

  return (
    <p className="expenses-period-delta tnum">
      <span>Разница</span>
      <strong>{formatSignedKopecks(amount)}</strong>
      <span className="expenses-meta">
        {signedPercent ?? "Процент не определён: база 0 ₽"}
      </span>
    </p>
  );
}

function ComparisonResults({ comparison }: { comparison: CompareAnalyticsResponse }) {
  const { current, previous, deltaKopecks, deltaPercent, byCategory, categoryFilter } = comparison;
  const referenceYear = Number(todayIso().slice(0, 4));
  const maxTotal = Math.max(current.totalKopecks, previous.totalKopecks);
  const showBreakdown = categoryFilter === null && byCategory.length > 0;
  const maxCategory = showBreakdown
    ? byCategory.reduce((max, item) => Math.max(max, item.currentKopecks, item.previousKopecks), 0)
    : 0;

  return (
    <div className="expenses-comparison-results">
      <div className="expenses-period-totals">
        <PeriodBar
          label="Текущий период"
          amount={current.totalKopecks}
          max={maxTotal}
          caption={`${formatDateRu(current.from, referenceYear)} – ${formatDateRu(current.to, referenceYear)} · операций: ${current.entryCount}`}
        />
        <PeriodBar
          label="Период сравнения"
          amount={previous.totalKopecks}
          max={maxTotal}
          caption={`${formatDateRu(previous.from, referenceYear)} – ${formatDateRu(previous.to, referenceYear)} · операций: ${previous.entryCount}`}
          baseline
        />
        <PeriodDelta amount={deltaKopecks} percent={deltaPercent} />
      </div>

      {current.entryCount === 0 && previous.entryCount === 0 ? (
        <p className="expenses-status">Нет расходов в выбранных периодах</p>
      ) : showBreakdown ? (
        <details className="expenses-compare-breakdown">
          <summary>Разбивка по категориям</summary>
          <p className="expenses-meta">Одна шкала для всех категорий</p>
          <ul className="expenses-list">
            {byCategory.map((item) => (
              <li key={item.category}>
                <h4>{getCategoryMeta(item.category).label}</h4>
                <PeriodBar label="Текущий" amount={item.currentKopecks} max={maxCategory} />
                <PeriodBar label="Сравнение" amount={item.previousKopecks} max={maxCategory} baseline />
                <PeriodDelta amount={item.deltaKopecks} percent={item.deltaPercent} />
              </li>
            ))}
          </ul>
        </details>
      ) : null}
    </div>
  );
}

export function ExpenseComparison({ month, isOffline }: { month: string; isOffline: boolean }) {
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
      <h3 id="compare-heading" className="section-title"><Icon name="layers" size={20} />Сравнение периодов</h3>
      <div className="expenses-preset-bar" role="group" aria-label="Период сравнения">
        {PRESET_OPTIONS.map(({ id, label }) => (
          <button key={id} type="button" className="expenses-control" aria-pressed={preset === id} onClick={() => selectPreset(id)}>
            {label}
          </button>
        ))}
      </div>
      <label className="expenses-field expenses-category-filter">
        Категория сравнения
        <select value={category} onChange={(event) => setCategory(CATEGORIES.find(({ id }) => id === event.target.value)?.id ?? "")}>
          <option value="">Все категории</option>
          {CATEGORIES.map(({ id, label }) => <option key={id} value={id}>{label}</option>)}
        </select>
      </label>
      {preset === "custom" ? (
        <div className="expenses-date-fields">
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
          Укажите корректные границы периодов. Заполните все даты и проверьте, что начало не позже конца.
        </p>
      ) : query.data ? (
        <ComparisonResults comparison={query.data} />
      ) : query.isError || isOffline ? (
        <div className="expenses-status" role="status">
          <p>{isOffline ? "Сравнение недоступно без сети" : "Не удалось сравнить периоды"}</p>
          {query.isError && !isOffline ? <p>{getErrorMessage(query.error)}</p> : null}
          <button type="button" className="expenses-control" onClick={() => void query.refetch()}>Повторить</button>
        </div>
      ) : (
        <p className="expenses-status" role="status">Считаем сравнение…</p>
      )}
    </section>
  );
}
