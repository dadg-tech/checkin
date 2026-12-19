import { useId, useMemo } from "react";
import { useMutation } from "@tanstack/react-query";
import type { MarketWatch, OwnershipCost, RepairVsSellAIRequest } from "@shared/types";
import { getErrorMessage } from "../lib/api.ts";
import { useCarScope } from "../lib/car-scope.ts";
import { formatMonthRu } from "../lib/date.ts";
import { formatWrappableKopecks as money } from "../lib/money.ts";
import { calculateRepairVsSell, REPAIR_SELL_VERDICT_LABELS } from "../lib/repair-vs-sell.ts";
import "./RepairVsSellCard.css";

export interface RepairVsSellCardProps {
  cost: OwnershipCost;
  watch?: MarketWatch | null;
  upcomingReserveKopecks?: number;
  reserveLoading?: boolean;
  reserveFailed?: boolean;
  forecastIncomplete?: boolean;
  marketStale?: boolean;
  advisoryAvailable?: boolean;
}

function formatShare(value: number): string {
  return Number.isInteger(value) ? String(value) : value.toFixed(1).replace(".", ",");
}

export function RepairVsSellCard({
  cost,
  watch,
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
  const advisory: RepairVsSellAIRequest | null = result && advisoryAvailable ? {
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
    forecastIncomplete ? "Прогноз ТО на 12 месяцев неполный: часть работ без цены или срока — оценка может быть занижена." : null,
    staleMarket ? "Цена авто по объявлениям устарела — обновите мониторинг для точной оценки." : null,
  ].filter((note): note is string => note != null).join(" ");

  let statusText = "";
  if (upcomingReserveKopecks == null) {
    statusText = reserveLoading
      ? "Загружаем прогноз ТО на 12 месяцев…"
      : reserveFailed
        ? "Не удалось загрузить план ТО для оценки."
        : "Нет данных плана ТО на 12 месяцев.";
  } else if (!result) {
    statusText = "Нужна актуальная цена авто в объявлениях, чтобы рассчитать индекс.";
  }

  return (
    <section
      className="cost-surface repair-sell-card"
      data-verdict={result?.verdict}
      aria-labelledby={headingId}
    >
      <header className="cost-surface-head">
        <div className="cost-surface-title-group">
          <p className="cost-surface-kicker">Ремонт или продажа · 12 мес.</p>
          <h4 id={headingId} className="cost-surface-title">Ремонтировать vs Продать</h4>
        </div>
        <span className="cost-surface-tag">Индекс</span>
      </header>
      {result ? (
        <>
          <dl className="repair-sell-metrics tnum">
            <div>
              <dt>Цена авто</dt>
              <dd>{money(result.marketPriceKopecks)}</dd>
            </div>
            <div>
              <dt>Обслуживание за 12 мес.</dt>
              <dd>{money(result.projectedBurdenKopecks)}</dd>
            </div>
          </dl>
          <p className="repair-sell-verdict">
            <span className="repair-sell-badge">{result.verdictLabel}</span>
          </p>
          <div className="repair-sell-share-row tnum">
            <span>Доля от цены авто</span>
            <strong>{formatShare(result.sharePercent)}%</strong>
          </div>
          <div
            className="repair-sell-bar"
            role="img"
            aria-label={`Нагрузка на обслуживание ${formatShare(result.sharePercent)}% от цены авто`}
          >
            <span style={{ inlineSize: `${Math.max(2, result.barPercent)}%` }} />
          </div>
          <p className="expenses-meta repair-sell-detail">
            ТО и ремонт за год по факту {money(result.annualServiceKopecks)} + резерв ТО на 12 мес.{" "}
            {money(result.upcomingReserveKopecks)}.
          </p>
          <p className="expenses-meta repair-sell-detail">
            Цена по объявлениям · {formatMonthRu(result.priceMonth)}
          </p>
          {qualification ? (
            <p className="expenses-meta repair-sell-qualification" role="note">
              {qualification}
            </p>
          ) : null}
          {advisory && <RepairAdvisory key={JSON.stringify(advisory)} input={advisory} />}
        </>
      ) : (
        <p role="status" className="expenses-status repair-sell-status">{statusText}</p>
      )}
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
      <p className="expenses-meta">Для разбора отправим ИИ данные автомобиля без VIN и госномера, оценку стоимости и прогноз расходов.</p>
      <button type="button" className="expenses-control" disabled={advisory.isPending} onClick={() => advisory.mutate()}>
        {advisory.isPending ? "Готовим разбор…" : "Разобрать с ИИ"}
      </button>
      {advisory.isError && <p role="alert">{getErrorMessage(advisory.error)}</p>}
      {result && <section className="own-ai-reply" aria-label="Разбор с ИИ" aria-live="polite">
        <strong>{REPAIR_SELL_VERDICT_LABELS[result.verdict]}</strong>
        <p>{result.summary}</p>
        <AdvisoryPoints title="В пользу ремонта" points={result.prosRepair} />
        <AdvisoryPoints title="В пользу продажи" points={result.prosSell} />
        <AdvisoryPoints title="Что проверить" points={result.watchouts} />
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
