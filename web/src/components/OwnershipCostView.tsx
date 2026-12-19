import { useCallback, useMemo, useRef, useState } from "react";
import type {
  ForecastEntry,
  ForecastResult,
  FuelStats,
  MaintenanceItem,
  MarketWatch,
  OwnershipCost,
} from "@shared/types";
import { buildCostReadModel, type ForecastMonths, type RealizedCost, type ReserveCost } from "../lib/cost-read-model.ts";
import { formatDateRu, formatMonthRu, todayIso } from "../lib/date.ts";
import { buildForecast } from "../lib/forecast.ts";
import { formatOdometerKm, formatWrappableKopecks as money } from "../lib/money.ts";
import { useGarageAccess } from "../lib/garage-access.tsx";
import { useAssistantStatusQuery, useMaintenanceQuery, useOdometerQuery } from "../lib/queries.ts";
import { useTabFilter } from "../lib/tab-memory.ts";
import { calculateTransportTax, parseHorsepower, type TransportTaxResult } from "../lib/transport-tax.ts";
import { RepairVsSellCard } from "./RepairVsSellCard.tsx";
import { TcoSimulatorPanel } from "./TcoSimulatorPanel.tsx";
import { TransportTaxCard } from "./TransportTaxCard.tsx";
import "./OwnershipCostView.css";

const RESERVE_MONTHS = [3, 6, 12] as const;

export interface OwnershipCostViewProps {
  cost?: OwnershipCost;
  watch?: MarketWatch | null;
  serverForecast?: ForecastResult;
  onOpenMaintenanceItem?: (item: MaintenanceItem) => void;
  carId?: number;
  carSpec?: string;
  engineSpec?: string;
  cityCode?: string;
  fuelStats?: FuelStats;
  isOffline?: boolean;
}

interface UnifiedCostScreenProps extends OwnershipCostViewProps {
  cost: OwnershipCost;
  includeMarket: boolean;
  onIncludeMarketChange: (checked: boolean) => void;
}

function RealizedSurface({
  realized,
  watch,
  onIncludeMarketChange,
}: {
  realized: RealizedCost;
  watch?: MarketWatch | null;
  onIncludeMarketChange: (checked: boolean) => void;
}) {
  const total = money(realized.totalKopecks);
  const year = Number(realized.through.slice(0, 4));
  const tires = !realized.tireSets || (realized.tireMileageMissing && !realized.tiresKopecks)
    ? "—"
    : money(realized.tiresKopecks);
  const depreciation = realized.depreciation;
  const hasMarketRange = depreciation.fromMonth != null && depreciation.toMonth != null;

  return (
    <section className="cost-surface cost-surface-realized" aria-labelledby="cost-realized-heading">
      <header className="cost-surface-head">
        <div className="cost-surface-title-group">
          <p className="cost-surface-kicker">TCO · реализованные расходы</p>
          <h4 id="cost-realized-heading" className="cost-surface-title">Фактический TCO</h4>
        </div>
        <span className="cost-surface-tag">Факт</span>
      </header>
      <div className="cost-realized-layout">
        <div className="cost-realized-summary">
          <p className="expenses-metric-total" aria-live="polite" data-long={total.length > 13 || undefined}>{total}</p>
          <p className="expenses-meta expenses-tracking-note">
            {formatDateRu(realized.from, year)} — {formatDateRu(realized.through, 0)} · {realized.days} дн.
            {realized.distanceKm != null && <> · {formatOdometerKm(realized.distanceKm)}</>}
          </p>
          <dl className="expenses-metrics">
            <div>
              <dt>За километр</dt>
              <dd>{realized.perKmKopecks == null ? "—" : money(realized.perKmKopecks, { alwaysShowKopecks: true }) + "/км"}</dd>
            </div>
            <div>
              <dt>За день</dt>
              <dd>{money(realized.perDayKopecks, { alwaysShowKopecks: true })}/день</dd>
            </div>
          </dl>
          {!realized.distanceKm && (
            <p className="expenses-meta expenses-tracking-note">Для цены километра нужны два замера с ростом пробега.</p>
          )}
        </div>
        <div className="cost-layers">
          <div className="expenses-ledger-line"><span>Топливо и мойки</span><strong>{money(realized.fuelWashKopecks)}</strong></div>
          {realized.parkingKopecks !== 0 && (
            <div className="expenses-ledger-line"><span>Парковки и дороги</span><strong>{money(realized.parkingKopecks)}</strong></div>
          )}
          {realized.otherKopecks > 0 && (
            <div className="expenses-ledger-line"><span>Прочие платежи</span><strong>{money(realized.otherKopecks)}</strong></div>
          )}
          <div>
            <div className="expenses-ledger-line"><span>ТО, шины, страховка</span><strong>{money(realized.maintenanceKopecks)}</strong></div>
            <div className="expenses-meta">
              ТО {money(realized.serviceKopecks)} · Шины {tires} · Документы и страховка {money(realized.insuranceKopecks)}
            </div>
            {realized.tireMileageMissing && (
              <p className="expenses-meta">Для части шин не хватает замеров. Укажите переобувку и пробег в «Гараже».</p>
            )}
          </div>
          <div>
            <label className="expenses-ledger-line cost-market">
              <input
                type="checkbox"
                checked={depreciation.included}
                disabled={!depreciation.available}
                onChange={event => onIncludeMarketChange(event.target.checked)}
              />
              <span>Изменение цены авто</span>
              <strong>{depreciation.included ? money(depreciation.changeKopecks) : "—"}</strong>
            </label>
            <div className="expenses-meta">
              {depreciation.available
                ? (
                  hasMarketRange
                    ? <>По среднему изменению за день в объявлениях ({formatMonthRu(depreciation.fromMonth!).toLowerCase()} — {formatMonthRu(depreciation.toMonth!).toLowerCase()}). Рост цены уменьшает расходы.</>
                    : "По среднему изменению за день в объявлениях. Рост цены уменьшает расходы."
                )
                : watch
                  ? "Для оценки не хватает актуальных цен за выбранный период."
                  : "Мониторинг можно настроить ниже в разделе «Цены в объявлениях»."}
            </div>
          </div>
          <details className="expenses-meta">
            <summary>Как считаем стоимость</summary>
            <p>Страховку и документы распределяем по дням на год или на срок из плана. Для ТО берём срок или пробег из плана, в зависимости от того, что наступит раньше. Если интервала нет, берём год.</p>
            <p>Шины учитываем по пробегу комплекта и его ресурсу. В «Гараже» привяжите покупку к комплекту, чтобы вместо всей суммы учесть износ.</p>
            <p>Парковки, платные дороги, ремонты и остальные разовые платежи учитываем в день оплаты. Копилка и резерв на плановое ТО в итог не входят.</p>
          </details>
        </div>
      </div>
    </section>
  );
}

