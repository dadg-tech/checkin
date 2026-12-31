import { locale, t } from "../lib/i18n.ts";
import { useId, useMemo } from "react";
import { useMutation } from "@tanstack/react-query";
import type { MarketWatch, OwnershipCost, RepairVsSellAIRequest } from "@shared/types";
import { getErrorMessage } from "../lib/api.ts";
import { useCarScope } from "../lib/car-scope.ts";
import { formatDateRu, formatMonthRu } from "../lib/date.ts";
import { formatWrappableKopecks as money } from "../lib/money.ts";
import { calculateRepairVsSell, latestMarketPrice, REPAIR_SELL_VERDICT_LABELS } from "../lib/repair-vs-sell.ts";
import "./RepairVsSellCard.css";

export interface RepairVsSellCardProps {
  cost: OwnershipCost;
  watch?: MarketWatch | null;
  isOffline?: boolean;
  onSetUpMarket?: () => void;
  onRetryMarket?: () => void;
  upcomingReserveKopecks?: number;
  reserveLoading?: boolean;
  reserveFailed?: boolean;
  forecastIncomplete?: boolean;
  marketStale?: boolean;
  advisoryAvailable?: boolean;
}

function formatShare(value: number): string {
  return value.toLocaleString(locale, { maximumFractionDigits: 1 });
}

export function RepairVsSellCard({
  cost,
  watch,
  isOffline,
  onSetUpMarket,
  onRetryMarket,
  upcomingReserveKopecks,
  reserveLoading = false,
  reserveFailed = false,
  forecastIncomplete = false,
  marketStale = false,
  advisoryAvailable = false,
}: RepairVsSellCardProps) {
  const headingId = useId();
  const result = useMemo(
    () => upcomingReserveKopecks == null
      ? null
      : calculateRepairVsSell({ cost, watch, upcomingReserveKopecks }),
    [cost, watch, upcomingReserveKopecks],
  );
  const advisory: RepairVsSellAIRequest | null = result?.verdict && advisoryAvailable ? {
    consent: true,
    marketValueKopecks: result.marketPriceKopecks,
    annualCostKopecks: result.annualServiceKopecks,
    plannedRepairKopecks: result.upcomingReserveKopecks,
    forecast12mKopecks: result.projectedBurdenKopecks,
    repairRatioPercent: result.sharePercent,
    recommendationHint: result.verdict,
  } : null;
  const staleMarket = marketStale || Boolean(result?.priceStale);
  const qualification = [
    forecastIncomplete ? t("RepairVsSellCard.the12MonthServiceForecastMayBeToo") : null,
    staleMarket ? t("RepairVsSellCard.theListingPriceIsOutOfDateRefresh") : null,
  ].filter((note): note is string => note != null).join(" ");

  let statusText = "";
  if (upcomingReserveKopecks == null) {
    statusText = reserveLoading
      ? t("RepairVsSellCard.loadingThe12MonthServiceForecast")
      : reserveFailed
        ? t("RepairVsSellCard.couldNotLoadTheServiceScheduleForThis")
        : t("RepairVsSellCard.noServiceScheduleDataForTheNext12");
  }
  const missingPrice = !result && !latestMarketPrice(watch);

  return (
    <section
      className="cost-surface repair-sell-card"
      data-verdict={result?.verdict ?? undefined}
      aria-labelledby={headingId}
    >
      <header className="cost-surface-head flex flex-wrap items-start justify-between gap-2 min-w-0">
        <div className="cost-surface-title-group min-w-0">
          <p className="cost-surface-kicker">{t("RepairVsSellCard.repairOrSell12Months")}</p>
          <h4 id={headingId} className="cost-surface-title">{t("RepairVsSellCard.repairOrSell")}</h4>
        </div>
        <span className="cost-surface-tag">{t("RepairVsSellCard.index")}</span>
      </header>
      {result ? (
        <>
          <dl className="repair-sell-metrics tnum">
            <div>
              <dt>{t("RepairVsSellCard.vehicleValue")}</dt>
              <dd>{money(result.marketPriceKopecks)}</dd>
            </div>
            <div>
              <dt>{t("RepairVsSellCard.12MonthUpkeep")}</dt>
              <dd>{money(result.projectedBurdenKopecks)}</dd>
            </div>
          </dl>
          {result.verdict ? <p className="repair-sell-verdict">
            <span className="repair-sell-badge">{result.verdictLabel}</span>
          </p> : <p className="expenses-meta repair-sell-qualification" role="note">{t("R5Parts.shortHistory")}</p>}
          <div className="repair-sell-share-row tnum">
            <span>{t("RepairVsSellCard.shareOfVehicleValue")}</span>
            <strong>{formatShare(result.sharePercent)}%</strong>
          </div>
          <div
            className="repair-sell-bar"
            role="img"
            aria-label={`${t("RepairVsSellCard.upkeepCosts")} ${formatShare(result.sharePercent)}% ${t("RepairVsSellCard.ofTheVehicleValue")}`}
          >
            <span style={{ inlineSize: `${Math.max(2, result.barPercent)}%` }} />
          </div>
          <p className="expenses-meta repair-sell-detail">
            {t("R5Parts.projectedService", { from: formatDateRu(cost.from, 0), through: formatDateRu(cost.through, 0) })}{" "}
            {money(result.annualServiceKopecks)} {t("RepairVsSellCard.12MonthServiceReserve")}{" "}
            {money(result.upcomingReserveKopecks)}.
          </p>
          <p className="expenses-meta repair-sell-detail">
            {t("RepairVsSellCard.listingPrice")} {formatMonthRu(result.priceMonth)}
          </p>
          {qualification ? (
            <p className="expenses-meta repair-sell-qualification" role="note">
              {qualification}
            </p>
          ) : null}
          {advisory && <RepairAdvisory key={JSON.stringify(advisory)} input={advisory} />}
        </>
      ) : statusText && (
        <p role="status" className="expenses-status repair-sell-status">{statusText}</p>
      )}
      {missingPrice && <div className="grid gap-2 justify-items-start">
        <p role="status" className="expenses-meta">{isOffline ? t("R5Parts.pricesOffline")
          : onRetryMarket ? t("R5Parts.priceLoadFailed")
          : watch === undefined ? t("MarketPrices.loadingPrices")
          : onSetUpMarket ? t("RepairVsSellCard.aCurrentListingPriceIsRequiredToCalculate") : t("R5Parts.ownerSetsPrices")}</p>
        {!isOffline && (onRetryMarket
          ? <button type="button" className="expenses-control" onClick={onRetryMarket}>{t("MarketPrices.retry")}</button>
          : onSetUpMarket && <button type="button" className="expenses-control" aria-haspopup="dialog" onClick={onSetUpMarket}>
            {t("R5Parts.setUpPrices")}
          </button>)}
      </div>}
    </section>
  );
}

