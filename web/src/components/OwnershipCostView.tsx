import { t } from "../lib/i18n.ts";
import { distanceFactor } from "../lib/regional.ts";
import { distanceLabel } from "../lib/money.ts";
import { lazy, Suspense, useId, useCallback, useMemo, useRef, useState, type ReactNode } from "react";
import type {
  CarResponse,
  ForecastEntry,
  ForecastResult,
  FuelStats,
  MaintenanceItem,
  MarketWatch,
  OwnershipCost,
  OdometerReading,
} from "@shared/types";
import { buildCostReadModel, type ForecastMonths, type RealizedCost, type ReserveCost } from "../lib/cost-read-model.ts";
import { formatDateRu, formatMonthRu, shiftMonth, todayIso } from "../lib/date.ts";
import { buildForecast } from "../lib/forecast.ts";
import { compareCostMonths } from "../lib/ownership-cost.ts";
import { getCategoryMeta } from "../lib/categories.ts";
import { plannedServiceCost } from "../lib/ownership-comparison.ts";
import { formatOdometerKm, formatSignedPercent, formatWrappableKopecks as money } from "../lib/money.ts";
import { useGarageAccess } from "../lib/garage-access.tsx";
import { useAssistantStatusQuery, useMaintenanceQuery, useOdometerQuery, useSummaryQuery } from "../lib/queries.ts";
import { useCarScope } from "../lib/car-scope.ts";
import { useTabFilter } from "../lib/tab-memory.ts";
import { calculateTransportTax, parseHorsepower, type TransportTaxResult } from "../lib/transport-tax.ts";
import { RepairVsSellCard } from "./RepairVsSellCard.tsx";
import { Icon } from "../ui/Icon.tsx";
import type { TcoSimulatorPanelProps } from "./TcoSimulatorPanel.tsx";
import { currentCurrency } from "../lib/money.ts";
import { TransportTaxCard } from "./TransportTaxCard.tsx";
import "./ExpenseAnalytics.css";
import "./OwnershipCostView.css";
import "./TcoSimulatorPanel.css";

const RESERVE_MONTHS = [3, 6, 12] as const;
const MarketEditor = lazy(() => import("./MarketPrices.tsx").then(module => ({ default: module.MarketEditor })));

