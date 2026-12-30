import type { ReactNode } from "react";
import type { CarResponse } from "@shared/types";
import type { SummarySnapshot } from "../../../lib/queries.ts";
import { t } from "../../../lib/i18n.ts";
import { volumeFactor } from "../../../lib/regional.ts";
import { volumeUnit } from "../../../lib/money.ts";
import { formatMonthRu } from "../../../lib/date.ts";
import { formatConsumption, formatWrappableKopecks, formatOdometerKm } from "../../../lib/money.ts";
import { monthlyPace } from "../../../lib/monthly-norm.ts";
import { Icon } from "../../../ui/Icon.tsx";

function operationCountLabel(count: number): string {
  const mod10 = count % 10;
  const mod100 = count % 100;
  if (mod10 === 1 && mod100 !== 11) return `${count} ${t("CarHeroCard.transactionOne")}`;
  if (mod10 >= 2 && mod10 <= 4 && (mod100 < 12 || mod100 > 14)) return `${count} ${t("CarHeroCard.transactionFew")}`;
  return `${count} ${t("CarHeroCard.transactionMany")}`;
}

export function HeroMetricsBar({ car, summary, summaryError, month, home, onOpenExpenses, children }: {
  car: CarResponse;
  summary: SummarySnapshot | undefined;
  summaryError: unknown;
  month: string;
  home: boolean;
  onOpenExpenses: () => void;
  children?: ReactNode;
}) {
  const monthLabel = formatMonthRu(month);
  const spend = summary ? formatWrappableKopecks(summary.overviewTotalKopecks ?? summary.totalKopecks) : summaryError ? "—" : "…";
  const pace = monthlyPace(summary);
  const paceLabel = pace
    ? t(` Норма около ${pace.norm}${pace.over ? " превышена" : ""}: регулярные ${pace.regular}, резерв ${pace.reserve}, разовые ${pace.oneOff}. Сегодня прошло ${Math.round(pace.todayPercent)}% месяца.`, ` Typical spending: ${pace.norm}${pace.over ? " (exceeded)" : ""}. Recurring: ${pace.regular}, reserve: ${pace.reserve}, one-off: ${pace.oneOff}. ${Math.round(pace.todayPercent)}% of the month has passed.`)
    : "";
  const {
    avgLitersPer100Km,
    lastPricePerLiterKopecks,
    estimatedRangeKm,
    consumptionAnomalyPercent,
  } = car.fuelStats;
  const [consumption, unit] = avgLitersPer100Km === null
    ? [] : formatConsumption(avgLitersPer100Km).split(/(\s.*)/u);
  const price = lastPricePerLiterKopecks === null ? null : formatWrappableKopecks(Math.round(lastPricePerLiterKopecks * volumeFactor), { alwaysShowKopecks: true });
  return (
    <div className="hero-summary garage-panel grid-cols-1">
      {home ? (
        <div className="hero-stats hero-stats--home">
          <button
            type="button"
            className="hero-home-stat"
            onClick={onOpenExpenses}
            aria-label={`${t("CarHeroCard.expenses")} ${monthLabel} ${spend}${summary ? ` · ${operationCountLabel(summary.entryCount)}` : ""}. ${t("CarHeroCard.monthlyExpenses")}. ${t("CarHeroCard.openAnalytics")}`}
          >
            <span className="hero-home-stat-label min-w-0 flex-1 truncate">{t("CarHeroCard.expenses")} {monthLabel}</span>
            <span className="hero-home-stat-line tnum min-w-0 flex-initial flex-row flex-nowrap justify-end whitespace-nowrap">
              <strong className={spend.length > 12 ? "compact-value" : undefined}>{spend}</strong>
              {summary && (
                <>
                  <span aria-hidden="true">·</span>
                  <span>{operationCountLabel(summary.entryCount)}</span>
                </>
              )}
            </span>
            <Icon name="next" size={14} weight="bold" />
          </button>
        </div>
      ) : (
      <div className="hero-stats tnum">
        <button type="button" onClick={onOpenExpenses}
          aria-label={`${t("CarHeroCard.expenses")} ${monthLabel} ${spend}. ${t("CarHeroCard.monthlyExpenses")}.${paceLabel} ${t("CarHeroCard.openAnalytics")}`}>
          <span>{t("CarHeroCard.expenses")} {monthLabel} <Icon name="next" size={14} /></span>
          <strong className={spend.length > 12 ? "compact-value" : undefined}>{spend}</strong>
          {pace && (
            <small className="hero-pace" data-over={pace.over} aria-hidden="true">
              <span className="hero-pace-track">
                <span style={{ width: `${pace.spentPercent}%` }} />
                <span className="hero-pace-marker" style={{ left: `${pace.todayPercent}%` }} />
              </span>
              <span>{t("CarHeroCard.typical")}{pace.norm}</span>
              <span className="hero-pace-key ms-auto flex items-center gap-1">{t("CarHeroCard.today")}</span>
              <span className="hero-norm-breakdown flex w-full min-w-0 flex-wrap gap-x-2 gap-y-0">
                <span>{t("CarHeroCard.recurring")} {pace.regular}</span>
                <span>{t("CarHeroCard.reserve")} {pace.reserve}</span>
                <span>{t("CarHeroCard.oneOff")} {pace.oneOff}</span>
              </span>
            </small>
          )}
        </button>
        <button type="button" onClick={onOpenExpenses}>
          {avgLitersPer100Km !== null ? (
            <>
              <span>{t("CarHeroCard.fuelConsumption")}</span>
              <strong>{consumption}<small>{unit}</small></strong>
              {price && <span>{price}/{volumeUnit()}</span>}
              {consumptionAnomalyPercent != null ? (
                <span className="hero-fuel-note" data-anomaly="true">
                  +{Math.round(consumptionAnomalyPercent)}{t("CarHeroCard.vsTypical")}
                </span>
              ) : estimatedRangeKm != null ? (
                <span className="hero-fuel-note">
                  {t("CarHeroCard.range")} {formatOdometerKm(estimatedRangeKm)}
                </span>
              ) : null}
            </>
          ) : price ? (
            <><span>{volumeFactor === 1 ? t("CarHeroCard.pricePerLiter") : t("CarHeroCard.pricePerGallon")}</span><strong>{price}<small>/{volumeUnit()}</small></strong></>
          ) : (
            <><span>{t("CarHeroCard.transactions")}</span><strong>{summary?.entryCount ?? (summaryError ? "—" : "…")}</strong></>
          )}
        </button>
      </div>
      )}
      {children}
    </div>
  );
}
