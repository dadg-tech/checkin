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

const metricButton = "flex min-h-tap min-w-0 flex-col justify-center gap-1 rounded-card wrap-break-word";
const metricLabel = "flex max-w-full items-center gap-1";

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
        <div className="hero-stats hero-stats--home block">
          <button
            type="button"
            className="hero-home-stat flex min-h-tap w-full min-w-0 items-center justify-between gap-[10px] rounded-card text-left"
            onClick={onOpenExpenses}
            aria-label={`${t("CarHeroCard.expenses")} ${monthLabel} ${spend}${summary ? ` · ${operationCountLabel(summary.entryCount)}` : ""}. ${t("CarHeroCard.monthlyExpenses")}. ${t("CarHeroCard.openAnalytics")}`}
          >
            <span className="hero-home-stat-label flex min-w-0 max-w-full flex-1 items-center gap-1 truncate">{t("CarHeroCard.expenses")} {monthLabel}</span>
            <span className="hero-home-stat-line tnum flex min-w-0 max-w-full flex-initial items-center justify-end gap-1 whitespace-nowrap">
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
      <div className="hero-stats tnum grid gap-2">
        <button type="button" className={metricButton + " items-start text-left"} onClick={onOpenExpenses}
          aria-label={`${t("CarHeroCard.expenses")} ${monthLabel} ${spend}. ${t("CarHeroCard.monthlyExpenses")}.${paceLabel} ${t("CarHeroCard.openAnalytics")}`}>
          <span className={metricLabel}>{t("CarHeroCard.expenses")} {monthLabel} <Icon name="next" size={14} /></span>
          <strong className={spend.length > 12 ? "compact-value" : undefined}>{spend}</strong>
          {pace && (
            <small className="hero-pace flex flex-wrap items-center justify-between gap-1 py-1" data-over={pace.over} aria-hidden="true">
              <span className="hero-pace-track relative mb-[2px] h-[5px] w-full rounded-control bg-group">
                <span className="block h-full rounded-[inherit] bg-content" style={{ width: `${pace.spentPercent}%` }} />
                <span className="hero-pace-marker absolute top-1/2" style={{ left: `${pace.todayPercent}%` }} />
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
        <button type="button" className={metricButton + " items-end text-right"} onClick={onOpenExpenses}>
          {avgLitersPer100Km !== null ? (
            <>
              <span className={metricLabel}>{t("CarHeroCard.fuelConsumption")}</span>
              <strong>{consumption}<small>{unit}</small></strong>
              {price && <span className={metricLabel}>{price}/{volumeUnit()}</span>}
              {consumptionAnomalyPercent != null ? (
                <span className={metricLabel + " hero-fuel-note"} data-anomaly="true">
                  +{Math.round(consumptionAnomalyPercent)}{t("CarHeroCard.vsTypical")}
                </span>
              ) : estimatedRangeKm != null ? (
                <span className={metricLabel + " hero-fuel-note"}>
                  {t("CarHeroCard.range")} {formatOdometerKm(estimatedRangeKm)}
                </span>
              ) : null}
            </>
          ) : price ? (
            <><span className={metricLabel}>{volumeFactor === 1 ? t("CarHeroCard.pricePerLiter") : t("CarHeroCard.pricePerGallon")}</span><strong>{price}<small>/{volumeUnit()}</small></strong></>
          ) : (
            <><span className={metricLabel}>{t("CarHeroCard.transactions")}</span><strong>{summary?.entryCount ?? (summaryError ? "—" : "…")}</strong></>
          )}
        </button>
      </div>
      )}
      {children}
    </div>
  );
}