export interface OwnershipCostViewProps {
  cost?: OwnershipCost;
  watch?: MarketWatch | null;
  marketCar?: CarResponse;
  onRetryMarket?: () => void;
  monthly?: boolean;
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
  monthly,
  onSetUpMarket,
  onIncludeMarketChange,
}: {
  realized: RealizedCost;
  monthly: boolean;
  onSetUpMarket?: () => void;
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
      <h4 id="cost-realized-heading" className="cost-surface-title">{monthly ? t("OwnershipCostView.monthlyCost") : t("ExpensesTab.ownershipCost")}</h4>
      <div className="cost-realized-layout grid grid-cols-1 gap-4 min-w-0">
        <div className="cost-realized-summary">
          <p className="expenses-metric-total" aria-live="polite" data-long={total.length > 13 || undefined}>{total}</p>
          <p className="expenses-meta expenses-tracking-note">{t("OwnershipCostView.allocatedCosts")}</p>
          <p className="expenses-meta expenses-tracking-note">
            {formatDateRu(realized.from, year)} — {formatDateRu(realized.through, 0)} · {realized.days} {t("OwnershipCostView.days")}
            {realized.distanceKm != null && <> · {formatOdometerKm(realized.distanceKm)}</>}
          </p>
          <dl className="expenses-metrics">
            <div>
              <dt>{distanceFactor === 1 ? t("OwnershipCostView.perKilometer") : t("OwnershipCostView.perMile")}</dt>
              <dd>{realized.perKmKopecks == null ? "—" : money(Math.round(realized.perKmKopecks * distanceFactor), { alwaysShowKopecks: true }) + distanceLabel(t("OwnershipCostView.km"))}</dd>
            </div>
            <div>
              <dt>{t("OwnershipCostView.perDay")}</dt>
              <dd>{money(realized.perDayKopecks, { alwaysShowKopecks: true })}{t("OwnershipCostView.day")}</dd>
            </div>
          </dl>
          {!realized.distanceKm && (
            <p className="expenses-meta expenses-tracking-note">{t("OwnershipCostView.costPerDistanceNeedsTwoIncreasingOdometerReadings")}</p>
          )}
        </div>
        <div className="cost-layers">
          <div className="expenses-ledger-line"><span>{t("OwnershipCostView.fuelAndWashes")}</span><strong>{money(realized.fuelWashKopecks)}</strong></div>
          {realized.parkingKopecks !== 0 && (
            <div className="expenses-ledger-line"><span>{t("OwnershipCostView.parkingAndTolls")}</span><strong>{money(realized.parkingKopecks)}</strong></div>
          )}
          {realized.otherKopecks > 0 && (
            <div className="expenses-ledger-line"><span>{t("OwnershipCostView.otherPayments")}</span><strong>{money(realized.otherKopecks)}</strong></div>
          )}
          <div>
            <div className="expenses-ledger-line"><span>{t("OwnershipCostView.serviceTiresAndInsurance")}</span><strong>{money(realized.maintenanceKopecks)}</strong></div>
            <div className="expenses-meta">
              {t("OwnershipCostView.service")} {money(realized.serviceKopecks)} {t("OwnershipCostView.tires")} {tires} {t("OwnershipCostView.documentsAndInsurance")} {money(realized.insuranceKopecks)}
            </div>
            {realized.tireMileageMissing && (
              <p className="expenses-meta">{t("OwnershipCostView.someTiresLackReadingsRecordTireChangesAnd")}</p>
            )}
          </div>
          {currentCurrency() === "RUB" && <div>
            <label className="expenses-ledger-line cost-market">
              <input
                type="checkbox"
                checked={depreciation.included}
                disabled={!depreciation.available}
                onChange={event => onIncludeMarketChange(event.target.checked)}
              />
              <span>{t("OwnershipCostView.changeInVehicleValue")}</span>
              <strong>{depreciation.included ? money(depreciation.changeKopecks) : "—"}</strong>
            </label>
            <div className="expenses-meta">
              {depreciation.available
                ? (
                  hasMarketRange
                    ? <>{t("OwnershipCostView.basedOnTheAverageDailyChangeInListing")}{formatMonthRu(depreciation.fromMonth!)} — {formatMonthRu(depreciation.toMonth!)}{t("OwnershipCostView.anIncreaseReducesCosts")}</>
                    : t("OwnershipCostView.basedOnTheAverageDailyChangeInListing2")
                )
                : onSetUpMarket
                  ? <button type="button" className="min-h-tap text-action text-start" aria-haspopup="dialog" onClick={onSetUpMarket}>
                      {t("OwnershipCostView.setUpMonitoring")}
                    </button>
                  : t("OwnershipCostView.thereAreTooFewRecentPricesForThis")}
            </div>
          </div>}
          <details className="expenses-meta">
            <summary>{t("OwnershipCostView.howWeCalculateCosts")}</summary>
            <p>{t("OwnershipCostView.weSpreadInsuranceAndDocumentCostsOverA")}</p>
            <p>{t("OwnershipCostView.weCalculateTireWearFromTheDistanceDriven")}</p>
            <p>{t("OwnershipCostView.parkingTollsRepairsAndOtherOneTimeExpenses")}</p>
          </details>
        </div>
      </div>
    </section>
  );
}

function validThreshold(value: string) {
  return /^\d+(?:\.\d{1,2})?$/.test(value) && Number(value) <= Number.MAX_SAFE_INTEGER / 100;
}