function ReserveEntry({
  entry,
  item,
  onOpenMaintenanceItem,
}: {
  entry: ForecastEntry;
  item?: MaintenanceItem;
  onOpenMaintenanceItem?: (item: MaintenanceItem) => void;
}) {
  const content = (
    <>
      <span className="cost-reserve-entry-main">
        <span className="cost-reserve-entry-title">{entry.title}</span>
        <span className="expenses-meta">
          {entry.reason === "overdue" ? "Просрочено" : formatDateRu(entry.date)}
          {entry.reason === "mileage" && " · по пробегу"}
          {entry.source === "history" && " · цена прошлой работы"}
        </span>
      </span>
      <span className="cost-reserve-entry-amount">
        {entry.amountKopecks != null ? money(entry.amountKopecks) : "Без цены"}
      </span>
    </>
  );
  if (onOpenMaintenanceItem && item) {
    return (
      <button
        type="button"
        className="cost-reserve-entry cost-reserve-entry-button"
        aria-label={`Открыть дело «${entry.title}»`}
        onClick={() => onOpenMaintenanceItem(item)}
      >
        {content}
      </button>
    );
  }
  return <div className="cost-reserve-entry">{content}</div>;
}

function ReserveSurface({
  reserve,
  months,
  onMonthsChange,
  today,
  items,
  onOpenMaintenanceItem,
  loading,
  failed,
}: {
  reserve: ReserveCost;
  months: ForecastMonths;
  onMonthsChange: (months: ForecastMonths) => void;
  today: string;
  items: MaintenanceItem[] | undefined;
  onOpenMaintenanceItem?: (item: MaintenanceItem) => void;
  loading: boolean;
  failed: boolean;
}) {
  const year = Number(today.slice(0, 4));
  const maxGroupTotal = Math.max(0, ...reserve.groups.map(group => group.totalKopecks));
  const itemById = new Map((items ?? []).map(item => [item.id, item]));
  const hasMileageGap = reserve.unscheduled.length > 0 || reserve.calendarOnly.length > 0;
  const hasGaps = reserve.unknownCount > 0 || reserve.missingTarget.length > 0 || hasMileageGap;

  return (
    <section className="cost-surface cost-surface-reserve" aria-labelledby="cost-reserve-heading" id="cost-reserve">
      <header className="cost-surface-head">
        <div className="cost-surface-title-group">
          <p className="cost-surface-kicker">LCCA · 3 / 6 / 12 мес.</p>
          <h4 id="cost-reserve-heading" className="cost-surface-title">Резерв на плановое ТО</h4>
        </div>
        <span className="cost-surface-tag">Прогноз</span>
      </header>
      <p className="cost-reserve-badge">Прогнозный резерв · не входит в факт TCO</p>
      <div className="cost-reserve-controls">
        <div role="group" aria-label="Период резерва ТО" className="cost-reserve-switch">
          {RESERVE_MONTHS.map(option => (
            <button
              key={option}
              type="button"
              aria-pressed={months === option}
              onClick={() => onMonthsChange(option)}
            >
              {option} мес
            </button>
          ))}
        </div>
      </div>
      {reserve.hasData ? (
        <>
          <dl className="cost-reserve-metrics">
            <div>
              <dt>В месяц</dt>
              <dd>{money(reserve.monthlyReserveKopecks)}/мес</dd>
            </div>
            <div>
              <dt>За {reserve.months} мес.</dt>
              <dd>{money(reserve.totalKopecks)}</dd>
            </div>
          </dl>
          <p className="expenses-meta">
            ТО и документы · {formatDateRu(today, year)} — {formatDateRu(reserve.until, year)}
          </p>
          {reserve.groups.length > 0 ? (
            <ol className="cost-reserve-groups">
              {reserve.groups.map(group => (
                <li key={group.month} className="cost-reserve-month">
                  <div className="cost-reserve-month-head">
                    <strong>{formatMonthRu(group.month)}</strong>
                    <strong>{group.pricedCount > 0 ? money(group.totalKopecks) : "Без цены"}</strong>
                  </div>
                  {maxGroupTotal > 0 && group.pricedCount > 0 && (
                    <div className="cost-reserve-bar" aria-hidden="true">
                      <span style={{ inlineSize: `${Math.max(4, group.totalKopecks / maxGroupTotal * 100)}%` }} />
                    </div>
                  )}
                  <ul className="cost-reserve-entries">
                    {group.entries.map(entry => (
                      <li key={`${entry.itemId}/${entry.date}`}>
                        <ReserveEntry
                          entry={entry}
                          item={itemById.get(entry.itemId)}
                          onOpenMaintenanceItem={onOpenMaintenanceItem}
                        />
                      </li>
                    ))}
                  </ul>
                </li>
              ))}
            </ol>
          ) : (
            <p className="expenses-meta">На этот период запланированных трат по плану ТО нет.</p>
          )}
          {hasGaps && (
            <div className="cost-reserve-gaps">
              {reserve.unknownCount > 0 && (
                <p className="cost-reserve-gap">В сумму не вошли позиции без цены ({reserve.unknownCount}).</p>
              )}
              {reserve.missingTarget.length > 0 && (
                <p className="cost-reserve-gap">
                  Чтобы учесть «{reserve.missingTarget.join("», «")}», укажите дату или пробег следующего выполнения в разделе «ТО».
                </p>
              )}
              {reserve.unscheduled.length > 0 && (
                <p className="cost-reserve-gap">Не удалось рассчитать срок по пробегу для «{reserve.unscheduled.join("», «")}».</p>
              )}
              {reserve.calendarOnly.length > 0 && (
                <p className="cost-reserve-gap">Учитываем только дату для «{reserve.calendarOnly.join("», «")}».</p>
              )}
              {hasMileageGap && (
                <p className="cost-reserve-gap">
                  Для прогноза нужны растущие показания одометра за два разных дня в последние 90 дней.
                </p>
              )}
            </div>
          )}
        </>
      ) : (
        <p role="status" className="expenses-status cost-reserve-status">
          {loading ? "Загружаем план ТО…" : failed ? "Не удалось загрузить план ТО для резерва." : "Нет данных для расчёта резерва."}
        </p>
      )}
      <details className="expenses-meta cost-reserve-more">
        <summary>Как считаем резерв</summary>
        <p>Считаем по ближайшему сроку из двух — дате или пробегу. Повторы отсчитываем от предполагаемого выполнения, просроченные дела учитываем сегодня. Берём цену из плана или последней работы. Топливо и внеплановый ремонт в резерв не входят.</p>
      </details>
    </section>
  );
}

