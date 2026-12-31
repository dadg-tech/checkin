import "../styles/records.css";
import "../styles/secondary.css";
import { Icon } from "../ui/Icon.tsx";
import { distanceFactor } from "../lib/regional.ts";
import { distanceLabel } from "../lib/money.ts";
import "./GaragePortfolioView.css";
import { useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import type {
  CarOption,
  GarageCohortMode,
  GarageRoleFilter,
  GarageSparklinePoint,
} from "@shared/types";
import { currentMonthIso, formatDateRu, formatMonthRu, shiftMonth } from "../lib/date.ts";
import { formatOdometerKm, formatWrappableKopecks } from "../lib/money.ts";
import { t } from "../lib/i18n.ts";
import { useGarageOverviewQuery } from "../lib/queries.ts";
import { getErrorMessage } from "../lib/api.ts";
import {
  calendarSourceLabel,
  cohortModeLabel,
  computeNominalSpan,
  computeSharedSparklineMax,
  computeSubsetRatioOfSums,
  incompleteKindLabel,
  sharedPortfolioCurrency,
  toggleComparisonCar,
} from "../lib/garage-overview.ts";

const NO_EXCLUSIONS: ReadonlySet<number> = new Set();

interface GaragePortfolioViewProps {
  userId: number;
  cars: CarOption[];
  onBack: () => void;
  onSelectCar: (carId: number) => void;
}

function currencyFormatter(currency: string) {
  return (value: number, options?: { alwaysShowKopecks?: boolean }) =>
    formatWrappableKopecks(value, { ...options, currency });
}

function PortfolioSparkline({
  points,
  sharedMax,
  label,
  currency,
  hoveredMonth,
  selectedMonth,
  onHoverMonth,
  onSelectMonth,
}: {
  points: GarageSparklinePoint[];
  sharedMax: number;
  label: string;
  currency: string;
  hoveredMonth: string | null;
  selectedMonth: string;
  onHoverMonth: (month: string | null) => void;
  onSelectMonth: (month: string) => void;
}) {
  const money = currencyFormatter(currency);
  const step = 24;
  const width = points.length * step;
  const height = 50;
  const padY = 3;
  const innerH = height - padY * 2;
  const hoveredPoint = hoveredMonth ? points.find((pt) => pt.month === hoveredMonth) : undefined;
  const readout = hoveredMonth ? (
    <>
      {formatMonthRu(hoveredMonth)}: {hoveredPoint ? money(hoveredPoint.cashKopecks) : "—"}
    </>
  ) : (
    <>&nbsp;</>
  );
  if (!points.length || sharedMax <= 0) {
    return (
      <div className="gp-spark flex flex-col gap-1">
        <div className="gp-spark-empty" aria-label={`${label}: ${t("GaragePortfolioView.noData")}`}>
          —
        </div>
        <div className="gp-spark-readout tnum">{readout}</div>
      </div>
    );
  }
  const barW = step - 8;

  return (
    <div className="gp-spark flex flex-col gap-1">
      <svg
        className="gp-spark-svg"
        preserveAspectRatio="none"
        style={{ width: `calc(var(--month-target) * ${points.length})` }}
        viewBox={`0 0 ${width} ${height}`}
        width={width}
        height={height}
        role="group"
        aria-label={`${label}, ${t("GaragePortfolioView.scaleUpTo")} ${money(sharedMax)}`}
      >
        <line x1={0} y1={height - 1} x2={width} y2={height - 1} className="gp-spark-axis" />
        {points.map((pt, idx) => {
          const val = Math.max(0, pt.cashKopecks);
          const h = val > 0 ? Math.max(2, Math.round((val / sharedMax) * innerH)) : 0;
          const x = idx * step;
          const y = height - padY - h;
          const monthLabel = `${formatMonthRu(pt.month)}: ${money(pt.cashKopecks)}`;
          return (
            <g
              key={pt.month}
              className="gp-spark-bar-group"
              role="button"
              tabIndex={0}
              aria-label={monthLabel}
              aria-pressed={pt.month === selectedMonth}
              onMouseEnter={() => onHoverMonth(pt.month)}
              onMouseLeave={() => onHoverMonth(null)}
              onFocus={() => onHoverMonth(pt.month)}
              onBlur={() => onHoverMonth(null)}
              onClick={() => onSelectMonth(pt.month)}
              onKeyDown={(event) => {
                if (event.key === "Enter" || event.key === " ") {
                  event.preventDefault();
                  onSelectMonth(pt.month);
                }
              }}
            >
              <rect
                x={x + (step - barW) / 2}
                y={y}
                width={barW}
                height={h}
                rx={1.5}
                className="gp-spark-bar"
                data-hovered={pt.month === hoveredMonth ? "" : undefined}
                data-selected={pt.month === selectedMonth ? "" : undefined}
              />
              <rect x={x} y={padY} width={step} height={innerH} rx={3} className="gp-spark-hit" fill="transparent" />
              <title>{monthLabel}</title>
            </g>
          );
        })}
      </svg>
      <div className="gp-spark-readout tnum" role="status" aria-live="off">{readout}</div>
    </div>
  );
}

export function GaragePortfolioView({ userId, cars, onBack, onSelectCar }: GaragePortfolioViewProps) {
  const heading = useRef<HTMLHeadingElement>(null);
  useLayoutEffect(() => { heading.current?.focus({ preventScroll: true }); }, []);
  const maxMonth = currentMonthIso();
  const [month, setMonth] = useState(maxMonth);
  const [hoveredMonth, setHoveredMonth] = useState<string | null>(null);
  const [roleFilter, setRoleFilter] = useState<GarageRoleFilter>("all");
  const [cohortMode, setCohortMode] = useState<GarageCohortMode>("all");
  const [basis, setBasis] = useState<"cash" | "accrual">("accrual");
  const [includeMarket, setIncludeMarket] = useState(true);
  const [calendarFilter, setCalendarFilter] = useState<"all" | "maintenance" | "tires" | "insurance">("all");
  const [excludedSelection, setExcludedSelection] = useState<{ key: string; ids: Set<number> }>(() => ({
    key: "",
    ids: new Set(),
  }));
  const comparisonHintId = useId();

  const query = useGarageOverviewQuery(userId, { month, role: roleFilter, cohort: cohortMode });
  const data = query.data;

  const comparisonKey = useMemo(
    () => data?.comparison.cars.map((car) => car.carId).join(",") ?? "",
    [data],
  );
  const excludedCarIds = excludedSelection.key === comparisonKey ? excludedSelection.ids : NO_EXCLUSIONS;

  const hasEditorCars = useMemo(() => cars.some((c) => c.accessRole === "editor"), [cars]);

  const comparedCars = useMemo(() => {
    if (!data) return [];
    return data.comparison.cars.filter((car) => !excludedCarIds.has(car.carId));
  }, [data, excludedCarIds]);

  const carCurrencies = useMemo(() => new Map(cars.map((car) => [car.id, car.currency ?? "RUB"])), [cars]);
  const currencyForCar = (carId: number) =>
    data?.currenciesByCarId?.[carId] ?? carCurrencies.get(carId) ?? "RUB";
  const portfolioCurrency = sharedPortfolioCurrency(data?.portfolio.cars ?? [], currencyForCar);
  const comparisonCurrency = sharedPortfolioCurrency(comparedCars, currencyForCar);
  const subsetTotals = comparisonCurrency === null ? null : computeSubsetRatioOfSums(comparedCars);
  const sharedSparkMax = comparisonCurrency === null ? null : computeSharedSparklineMax(comparedCars);
  const accrual = data?.portfolio.accrual;
  const sinkingFund = data?.portfolio.sinkingFund;
  const cashTotal = data?.portfolio.cashTotalKopecks;
  const portfolioMoney = currencyFormatter(portfolioCurrency ?? "RUB");
  const comparisonMoney = currencyFormatter(comparisonCurrency ?? "RUB");
  const perMonth = t("GaragePortfolioView.mo");
  const perKm = distanceLabel(t("GaragePortfolioView.km"));
  const nominalSpan = useMemo(() => computeNominalSpan(comparedCars), [comparedCars]);

  const filteredEvents = useMemo(() => {
    if (!data) return [];
    if (calendarFilter === "all") return data.calendar.events;
    return data.calendar.events.filter((ev) => {
      if (calendarFilter === "tires") return ev.source === "tire_season" || ev.source === "tire_wear";
      return ev.source === calendarFilter;
    });
  }, [data, calendarFilter]);

  function toggleCarInComparison(carId: number) {
    if (!data) return;
    const carIds = data.comparison.cars.map((car) => car.carId);
    setExcludedSelection((prev) => ({
      key: comparisonKey,
      ids: toggleComparisonCar(
        carIds,
        prev.key === comparisonKey ? prev.ids : NO_EXCLUSIONS,
        carId,
      ),
    }));
  }

  function handleStepMonth(delta: number) {
    const next = shiftMonth(month, delta);
    if (next <= maxMonth) setMonth(next);
  }

  return (
    <main className="gp-page" aria-label={t("GaragePortfolioView.entireGarage")}>
      <header className="gp-header flex flex-col gap-3">
        <div className="gp-header-top flex items-center justify-between gap-3 flex-wrap">
          <button type="button" className="gp-back-btn inline-flex items-center gap-1.5" onClick={onBack}>
            <Icon name="back" size={16} /> {t("GaragePortfolioView.backToCar")}
          </button>
          <div className="gp-month-nav inline-flex items-center gap-2" aria-label={t("GaragePortfolioView.selectMonth")}>
            <button
              type="button"
              className="gp-month-btn"
              onClick={() => handleStepMonth(-1)}
              aria-label={t("GaragePortfolioView.previousMonth")}
            >
              <Icon name="previous" size={18} />
            </button>
            <span className="gp-month-label">{formatMonthRu(month)}</span>
            <button
              type="button"
              className="gp-month-btn"
              onClick={() => handleStepMonth(1)}
              disabled={month >= maxMonth}
              aria-label={t("GaragePortfolioView.nextMonth")}
            >
              <Icon name="next" size={18} />
            </button>
          </div>
        </div>

        <div className="gp-title-row flex items-end justify-between gap-3 flex-wrap">
          <div>
            <h1 ref={heading} tabIndex={-1} className="gp-title">{t("GaragePortfolioView.entireGarage")}</h1>
            <p className="gp-subtitle">
              {t("GaragePortfolioView.portfolioSummaryMaintenanceCalendarAndOwnershipCostComparison")}
            </p>
          </div>

          <div className="mini-seg gp-role-seg" role="group" aria-label={t("GaragePortfolioView.filterCarsByAccess")}>
            {(
              [
                { id: "all", label: t("GaragePortfolioView.all") },
                { id: "owner", label: t("GaragePortfolioView.mine") },
                { id: "editor", label: t("GaragePortfolioView.familyCars") },
              ] as const
            ).map((opt) => (
              <button
                key={opt.id}
                type="button"
                aria-pressed={roleFilter === opt.id}
                disabled={opt.id === "editor" && !hasEditorCars}
                onClick={() => setRoleFilter(opt.id)}
              >
                {opt.label}
              </button>
            ))}
          </div>
        </div>
      </header>

      {query.isPaused && !data ? (
        <div className="gp-status-card" role="status">{t("GaragePortfolioView.offline")}</div>
      ) : query.isLoading ? (
        <div className="gp-status-card" role="status" aria-busy="true">
          {t("GaragePortfolioView.loadingTheGarageOverview")}
        </div>
      ) : query.isError ? (
        <div className="gp-status-card gp-error" role="alert">
          <p>{t("GaragePortfolioView.couldNotLoadTheGarageOverview")} {getErrorMessage(query.error)}</p>
          <button type="button" className="empty-cta" onClick={() => void query.refetch()}>
            {t("GaragePortfolioView.retry")}
          </button>
        </div>
      ) : data ? (
        <div className="gp-sections flex flex-col gap-4">
          {/* 1. Portfolio Roll-up */}
          <section className="gp-card" aria-labelledby="gp-portfolio-heading">
            <div className="gp-card-head flex items-start justify-between gap-3 flex-wrap">
              <div>
                <h2 id="gp-portfolio-heading" className="gp-card-title">
                  {t("GaragePortfolioView.monthlyPortfolioSummary")}
                </h2>
                <p className="gp-card-sub">{formatMonthRu(data.portfolio.month)} · {t("GaragePortfolioView.activeCarsOnly")}</p>
              </div>
              <div className="mini-seg" role="group" aria-label={t("GaragePortfolioView.accountingBasis")}>
                <button
                  type="button"
                  aria-pressed={basis === "cash"}
                  onClick={() => setBasis("cash")}
                >
                  {t("GaragePortfolioView.cashBasis")}
                </button>
                <button
                  type="button"
                  aria-pressed={basis === "accrual"}
                  onClick={() => setBasis("accrual")}
                >
                  {t("GaragePortfolioView.accrualBasis")}
                </button>
              </div>
            </div>

            {portfolioCurrency !== null && cashTotal != null && accrual && sinkingFund ? (
              <div className="gp-kpi-grid tnum">
                <div className="gp-kpi-box">
                  <div className="gp-kpi-label">
                    {basis === "cash" ? t("GaragePortfolioView.cashOutflowForTheMonth") : t("GaragePortfolioView.accruedOwnershipCost")}
                  </div>
                  <div className="gp-kpi-value">
                    {basis === "cash"
                      ? portfolioMoney(cashTotal)
                      : portfolioMoney(
                          includeMarket && accrual.marketKopecks !== null
                            ? accrual.totalWithMarketKopecks
                            : accrual.totalKopecks,
                        )}
                  </div>
                  {basis === "accrual" ? (
                    <div className="gp-kpi-breakdown flex flex-wrap">
                      <span>{t("GaragePortfolioView.fuelAndWashes")} {portfolioMoney(accrual.fuelWashKopecks)}</span>
                      <span>{t("GaragePortfolioView.service")} {portfolioMoney(accrual.serviceKopecks)}</span>
                      <span>{t("GaragePortfolioView.insurance")} {portfolioMoney(accrual.insuranceKopecks)}</span>
                      <span>{t("GaragePortfolioView.tires")} {portfolioMoney(accrual.tiresKopecks)}</span>
                      {accrual.otherKopecks !== 0 && (
                        <span>{t("GaragePortfolioView.other")} {portfolioMoney(accrual.otherKopecks)}</span>
                      )}
                      {accrual.marketKopecks !== null && (
                        <label className="gp-inline-check inline-flex items-center gap-1.5">
                          <input
                            type="checkbox"
                            checked={includeMarket}
                            onChange={(e) => setIncludeMarket(e.target.checked)}
                          />
                          <span>{t("GaragePortfolioView.depreciation")} {portfolioMoney(accrual.marketKopecks)}</span>
                        </label>
                      )}
                    </div>
                  ) : (
                    <div className="gp-kpi-breakdown flex flex-wrap">
                      <span>{t("GaragePortfolioView.paymentsAndRefundsFor")} {formatMonthRu(data.portfolio.month)}</span>
                    </div>
                  )}
                </div>

                <div className="gp-kpi-box gp-kpi-sinking">
                  <div className="gp-kpi-label">{t("GaragePortfolioView.threeMonthReserve")}</div>
                  <div className="gp-kpi-value">
                    {portfolioMoney(sinkingFund.monthlyReserveKopecks)}
                    <span className="gp-kpi-unit">{perMonth}</span>
                  </div>
                  <div className="gp-kpi-breakdown flex flex-wrap">
                    <span>{t("GaragePortfolioView.threeMonthTotal")} {portfolioMoney(sinkingFund.total3mKopecks)}</span>
                    <span>{t("GaragePortfolioView.service")} {portfolioMoney(sinkingFund.maintenance3mKopecks)}</span>
                    <span>{t("GaragePortfolioView.policies")} {portfolioMoney(sinkingFund.insurance3mKopecks)}</span>
                    {sinkingFund.unknownCount > 0 && (
                      <span className="gp-warn-text">
                        {t("GaragePortfolioView.amountUnknown")} {sinkingFund.unknownCount}
                      </span>
                    )}
                  </div>
                </div>
              </div>
            ) : (
              <p className="gp-empty-note">
                {t("GaragePortfolioView.amountsAreShownPerCarInItsLedger")}
              </p>
            )}

            <div className="gp-coverage flex flex-wrap items-center gap-2" aria-label={t("GaragePortfolioView.coverage")}>
              <span className="gp-coverage-title">{t("GaragePortfolioView.coverage2")}</span>
              <span className="gp-pill tnum">
                {t("GaragePortfolioView.activeCarsIncluded")} {data.portfolio.coverage.activeCars} {t("GaragePortfolioView.of")} {data.portfolio.coverage.totalAccessibleCars}
              </span>
              <span className="gp-pill tnum">
                {t("GaragePortfolioView.accrual")} {data.portfolio.coverage.accrualIncludedCars}/{data.portfolio.coverage.activeCars}
              </span>
              <span className="gp-pill tnum">
                {t("GaragePortfolioView.completeReserves")} {data.portfolio.coverage.sinkingFundCompleteCars}/{data.portfolio.coverage.sinkingFundIncludedCars}
              </span>
              {data.portfolio.coverage.marketIncludedCars > 0 && (
                <span className="gp-pill tnum">
                  {t("GaragePortfolioView.market")} {data.portfolio.coverage.marketIncludedCars}/{data.portfolio.coverage.activeCars}
                </span>
              )}
              {data.portfolio.coverage.excludedArchivedCars > 0 && (
                <span className="gp-pill gp-pill-muted tnum">
                  {t("GaragePortfolioView.archivedCarsExcluded")} {data.portfolio.coverage.excludedArchivedCars}
                </span>
              )}
              {data.portfolio.coverage.missingOdometerCars > 0 && (
                <span className="gp-pill gp-pill-warn tnum">
                  {t("GaragePortfolioView.outdatedOdometer")} {data.portfolio.coverage.missingOdometerCars}
                </span>
              )}
            </div>

            {data.portfolio.cars.length > 0 && (
              <ul className="gp-car-rollup-list tnum" aria-label={t("GaragePortfolioView.breakdownByActiveCar")}>
                {data.portfolio.cars.map((car) => {
                  const money = currencyFormatter(currencyForCar(car.carId));
                  return (
                    <li key={car.carId} className="gp-car-rollup-row flex items-center justify-between gap-3">
                      <button
                        type="button"
                        className="gp-car-link inline-flex items-center gap-1.5"
                        onClick={() => onSelectCar(car.carId)}
                      >
                        <strong>{car.carName}</strong>
                        {car.accessRole === "editor" && <span className="gp-role-tag">{t("GaragePortfolioView.familyCar")}</span>}
                      </button>
                      <div className="gp-car-rollup-nums flex flex-col items-end">
                        <span>
                          {basis === "cash"
                            ? money(car.cashKopecks)
                            : car.accrualKopecks !== null
                              ? money(
                                  includeMarket && car.marketKopecks !== null
                                    ? car.accrualKopecks + car.marketKopecks
                                    : car.accrualKopecks,
                                )
                              : "—"}
                        </span>
                        <span className="gp-muted">
                          {t("GaragePortfolioView.reserve")} {money(car.sinkingFundMonthlyKopecks)}{perMonth}
                        </span>
                      </div>
                    </li>
                  );
                })}
              </ul>
            )}
          </section>

          {/* 2. Unified Dual-Trigger Calendar */}
          <section className="gp-card" aria-labelledby="gp-calendar-heading">
            <div className="gp-card-head flex items-start justify-between gap-3 flex-wrap">
              <div>
                <h2 id="gp-calendar-heading" className="gp-card-title">
                  {t("GaragePortfolioView.maintenanceCalendar")}
                </h2>
                <p className="gp-card-sub">
                  {t("GaragePortfolioView.from")} {formatDateRu(data.calendar.asOf, 0)} — {formatDateRu(data.calendar.until, 0)} · {t("GaragePortfolioView.serviceTiresAndPoliciesForActiveCars")}
                </p>
              </div>
              <div className="mini-seg" role="group" aria-label={t("GaragePortfolioView.filterCalendarEvents")}>
                {(
                  [
                    { id: "all", label: t("GaragePortfolioView.all") },
                    { id: "maintenance", label: t("GaragePortfolioView.service2") },
                    { id: "tires", label: t("GaragePortfolioView.tires2") },
                    { id: "insurance", label: t("GaragePortfolioView.policies2") },
                  ] as const
                ).map((opt) => (
                  <button
                    key={opt.id}
                    type="button"
                    aria-pressed={calendarFilter === opt.id}
                    onClick={() => setCalendarFilter(opt.id)}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>
            </div>

            {filteredEvents.length === 0 ? (
              <p className="gp-empty-note" role="status">
                {calendarFilter === "all" || !data.calendar.events.length
                  ? t("GaragePortfolioView.noEventsScheduledForTheNextThreeMonths")
                  : t("R5Service.emptyCategory", { category: calendarFilter === "maintenance" ? t("GaragePortfolioView.service2")
                    : calendarFilter === "tires" ? t("GaragePortfolioView.tires2") : t("GaragePortfolioView.policies2") })}
              </p>
            ) : (
              <ul className="gp-calendar-list tnum">
                {filteredEvents.map((ev) => (
                  <li key={ev.id} className="gp-cal-row flex items-start justify-between gap-3" data-trigger={ev.trigger}>
                    <div className="gp-cal-main flex flex-col gap-1 min-w-0">
                      <div className="gp-cal-badges">
                        <button
                          type="button"
                          className="gp-cal-car"
                          onClick={() => onSelectCar(ev.carId)}
                        >
                          {ev.carName}
                        </button>
                        <span className="gp-badge" data-source={ev.source}>
                          {calendarSourceLabel(ev.source)}
                        </span>
                        <span className="gp-badge" data-trigger={ev.trigger}>
                          {ev.trigger === "overdue"
                            ? t("GaragePortfolioView.overdue")
                            : ev.trigger === "mileage"
                              ? t("GaragePortfolioView.byMileage")
                              : t("GaragePortfolioView.byDate")}
                        </span>
                      </div>
                      <div className="gp-cal-title">{ev.title}</div>
                      {ev.detail && <div className="gp-cal-detail">{ev.detail}</div>}
                    </div>
                    <div className="gp-cal-side flex flex-col items-end shrink-0">
                      <div className="gp-cal-date">{formatDateRu(ev.date, 0)}</div>
                      {ev.amountKopecks !== null ? (
                        <div className="gp-cal-amount">{currencyFormatter(currencyForCar(ev.carId))(ev.amountKopecks)}</div>
                      ) : (
                        <div className="gp-cal-amount gp-muted">—</div>
                      )}
                    </div>
                  </li>
                ))}
              </ul>
            )}

            {data.calendar.incomplete.length > 0 && (
              <div className="gp-incomplete-box" aria-label={t("GaragePortfolioView.itemsWithIncompleteData")}>
                <h3 className="gp-incomplete-title">
                  {t("GaragePortfolioView.incompleteDataAndOutdatedOdometers")} ({data.calendar.incomplete.length})
                </h3>
                <ul className="gp-incomplete-list">
                  {data.calendar.incomplete.map((item, idx) => (
                    <li key={`${item.carId}-${item.kind}-${idx}`} className="gp-incomplete-row flex flex-col">
                      <div className="gp-cal-badges">
                        <button
                          type="button"
                          className="gp-cal-car"
                          onClick={() => onSelectCar(item.carId)}
                        >
                          {item.carName}
                        </button>
                        <span className="gp-badge gp-badge-warn">
                          {incompleteKindLabel(item.kind)}
                        </span>
                      </div>
                      <div className="gp-incomplete-item-title">{item.title}</div>
                      <div className="gp-cal-detail">{item.detail}</div>
                    </li>
                  ))}
                </ul>
              </div>
            )}
          </section>

          {/* 3. Lifecycle TCO Benchmarking */}
          <section className="gp-card" aria-labelledby="gp-tco-heading">
            <div className="gp-card-head flex items-start justify-between gap-3 flex-wrap">
              <div>
                <h2 id="gp-tco-heading" className="gp-card-title">
                  {t("GaragePortfolioView.carComparisonLifecycleTCO")}
                </h2>
                <p className="gp-card-sub">
                  {distanceLabel(t("GaragePortfolioView.fixedCostsPerMonthAndVariableCostsPer"))}
                  {cohortMode === "equal_days" && data.comparison.cohortTargetDays
                    ? ` · ${t("GaragePortfolioView.first")} ${data.comparison.cohortTargetDays} ${t("GaragePortfolioView.days")}`
                    : cohortMode === "equal_km" && data.comparison.cohortTargetKm
                      ? ` · ${t("GaragePortfolioView.first")} ${formatOdometerKm(data.comparison.cohortTargetKm)}`
                      : ""}
                </p>
              </div>
              <div className="mini-seg" role="group" aria-label={t("GaragePortfolioView.cohortAlignment")}>
                {(["all", "equal_days", "equal_km", "month"] as const).map((mode) => (
                  <button
                    key={mode}
                    type="button"
                    aria-pressed={cohortMode === mode}
                    onClick={() => setCohortMode(mode)}
                  >
                    {cohortModeLabel(mode)}
                  </button>
                ))}
              </div>
            </div>

            <div className="gp-tco-controls flex items-center justify-between gap-3 flex-wrap">
              <div className="gp-car-chips flex flex-wrap gap-2" role="group" aria-label={t("GaragePortfolioView.carsInComparison")}>
                {data.comparison.cars.map((car) => {
                  const selected = !excludedCarIds.has(car.carId);
                  const lockedSelected = selected && comparedCars.length <= 1 && data.comparison.cars.length > 0;
                  return (
                    <button
                      key={car.carId}
                      type="button"
                      className="gp-car-chip inline-flex items-center gap-1.5"
                      aria-pressed={selected}
                      aria-describedby={lockedSelected ? comparisonHintId : undefined}
                      title={lockedSelected ? t("GaragePortfolioView.atLeastOneCarStaysInComparison") : undefined}
                      disabled={lockedSelected}
                      onClick={() => toggleCarInComparison(car.carId)}
                    >
                      <span>{car.carName}</span>
                      {car.archivedAt && <span className="gp-chip-tag">{t("GaragePortfolioView.archived")}</span>}
                    </button>
                  );
                })}
              </div>
              {data.comparison.cars.length > 0 && comparedCars.length <= 1 && (
                <span id={comparisonHintId} className="gp-muted">
                  {t("GaragePortfolioView.atLeastOneCarStaysInComparison")}
                </span>
              )}

              <label className="gp-inline-check inline-flex items-center gap-1.5">
                <input
                  type="checkbox"
                  checked={includeMarket}
                  onChange={(e) => setIncludeMarket(e.target.checked)}
                />
                <span>{t("GaragePortfolioView.includeDepreciationInFixedCosts")}</span>
              </label>
            </div>

            {nominalSpan.nominalWarning && nominalSpan.minYear && nominalSpan.maxYear && (
              <div className="gp-nominal-banner" role="note">
                <strong>{t("GaragePortfolioView.nominalPrices")} ({nominalSpan.minYear}–{nominalSpan.maxYear})</strong>
                {" "}{t("GaragePortfolioView.amountsAreShownWithoutAnInflationAdjustment")}
              </div>
            )}

            {comparisonCurrency === null && (
              <p className="gp-empty-note">
                {t("GaragePortfolioView.selectCarsWithTheSameCurrencyToSee")}
              </p>
            )}

            <div className="gp-table-wrap">
              <table className="gp-tco-table tnum">
                <thead>
                  <tr>
                    <th>{t("GaragePortfolioView.car")}</th>
                    <th>{t("GaragePortfolioView.fixedMo")}</th>
                    <th>{distanceLabel(t("GaragePortfolioView.variableKm"))}</th>
                    <th>{t("GaragePortfolioView.totalTCO")}</th>
                    <th>
                      {t("GaragePortfolioView.spendingTrend")}
                      <span className="gp-th-sub">
                        {sharedSparkMax === null
                          ? t("GaragePortfolioView.scalePerCar")
                          : `${t("GaragePortfolioView.sharedScaleUpTo")} ${sharedSparkMax > 0 ? comparisonMoney(sharedSparkMax) : "—"}`}
                      </span>
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {comparedCars.map((car) => {
                    const currency = currencyForCar(car.carId);
                    const money = currencyFormatter(currency);
                    const fixedMo = includeMarket
                      ? car.fixedPerMonthWithMarketKopecks
                      : car.fixedPerMonthKopecks;
                    const totalMo = includeMarket
                      ? car.totalPerMonthWithMarketKopecks
                      : car.totalPerMonthKopecks;
                    const totalKm = includeMarket
                      ? car.totalPerKmWithMarketKopecks
                      : car.totalPerKmKopecks;
                    return (
                      <tr key={car.carId}>
                        <td>
                          <div className="gp-tco-car-cell flex flex-col gap-1">
                            <button
                              type="button"
                              className="gp-car-link inline-flex items-center gap-1.5"
                              onClick={() => onSelectCar(car.carId)}
                            >
                              <strong>{car.carName}</strong>
                            </button>
                            <div className="gp-tco-badges">
                              {car.rightCensored ? (
                                <span
                                  className="gp-badge gp-badge-censored"
                                  title={t("GaragePortfolioView.ownershipIsOngoingFutureMajorRepairsAndResale")}
                                >
                                  {t("GaragePortfolioView.activeOwnershipOngoing")}
                                </span>
                              ) : (
                                <span className="gp-badge gp-badge-archived">{t("GaragePortfolioView.archivedOwnershipEnded")}</span>
                              )}
                              <span className="gp-badge gp-badge-nominal">
                                {car.yearSpanLabel} · {t("GaragePortfolioView.nominal")} {currency}
                              </span>
                              {car.cohortIncomplete && (
                                <span className="gp-badge gp-badge-warn">{t("GaragePortfolioView.incompleteCohort")}</span>
                              )}
                            </div>
                            <div className="gp-tco-meta">
                              {car.days > 0 ? `${car.days} ${t("GaragePortfolioView.days")}` : t("GaragePortfolioView.noData2")}
                              {car.distanceKm != null && ` · ${formatOdometerKm(car.distanceKm)}`}
                            </div>
                          </div>
                        </td>
                        <td>
                          <div className="gp-cell-primary">
                            {fixedMo != null ? `${money(fixedMo)}${perMonth}` : "—"}
                          </div>
                          <div className="gp-cell-sub">
                            {t("GaragePortfolioView.insurance2")} {money(car.fixedInsuranceKopecks)}
                            {car.marketAvailable && car.fixedMarketKopecks != null
                              ? ` · ${t("GaragePortfolioView.market2")}: ${money(car.fixedMarketKopecks)}`
                              : ""}
                          </div>
                        </td>
                        <td>
                          <div className="gp-cell-primary">
                            {car.variablePerKmKopecks != null
                              ? `${money(Math.round(car.variablePerKmKopecks * distanceFactor), { alwaysShowKopecks: true })}${perKm}`
                              : "—"}
                          </div>
                          <div className="gp-cell-sub">
                            {t("GaragePortfolioView.total")} {money(car.variableTotalKopecks)}
                          </div>
                        </td>
                        <td>
                          <div className="gp-cell-primary">
                            {totalMo != null ? `${money(totalMo)}${perMonth}` : "—"}
                          </div>
                          <div className="gp-cell-sub">
                            {totalKm != null
                              ? `${money(Math.round(totalKm * distanceFactor), { alwaysShowKopecks: true })}${perKm}`
                              : t("GaragePortfolioView.noMileage")}
                          </div>
                        </td>
                        <td>
                          <PortfolioSparkline
                            points={car.sparkline}
                            sharedMax={sharedSparkMax ?? computeSharedSparklineMax([car])}
                            currency={currency}
                            label={car.carName}
                            hoveredMonth={hoveredMonth}
                            selectedMonth={month}
                            onHoverMonth={setHoveredMonth}
                            onSelectMonth={setMonth}
                          />
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
                {subsetTotals && (
                  <tfoot>
                    <tr className="gp-tco-total-row">
                      <td>
                        <strong>{t("GaragePortfolioView.portfolioTotal")}</strong>
                        <div className="gp-tco-meta">
                          {t("GaragePortfolioView.ratioOfSums")} ({subsetTotals.includedCars} {t("GaragePortfolioView.cars")} · {subsetTotals.totalDays} {t("GaragePortfolioView.days")}
                          {subsetTotals.totalDistanceKm > 0
                            ? ` · ${formatOdometerKm(subsetTotals.totalDistanceKm)}`
                            : ""}
                          )
                        </div>
                      </td>
                      <td>
                        <div className="gp-cell-primary">
                          {(includeMarket
                            ? subsetTotals.fixedPerMonthWithMarketKopecks
                            : subsetTotals.fixedPerMonthKopecks) != null
                            ? `${comparisonMoney(
                                (includeMarket
                                  ? subsetTotals.fixedPerMonthWithMarketKopecks
                                  : subsetTotals.fixedPerMonthKopecks)!,
                              )}${perMonth}`
                            : "—"}
                        </div>
                        <div className="gp-cell-sub">{t("GaragePortfolioView.fixedCostsDays")}</div>
                      </td>
                      <td>
                        <div className="gp-cell-primary">
                          {subsetTotals.variablePerKmKopecks != null
                            ? `${comparisonMoney(Math.round(subsetTotals.variablePerKmKopecks * distanceFactor), { alwaysShowKopecks: true })}${perKm}`
                            : "—"}
                        </div>
                        <div className="gp-cell-sub">
                          {distanceLabel(t("GaragePortfolioView.variableCostsKm"))} ({subsetTotals.carsWithDistance} {t("GaragePortfolioView.cars")})
                        </div>
                      </td>
                      <td>
                        <div className="gp-cell-primary">
                          {(includeMarket
                            ? subsetTotals.totalPerMonthWithMarketKopecks
                            : subsetTotals.totalPerMonthKopecks) != null
                            ? `${comparisonMoney(
                                (includeMarket
                                  ? subsetTotals.totalPerMonthWithMarketKopecks
                                  : subsetTotals.totalPerMonthKopecks)!,
                              )}${perMonth}`
                            : "—"}
                        </div>
                        <div className="gp-cell-sub">
                          {(includeMarket
                            ? subsetTotals.totalPerKmWithMarketKopecks
                            : subsetTotals.totalPerKmKopecks) != null
                            ? `${comparisonMoney(
                                Math.round((includeMarket
                                  ? subsetTotals.totalPerKmWithMarketKopecks
                                  : subsetTotals.totalPerKmKopecks)! * distanceFactor),
                                { alwaysShowKopecks: true },
                              )}${perKm}`
                            : "—"}
                        </div>
                      </td>
                      <td>
                        <span className="gp-cell-sub">{t("GaragePortfolioView.ratioOfSums2")}</span>
                      </td>
                    </tr>
                  </tfoot>
                )}
              </table>
            </div>
          </section>
        </div>
      ) : null}
    </main>
  );
}