function CostChanges({ today, readings, preferenceKey }: {
  today: string; readings: readonly OdometerReading[]; preferenceKey: string;
}) {
  const currentMonth = shiftMonth(today.slice(0, 7), -1);
  const previousMonth = shiftMonth(currentMonth, -1);
  const current = useSummaryQuery(currentMonth);
  const previous = useSummaryQuery(previousMonth);
  const errorId = useId();
  const [saved, setSaved] = useState(() => {
    try {
      const value = localStorage.getItem(preferenceKey);
      return value && validThreshold(value) ? value : "15";
    } catch { return "15"; }
  });
  const [threshold, setThreshold] = useState(saved);
  const invalid = !validThreshold(threshold);
  function changeThreshold(value: string) {
    setThreshold(value);
    if (!validThreshold(value)) return;
    try {
      localStorage.setItem(preferenceKey, value);
      setSaved(value);
    } catch { /* Device storage is optional. */ }
  }
  const display = (value: number | null) => formatSignedPercent(value == null ? null : Math.round(value * 100) / 100);
  const ready = current.data?.month === currentMonth && previous.data?.month === previousMonth &&
    !current.isPlaceholderData && !previous.isPlaceholderData;
  const comparison = ready ? compareCostMonths(current.data!, previous.data!, readings) : null;
  const limit = Number(invalid ? saved : threshold);
  const enabled = Number.isFinite(limit) && limit > 0;
  const alerts = comparison?.categories.filter(group => group.reaches(limit)) ?? [];
  const distance = distanceFactor === 1 ? t("CostChanges.perKm") : t("CostChanges.perMile");
  return <section className="cost-surface grid-cols-1" aria-labelledby="cost-changes-title">
    <h4 id="cost-changes-title" className="cost-surface-title">{t("CostChanges.title")}</h4>
    <p className="expenses-meta">{formatMonthRu(previousMonth)} → {formatMonthRu(currentMonth)}</p>
    {comparison ? <>
      <div className="expenses-ledger-line"><span>{distance}</span><strong>{display(comparison.perKm) ?? "—"}</strong></div>
      <div className="expenses-ledger-line"><span>{distanceFactor === 1 ? t("CostChanges.fuelPerKm") : t("CostChanges.fuelPerMile")}</span><strong>{display(comparison.fuelPerKm) ?? "—"}</strong></div>
      {comparison.categories.map(({ category, before, next, percent }) =>
        <div key={category} className="expenses-ledger-line">
          <span>{getCategoryMeta(category).label}</span>
          <strong>{money(Math.round(before))} → {money(Math.round(next))} {display(percent)}</strong>
        </div>
      )}
      {(comparison.oneOff !== 0 || comparison.previousOneOff !== 0) && <div className="expenses-ledger-line">
        <span>{t("CostChanges.oneOff")}</span><strong>{money(comparison.previousOneOff)} → {money(comparison.oneOff)}</strong>
      </div>}
      <p className="expenses-meta">{t("CostChanges.method")}</p>
      <label className="grid grid-cols-1 min-w-0 gap-1">
        {t("CostChanges.threshold")}
        <input type="number" min="0" step="0.01" inputMode="decimal" className="input box-border min-h-tap w-full min-w-0 max-w-full"
          aria-invalid={invalid || undefined} aria-describedby={invalid ? errorId : undefined}
          value={threshold} onChange={event => changeThreshold(event.target.value)} />
      </label>
      {invalid && <p id={errorId} role="alert" className="text-danger">{t("CostChanges.invalidThreshold", { percent: saved })}</p>}
      {!invalid && saved !== threshold && <p role="status">{t("CostChanges.sessionOnly")}</p>}
      {enabled && (alerts.length > 0 || comparison.perKmReaches(limit) || comparison.fuelPerKmReaches(limit)) &&
        <p role="status">{t("CostChanges.alert", { percent: limit })} {[
          ...(comparison.perKmReaches(limit) ? [distance] : []),
          ...(comparison.fuelPerKmReaches(limit) ? [t("categories.fuel")] : []),
          ...alerts.map(group => getCategoryMeta(group.category).label),
        ].filter((label, index, all) => all.indexOf(label) === index).join(", ")}</p>}
    </> : <p className="expenses-meta">{current.isLoading || previous.isLoading ? t("ForecastBudget.loading") : t("CostChanges.missing")}</p>}
  </section>;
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
      <span className="cost-reserve-entry-main grid min-w-0 wrap-anywhere">
        <span className="cost-reserve-entry-title">{entry.title}</span>
        <span className="expenses-meta">
          {entry.reason === "overdue" ? t("OwnershipCostView.overdue") : formatDateRu(entry.date)}
          {entry.reason === "mileage" && t("OwnershipCostView.byDistance")}
          {entry.source === "history" && t("OwnershipCostView.previousServiceCost")}
        </span>
      </span>
      <span className="cost-reserve-entry-amount min-w-0 wrap-anywhere">
        {entry.amountKopecks != null ? money(entry.amountKopecks) : t("OwnershipCostView.noPrice")}
      </span>
    </>
  );
  if (onOpenMaintenanceItem && item) {
    return (
      <button
        type="button"
        className="cost-reserve-entry cost-reserve-entry-button"
        aria-label={`${t("OwnershipCostView.openItem")} “${entry.title}”`}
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
  status,
}: {
  reserve: ReserveCost;
  months: ForecastMonths;
  onMonthsChange: (months: ForecastMonths) => void;
  today: string;
  items: MaintenanceItem[] | undefined;
  onOpenMaintenanceItem?: (item: MaintenanceItem) => void;
  status: ReactNode;
}) {
  const year = Number(today.slice(0, 4));
  const maxGroupTotal = Math.max(0, ...reserve.groups.map(group => group.totalKopecks));
  const itemById = new Map((items ?? []).map(item => [item.id, item]));
  const hasMileageGap = reserve.unscheduled.length > 0 || reserve.calendarOnly.length > 0;
  const hasGaps = reserve.unknownCount > 0 || reserve.missingTarget.length > 0 || hasMileageGap;

  return (
    <section className="cost-surface cost-surface-reserve" aria-labelledby="cost-reserve-heading" id="cost-reserve">
      <header className="cost-surface-head flex flex-wrap items-start justify-between gap-2 min-w-0">
        <h4 id="cost-reserve-heading" className="cost-surface-title">{t("OwnershipCostView.plannedServiceReserve")}</h4>
        <span className="cost-surface-tag">{t("OwnershipCostView.forecast")}</span>
      </header>
      <p className="cost-reserve-badge">{t("OwnershipCostView.forecastReserveExcludedFromActualTCO")}</p>
      {status}
      <div className="cost-reserve-controls flex flex-wrap items-center gap-2 min-w-0">
        <div role="group" aria-label={t("OwnershipCostView.serviceReservePeriod")} className="cost-reserve-switch inline-flex min-w-0">
          {RESERVE_MONTHS.map(option => (
            <button
              key={option}
              type="button"
              aria-pressed={months === option}
              onClick={() => onMonthsChange(option)}
            >
              {option} {t("OwnershipCostView.mo")}
            </button>
          ))}
        </div>
      </div>
      {reserve.hasData ? (
        <>
          <dl className="cost-reserve-metrics grid grid-cols-2 gap-2 min-w-0">
            <div>
              <dt>{t("OwnershipCostView.perMonth")}</dt>
              <dd>{money(reserve.monthlyReserveKopecks)}{t("OwnershipCostView.mo2")}</dd>
            </div>
            <div>
              <dt>{t("OwnershipCostView.over")} {reserve.months} {t("OwnershipCostView.mo3")}</dt>
              <dd>{money(reserve.totalKopecks)}</dd>
            </div>
          </dl>
          <p className="expenses-meta">
            {t("OwnershipCostView.serviceAndDocuments")} {formatDateRu(today, year)} — {formatDateRu(reserve.until, year)}
          </p>
          {reserve.groups.length > 0 ? (
            <ol className="cost-reserve-groups grid gap-3 min-w-0">
              {reserve.groups.map(group => (
                <li key={group.month} className="cost-reserve-month grid gap-2 min-w-0">
                  <div className="cost-reserve-month-head flex flex-wrap items-baseline justify-between min-w-0">
                    <strong>{formatMonthRu(group.month)}</strong>
                    <strong>{group.pricedCount > 0 ? money(group.totalKopecks) : t("OwnershipCostView.noPrice")}</strong>
                  </div>
                  {maxGroupTotal > 0 && group.pricedCount > 0 && (
                    <div className="cost-reserve-bar" aria-hidden="true">
                      <span style={{ inlineSize: `${Math.max(4, group.totalKopecks / maxGroupTotal * 100)}%` }} />
                    </div>
                  )}
                  <ul className="cost-reserve-entries grid gap-1 min-w-0">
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
            <p className="expenses-meta">{t("OwnershipCostView.noScheduledExpensesForThisPeriod")}</p>
          )}
          {hasGaps && (
            <div className="cost-reserve-gaps grid gap-1">
              {reserve.unknownCount > 0 && (
                <p className="cost-reserve-gap">{t("OwnershipCostView.itemsWithoutPricesExcluded")}{reserve.unknownCount}).</p>
              )}
              {reserve.missingTarget.length > 0 && (
                <p className="cost-reserve-gap">
                  {t("OwnershipCostView.toInclude")}{reserve.missingTarget.join(t("OwnershipCostView.label"))}{t("OwnershipCostView.setTheNextDueDateOrOdometerReading")}
                </p>
              )}
              {reserve.unscheduled.length > 0 && (
                <p className="cost-reserve-gap">{t("OwnershipCostView.couldNotEstimateADueDateFromMileage")}{reserve.unscheduled.join(t("OwnershipCostView.label"))}{t("OwnershipCostView.label2")}</p>
              )}
              {reserve.calendarOnly.length > 0 && (
                <p className="cost-reserve-gap">{t("OwnershipCostView.usingTheDateOnlyFor")}{reserve.calendarOnly.join(t("OwnershipCostView.label"))}{t("OwnershipCostView.label2")}</p>
              )}
              {hasMileageGap && (
                <p className="cost-reserve-gap">
                  {t("OwnershipCostView.theForecastNeedsTwoIncreasingOdometerReadingsOn")}
                </p>
              )}
            </div>
          )}
        </>
      ) : !status && (
        <p role="status" className="expenses-status cost-reserve-status">
          {t("OwnershipCostView.noDataToCalculateTheReserve")}
        </p>
      )}
      <details className="expenses-meta cost-reserve-more">
        <summary>{t("OwnershipCostView.howWeCalculateTheReserve")}</summary>
        <p>{t("OwnershipCostView.weUseTheEarlierOfTheDueDate")}</p>
      </details>
    </section>
  );
}

function UnifiedCostScreen({
  cost,
  watch,
  marketCar,
  onRetryMarket,
  monthly = true,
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
  const [editingMarket, setEditingMarket] = useState(false);
  const canSetUpMarket = currentCurrency() === "RUB" && watch !== undefined && manageCar && marketCar && !marketCar.archivedAt && !isOffline;
  const scope = useCarScope();
  const costAlertKey = `checkin.cost-alert.v1:${scope.userId}:${scope.carId}`;
  const rubLedger = currentCurrency() === "RUB";
  const advisoryEnabled = rubLedger && manageCar && !isOffline;
  const aiStatus = useAssistantStatusQuery(advisoryEnabled);
  const maintenance = useMaintenanceQuery();
  const odometer = useOdometerQuery(true);
  const [months, setMonths] = useState<ForecastMonths>(3);
  const today = todayIso();
  const items = maintenance.data?.items;
  const readings = odometer.data?.items;
  const model = useMemo(() => buildCostReadModel({
    cost,
    watch: rubLedger ? watch : undefined,
    includeMarket: rubLedger && includeMarket,
    currentMonth: today.slice(0, 7),
    serverForecast,
    items,
    readings,
    today,
    months,
  }), [cost, rubLedger, watch, includeMarket, serverForecast, items, readings, today, months]);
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
  const tax = currentCurrency() !== "RUB" ? null : cardTax?.key === taxInputKey ? cardTax.tax : fallbackTax;
  const realized = model.realized;
  if (!realized) return null;
  const paused = isOffline || maintenance.isPaused || odometer.isPaused;
  const failed = [maintenance, odometer].filter(query => query.isError);
  const loading = !paused && (maintenance.isLoading || odometer.isLoading);
  const reserveStatus = paused || failed.length > 0 || (!model.reserve.hasData && loading)
    ? <p role="status" className="expenses-status cost-reserve-status">
      {paused ? t("OwnershipSheet.forecastOffline") : failed.length > 0 ? <>
        {t("OwnershipCostView.couldNotLoadTheServiceScheduleForThis")}{" "}
        <button type="button" className="expenses-control" disabled={failed.some(query => query.isFetching)}
          onClick={() => failed.forEach(query => void query.refetch())}>{t("OwnershipSheet.retry")}</button>
      </> : t("OwnershipCostView.loadingServiceSchedule")}
    </p> : null;

  return (
    <div className="cost-screen tnum">
      <RealizedSurface
        realized={realized}
        monthly={monthly}
        onSetUpMarket={canSetUpMarket && watch === null ? () => setEditingMarket(true) : undefined}
        onIncludeMarketChange={onIncludeMarketChange}
      />
      {editingMarket && canSetUpMarket && <Suspense fallback={<p role="status">{t("MarketPrices.loadingPrices")}</p>}>
        <MarketEditor car={marketCar} watch={watch} onClose={() => setEditingMarket(false)} />
      </Suspense>}
      <CostChanges key={costAlertKey} today={today} readings={readings ?? []} preferenceKey={costAlertKey} />
      <ReserveSurface
        reserve={model.reserve}
        months={months}
        onMonthsChange={setMonths}
        today={today}
        items={items}
        onOpenMaintenanceItem={onOpenMaintenanceItem}
        status={reserveStatus}
      />
      {currentCurrency() === "RUB" && <TransportTaxCard
        carId={carId}
        carSpec={carSpec}
        engineSpec={engineSpec}
        cityCode={cityCode}
        onTaxChange={handleTaxChange}
      />}
      {rubLedger && <RepairVsSellCard
        cost={cost}
        watch={watch}
        isOffline={isOffline}
        onSetUpMarket={canSetUpMarket ? () => setEditingMarket(true) : undefined}
        onRetryMarket={onRetryMarket}
        upcomingReserveKopecks={twelveMonthReserve?.totalKopecks}
        reserveLoading={!twelveMonthReserve && loading}
        reserveFailed={!twelveMonthReserve && (paused || failed.length > 0)}
        forecastIncomplete={twelveMonthReserve?.incomplete ?? false}
        marketStale={Boolean(watch?.stale)}
        advisoryAvailable={advisoryEnabled && aiStatus.data?.ownerDraftsAvailable === true}
      />}
      <SimulatorDisclosure
        cost={cost}
        plannedServiceKopecks={plannedServiceCost(twelveMonthReserve, items)}
        fuelStats={fuelStats}
        annualTaxKopecks={tax?.annualTaxKopecks}
      />
    </div>
  );
}

export function OwnershipCostView(props: OwnershipCostViewProps) {
  const [includeMarket, setIncludeMarket] = useTabFilter("includeMarket", false);
  if (!props.cost) {
    return <p role="status" className="expenses-status">{t("OwnershipCostView.noDataToCalculateOwnershipCostsForThis")}</p>;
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

const TcoSimulator = lazy(() => import("./TcoSimulatorPanel.tsx").then(module => ({ default: module.TcoSimulatorPanel })));

function SimulatorDisclosure(props: TcoSimulatorPanelProps) {
  const headingId = useId();
  const [opened, setOpened] = useState(false);
  return (
    <section className="cost-surface cost-surface-simulator" aria-labelledby={headingId}>
      <details className="tco-simulator-details grid gap-0 min-w-0" onToggle={event => { if (event.currentTarget.open) setOpened(true); }}>
        <summary className="tco-simulator-summary flex items-center justify-between gap-3 min-w-0">
          <span className="tco-simulator-summary-text grid min-w-0">
            <span id={headingId} className="cost-surface-title">{t("TcoSimulatorPanel.ownershipCostSimulator")}</span>
            <span className="expenses-meta">
              {t("TcoSimulatorPanel.adjustMileageFuelPricesAndDurationWithoutChanging")}
            </span>
          </span>
          <Icon className="tco-simulator-chevron" name="next" size={15} />
        </summary>
        {opened && <Suspense fallback={<div aria-busy="true" className="min-h-tap" />}>
          <TcoSimulator {...props} />
        </Suspense>}
      </details>
    </section>
  );
}