function UnifiedCostScreen({
  cost,
  watch,
  serverForecast,
  onOpenMaintenanceItem,
  includeMarket,
  onIncludeMarketChange,
  carId,
  carSpec,
  engineSpec,
  cityCode,
  fuelStats,
  isOffline = false,
}: UnifiedCostScreenProps) {
  const { manageCar } = useGarageAccess();
  const advisoryEnabled = manageCar && !isOffline;
  const aiStatus = useAssistantStatusQuery(advisoryEnabled);
  const maintenance = useMaintenanceQuery();
  const odometer = useOdometerQuery(true);
  const [months, setMonths] = useState<ForecastMonths>(3);
  const today = todayIso();
  const items = maintenance.data?.items;
  const readings = odometer.data?.items;
  const model = useMemo(() => buildCostReadModel({
    cost,
    watch,
    includeMarket,
    currentMonth: today.slice(0, 7),
    serverForecast,
    items,
    readings,
    today,
    months,
  }), [cost, watch, includeMarket, serverForecast, items, readings, today, months]);
  const twelveMonthReserve = useMemo(() => {
    if (items === undefined || readings === undefined) return undefined;
    return buildForecast(items, readings, today, 12);
  }, [items, readings, today]);
  const fallbackTax = useMemo(() => {
    const horsepower = parseHorsepower(engineSpec) ?? parseHorsepower(carSpec);
    return horsepower == null ? null : calculateTransportTax({ horsepower, cityCode, today });
  }, [engineSpec, carSpec, cityCode, today]);
  // TransportTaxCard owns the manual horsepower/region override; mirror its
  // current result so the what-if simulator always uses the same tax.
  const taxInputKey = `${carId ?? ""}|${cityCode ?? ""}|${carSpec ?? ""}|${engineSpec ?? ""}`;
  const taxInputKeyRef = useRef(taxInputKey);
  taxInputKeyRef.current = taxInputKey;
  const [cardTax, setCardTax] = useState<{
    key: string;
    tax: TransportTaxResult | null;
  } | null>(null);
  const handleTaxChange = useCallback((nextTax: TransportTaxResult | null) => {
    setCardTax({ key: taxInputKeyRef.current, tax: nextTax });
  }, []);
  const tax = cardTax?.key === taxInputKey ? cardTax.tax : fallbackTax;
  const realized = model.realized;
  if (!realized) return null;
  const reserveLoading = !model.reserve.hasData && (maintenance.isLoading || odometer.isLoading);
  const reserveFailed = !model.reserve.hasData && (maintenance.isError || odometer.isError);
  const reserve12Loading = twelveMonthReserve === undefined &&
    (maintenance.isLoading || odometer.isLoading);
  const reserve12Failed = twelveMonthReserve === undefined &&
    (maintenance.isError || odometer.isError);

  return (
    <div className="cost-screen tnum">
      <RealizedSurface
        realized={realized}
        watch={watch}
        onIncludeMarketChange={onIncludeMarketChange}
      />
      <ReserveSurface
        reserve={model.reserve}
        months={months}
        onMonthsChange={setMonths}
        today={today}
        items={items}
        onOpenMaintenanceItem={onOpenMaintenanceItem}
        loading={reserveLoading}
        failed={reserveFailed}
      />
      <TransportTaxCard
        carId={carId}
        carSpec={carSpec}
        engineSpec={engineSpec}
        cityCode={cityCode}
        onTaxChange={handleTaxChange}
      />
      <RepairVsSellCard
        cost={cost}
        watch={watch}
        upcomingReserveKopecks={twelveMonthReserve?.totalKopecks}
        reserveLoading={reserve12Loading}
        reserveFailed={reserve12Failed}
        forecastIncomplete={twelveMonthReserve?.incomplete ?? false}
        marketStale={Boolean(watch?.stale)}
        advisoryAvailable={advisoryEnabled && aiStatus.data?.ownerDraftsAvailable === true}
      />
      <TcoSimulatorPanel
        cost={cost}
        fuelStats={fuelStats}
        annualTaxKopecks={tax?.annualTaxKopecks}
      />
    </div>
  );
}

export function OwnershipCostView(props: OwnershipCostViewProps) {
  const [includeMarket, setIncludeMarket] = useTabFilter("includeMarket", false);
  if (!props.cost) {
    return <p role="status" className="expenses-status">За этот период пока нет данных для расчёта стоимости владения.</p>;
  }
  return (
    <UnifiedCostScreen
      {...props}
      cost={props.cost}
      includeMarket={includeMarket}
      onIncludeMarketChange={setIncludeMarket}
    />
  );
}