function RepairAdvisory({ input }: { input: RepairVsSellAIRequest }) {
  const { api } = useCarScope();
  const advisory = useMutation({
    networkMode: "always",
    gcTime: 0,
    mutationFn: () => api.repairVsSellAI(input),
  });
  const result = advisory.data;
  return (
    <div className="form-group">
      <p className="expenses-meta">{t("RepairVsSellCard.forThisAnalysisWeSendAITheVehicle")}</p>
      <button type="button" className="expenses-control" disabled={advisory.isPending} onClick={() => advisory.mutate()}>
        {advisory.isPending ? t("RepairVsSellCard.preparingAnalysis") : t("RepairVsSellCard.analyzeWithAI")}
      </button>
      {advisory.isError && <p role="alert">{getErrorMessage(advisory.error)}</p>}
      {result && <section className="own-ai-reply" aria-label={t("RepairVsSellCard.aiAnalysis")} aria-live="polite">
        <strong>{REPAIR_SELL_VERDICT_LABELS[result.verdict]}</strong>
        <p>{result.summary}</p>
        <AdvisoryPoints title={t("RepairVsSellCard.reasonsToRepair")} points={result.prosRepair} />
        <AdvisoryPoints title={t("RepairVsSellCard.reasonsToSell")} points={result.prosSell} />
        <AdvisoryPoints title={t("RepairVsSellCard.whatToCheck")} points={result.watchouts} />
      </section>}
    </div>
  );
}

function AdvisoryPoints({ title, points }: { title: string; points: string[] }) {
  return <>
    <strong>{title}</strong>
    <ul>{points.map(point => <li key={point}>{point}</li>)}</ul>
  </>;
}
