import "./GaragePortfolioView.css";
import { useMemo, useState } from "react";
import type {
  CarOption,
  GarageCalendarSource,
  GarageCohortMode,
  GarageRoleFilter,
  GarageSparklinePoint,
} from "@shared/types";
import { currentMonthIso, formatDateRu, formatMonthRu, shiftMonth } from "../lib/date.ts";
import { formatOdometerKm, formatWrappableKopecks as money } from "../lib/money.ts";
import { useGarageOverviewQuery } from "../lib/queries.ts";
import { getErrorMessage } from "../lib/api.ts";
import {
  calendarSourceLabel,
  cohortModeLabel,
  computeNominalSpan,
  computeSharedSparklineMax,
  computeSubsetRatioOfSums,
  incompleteKindLabel,
} from "../lib/garage-overview.ts";

interface GaragePortfolioViewProps {
  userId: number;
  cars: CarOption[];
  onBack: () => void;
  onSelectCar: (carId: number) => void;
}

function SharedScaleSparkline({
  points,
  sharedMax,
  label,
}: {
  points: GarageSparklinePoint[];
  sharedMax: number;
  label: string;
}) {
  const width = 128;
  const height = 34;
  const padY = 3;
  const innerH = height - padY * 2;
  if (!points.length || sharedMax <= 0) {
    return (
      <div className="gp-spark-empty" aria-label={`${label}: нет данных`}>
        —
      </div>
    );
  }
  const barW = Math.max(4, Math.floor((width - (points.length - 1) * 2) / points.length));
  const step = points.length > 1 ? (width - barW) / (points.length - 1) : 0;

  return (
    <svg
      className="gp-spark-svg"
      viewBox={`0 0 ${width} ${height}`}
      width={width}
      height={height}
      role="img"
      aria-label={`${label}, шкала до ${money(sharedMax)}`}
    >
      <line x1={0} y1={height - 1} x2={width} y2={height - 1} className="gp-spark-axis" />
      {points.map((pt, idx) => {
        const val = Math.max(0, pt.cashKopecks);
        const h = val > 0 ? Math.max(2, Math.round((val / sharedMax) * innerH)) : 0;
        const x = Math.round(idx * step);
        const y = height - padY - h;
        return (
          <rect
            key={pt.month}
            x={x}
            y={y}
            width={barW}
            height={h}
            rx={1.5}
            className="gp-spark-bar"
          >
            <title>
              {formatMonthRu(pt.month)}: {money(pt.cashKopecks)}
            </title>
          </rect>
        );
      })}
    </svg>
  );
}

export function GaragePortfolioView({ userId, cars, onBack, onSelectCar }: GaragePortfolioViewProps) {
  const maxMonth = currentMonthIso();
  const [month, setMonth] = useState(maxMonth);
  const [roleFilter, setRoleFilter] = useState<GarageRoleFilter>("all");
  const [cohortMode, setCohortMode] = useState<GarageCohortMode>("all");
  const [basis, setBasis] = useState<"cash" | "accrual">("accrual");
  const [includeMarket, setIncludeMarket] = useState(true);
  const [calendarFilter, setCalendarFilter] = useState<"all" | "maintenance" | "tires" | "insurance">("all");
  const [excludedCarIds, setExcludedCarIds] = useState<Set<number>>(() => new Set());

  const query = useGarageOverviewQuery(userId, { month, role: roleFilter, cohort: cohortMode });
  const data = query.data;

  const hasEditorCars = useMemo(() => cars.some((c) => c.accessRole === "editor"), [cars]);

  const comparedCars = useMemo(() => {
    if (!data) return [];
    return data.comparison.cars.filter((car) => !excludedCarIds.has(car.carId));
  }, [data, excludedCarIds]);

  const subsetTotals = useMemo(() => computeSubsetRatioOfSums(comparedCars), [comparedCars]);
  const sharedSparkMax = useMemo(() => computeSharedSparklineMax(comparedCars), [comparedCars]);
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
    setExcludedCarIds((prev) => {
      const next = new Set(prev);
      if (next.has(carId)) {
        next.delete(carId);
      } else {
        // Keep at least one car selected.
        if (data && data.comparison.cars.length - next.size <= 1) return prev;
        next.add(carId);
      }
      return next;
    });
  }

  function handleStepMonth(delta: number) {
    const next = shiftMonth(month, delta);
    if (next <= maxMonth) setMonth(next);
  }

  return (
    <main className="gp-page" aria-label="Весь гараж">
      <header className="gp-header">
        <div className="gp-header-top">
          <button type="button" className="gp-back-btn" onClick={onBack}>
            ← К машине
          </button>
          <div className="gp-month-nav" aria-label="Выбор месяца">
            <button
              type="button"
              className="gp-month-btn"
              onClick={() => handleStepMonth(-1)}
              aria-label="Предыдущий месяц"
            >
              ‹
            </button>
            <span className="gp-month-label">{formatMonthRu(month)}</span>
            <button
              type="button"
              className="gp-month-btn"
              onClick={() => handleStepMonth(1)}
              disabled={month >= maxMonth}
              aria-label="Следующий месяц"
            >
              ›
            </button>
          </div>
        </div>

        <div className="gp-title-row">
          <div>
            <h1 className="gp-title">Весь гараж</h1>
            <p className="gp-subtitle">
              Портфельный свод, единый календарь обслуживания и TCO-бенчмаркинг
            </p>
          </div>

          <div className="mini-seg gp-role-seg" role="group" aria-label="Фильтр доступа машин">
            {(
              [
                { id: "all", label: "Все" },
                { id: "owner", label: "Мои" },
                { id: "editor", label: "Семейные" },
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

      {query.isLoading ? (
        <div className="gp-status-card" role="status" aria-busy="true">
          Собираем портфельный свод по всем машинам…
        </div>
      ) : query.isError ? (
        <div className="gp-status-card gp-error" role="alert">
          <p>Не удалось загрузить свод гаража: {getErrorMessage(query.error)}</p>
          <button type="button" className="empty-cta" onClick={() => void query.refetch()}>
            Повторить
          </button>
        </div>
      ) : data ? (
        <div className="gp-sections">
          {/* 1. Portfolio Roll-up */}
          <section className="gp-card" aria-labelledby="gp-portfolio-heading">
            <div className="gp-card-head">
              <div>
                <h2 id="gp-portfolio-heading" className="gp-card-title">
                  Портфельный свод месяца
                </h2>
                <p className="gp-card-sub">{formatMonthRu(data.portfolio.month)} · только активные авто</p>
              </div>
              <div className="mini-seg" role="group" aria-label="Метод учёта">
                <button
                  type="button"
                  aria-pressed={basis === "cash"}
                  onClick={() => setBasis("cash")}
                >
                  Cash Basis
                </button>
                <button
                  type="button"
                  aria-pressed={basis === "accrual"}
                  onClick={() => setBasis("accrual")}
                >
                  Accrual Basis
                </button>
              </div>
            </div>

            <div className="gp-kpi-grid tnum">
              <div className="gp-kpi-box">
                <div className="gp-kpi-label">
                  {basis === "cash" ? "Фактический отток за месяц" : "Начисленный run-rate (OwnershipCost)"}
                </div>
                <div className="gp-kpi-value">
                  {basis === "cash"
                    ? money(data.portfolio.cashTotalKopecks)
                    : money(
                        includeMarket && data.portfolio.accrual.marketKopecks !== null
                          ? data.portfolio.accrual.totalWithMarketKopecks
                          : data.portfolio.accrual.totalKopecks,
                      )}
                </div>
                {basis === "accrual" ? (
                  <div className="gp-kpi-breakdown">
                    <span>Топливо/мойки: {money(data.portfolio.accrual.fuelWashKopecks)}</span>
                    <span>ТО: {money(data.portfolio.accrual.serviceKopecks)}</span>
                    <span>Страховка: {money(data.portfolio.accrual.insuranceKopecks)}</span>
                    <span>Шины: {money(data.portfolio.accrual.tiresKopecks)}</span>
                    {data.portfolio.accrual.otherKopecks !== 0 && (
                      <span>Прочее: {money(data.portfolio.accrual.otherKopecks)}</span>
                    )}
                    {data.portfolio.accrual.marketKopecks !== null && (
                      <label className="gp-inline-check">
                        <input
                          type="checkbox"
                          checked={includeMarket}
                          onChange={(e) => setIncludeMarket(e.target.checked)}
                        />
                        <span>Амортизация: {money(data.portfolio.accrual.marketKopecks)}</span>
                      </label>
                    )}
                  </div>
                ) : (
                  <div className="gp-kpi-breakdown">
                    <span>Кассовые платежи и возвраты за {formatMonthRu(data.portfolio.month).toLowerCase()}</span>
                  </div>
                )}
              </div>

              <div className="gp-kpi-box gp-kpi-sinking">
                <div className="gp-kpi-label">Sinking Fund · резерв на 3 месяца</div>
                <div className="gp-kpi-value">
                  {money(data.portfolio.sinkingFund.monthlyReserveKopecks)}
                  <span className="gp-kpi-unit">/мес</span>
                </div>
                <div className="gp-kpi-breakdown">
                  <span>Всего за 3 мес.: {money(data.portfolio.sinkingFund.total3mKopecks)}</span>
                  <span>ТО: {money(data.portfolio.sinkingFund.maintenance3mKopecks)}</span>
                  <span>Полисы: {money(data.portfolio.sinkingFund.insurance3mKopecks)}</span>
                  {data.portfolio.sinkingFund.unknownCount > 0 && (
                    <span className="gp-warn-text">
                      Без оценки суммы: {data.portfolio.sinkingFund.unknownCount} поз.
                    </span>
                  )}
                </div>
              </div>
            </div>

            {/* Coverage Envelope */}
            <div className="gp-coverage" aria-label="Coverage Envelope">
              <span className="gp-coverage-title">Coverage Envelope:</span>
              <span className="gp-pill tnum">
                Активных в своде: {data.portfolio.coverage.activeCars} из {data.portfolio.coverage.totalAccessibleCars}
              </span>
              <span className="gp-pill tnum">
                Accrual: {data.portfolio.coverage.accrualIncludedCars}/{data.portfolio.coverage.activeCars}
              </span>
              <span className="gp-pill tnum">
                Полный резерв: {data.portfolio.coverage.sinkingFundCompleteCars}/{data.portfolio.coverage.sinkingFundIncludedCars}
              </span>
              {data.portfolio.coverage.marketIncludedCars > 0 && (
                <span className="gp-pill tnum">
                  Рынок: {data.portfolio.coverage.marketIncludedCars}/{data.portfolio.coverage.activeCars}
                </span>
              )}
              {data.portfolio.coverage.excludedArchivedCars > 0 && (
                <span className="gp-pill gp-pill-muted tnum">
                  Архивных исключено: {data.portfolio.coverage.excludedArchivedCars}
                </span>
              )}
              {data.portfolio.coverage.missingOdometerCars > 0 && (
                <span className="gp-pill gp-pill-warn tnum">
                  Устаревший одометр: {data.portfolio.coverage.missingOdometerCars}
                </span>
              )}
            </div>

            {data.portfolio.cars.length > 0 && (
              <ul className="gp-car-rollup-list tnum" aria-label="Разбивка по активным машинам">
                {data.portfolio.cars.map((car) => (
                  <li key={car.carId} className="gp-car-rollup-row">
                    <button
                      type="button"
                      className="gp-car-link"
                      onClick={() => onSelectCar(car.carId)}
                    >
                      <strong>{car.carName}</strong>
                      {car.accessRole === "editor" && <span className="gp-role-tag">Семейная</span>}
                    </button>
                    <div className="gp-car-rollup-nums">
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
                        Резерв: {money(car.sinkingFundMonthlyKopecks)}/мес
                      </span>
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </section>

          {/* 2. Unified Dual-Trigger Calendar */}
          <section className="gp-card" aria-labelledby="gp-calendar-heading">
            <div className="gp-card-head">
              <div>
                <h2 id="gp-calendar-heading" className="gp-card-title">
                  Единый календарь обслуживания
                </h2>
                <p className="gp-card-sub">
                  Горизонт {formatDateRu(data.calendar.asOf, 0)} — {formatDateRu(data.calendar.until, 0)} · ТО, шины и полисы активных авто
                </p>
              </div>
              <div className="mini-seg" role="group" aria-label="Фильтр событий календаря">
                {(
                  [
                    { id: "all", label: "Все" },
                    { id: "maintenance", label: "ТО" },
                    { id: "tires", label: "Шины" },
                    { id: "insurance", label: "Полисы" },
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
              <p className="gp-empty-note">В ближайшие 3 месяца запланированных событий нет.</p>
            ) : (
              <ul className="gp-calendar-list tnum">
                {filteredEvents.map((ev) => (
                  <li key={ev.id} className="gp-cal-row" data-trigger={ev.trigger}>
                    <div className="gp-cal-main">
                      <div className="gp-cal-badges">
                        <button
                          type="button"
                          className="gp-cal-car"
                          onClick={() => onSelectCar(ev.carId)}
                        >
                          {ev.carName}
                        </button>
                        <span className="gp-badge" data-source={ev.source}>
                          {calendarSourceLabel(ev.source as GarageCalendarSource)}
                        </span>
                        <span className="gp-badge" data-trigger={ev.trigger}>
                          {ev.trigger === "overdue"
                            ? "Просрочено"
                            : ev.trigger === "mileage"
                              ? "По пробегу"
                              : "По дате"}
                        </span>
                      </div>
                      <div className="gp-cal-title">{ev.title}</div>
                      {ev.detail && <div className="gp-cal-detail">{ev.detail}</div>}
                    </div>
                    <div className="gp-cal-side">
                      <div className="gp-cal-date">{formatDateRu(ev.date, 0)}</div>
                      {ev.amountKopecks !== null ? (
                        <div className="gp-cal-amount">{money(ev.amountKopecks)}</div>
                      ) : (
                        <div className="gp-cal-amount gp-muted">—</div>
                      )}
                    </div>
                  </li>
                ))}
              </ul>
            )}

            {data.calendar.incomplete.length > 0 && (
              <div className="gp-incomplete-box" aria-label="Позиции с неполными данными">
                <h3 className="gp-incomplete-title">
                  Неполные данные и устаревший одометр ({data.calendar.incomplete.length})
                </h3>
                <ul className="gp-incomplete-list">
                  {data.calendar.incomplete.map((item, idx) => (
                    <li key={`${item.carId}-${item.kind}-${idx}`} className="gp-incomplete-row">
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
            <div className="gp-card-head">
              <div>
                <h2 id="gp-tco-heading" className="gp-card-title">
                  Сравнение машин · Lifecycle TCO
                </h2>
                <p className="gp-card-sub">
                  Fixed (₽/мес) + Variable (₽/км), активные и архивные авто
                  {cohortMode === "equal_days" && data.comparison.cohortTargetDays
                    ? ` · выровнено по первым ${data.comparison.cohortTargetDays} дн.`
                    : cohortMode === "equal_km" && data.comparison.cohortTargetKm
                      ? ` · выровнено по первым ${formatOdometerKm(data.comparison.cohortTargetKm)}`
                      : ""}
                </p>
              </div>
              <div className="mini-seg" role="group" aria-label="Выравнивание когорт">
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

            <div className="gp-tco-controls">
              <div className="gp-car-chips" role="group" aria-label="Машины в сравнении">
                {data.comparison.cars.map((car) => {
                  const selected = !excludedCarIds.has(car.carId);
                  return (
                    <button
                      key={car.carId}
                      type="button"
                      className="gp-car-chip"
                      aria-pressed={selected}
                      onClick={() => toggleCarInComparison(car.carId)}
                    >
                      <span>{car.carName}</span>
                      {car.archivedAt && <span className="gp-chip-tag">Архив</span>}
                    </button>
                  );
                })}
              </div>

              <label className="gp-inline-check">
                <input
                  type="checkbox"
                  checked={includeMarket}
                  onChange={(e) => setIncludeMarket(e.target.checked)}
                />
                <span>Включать амортизацию (marketCost) в Fixed</span>
              </label>
            </div>

            {nominalSpan.nominalWarning && nominalSpan.minYear && nominalSpan.maxYear && (
              <div className="gp-nominal-banner" role="note">
                <strong>Nominal vs. Real ({nominalSpan.minYear}–{nominalSpan.maxYear}):</strong> суммы показаны в
                номинальных рублях лет владения без поправки на инфляцию. Для честного сопоставления разных поколений
                учитывайте изменение уровня цен.
              </div>
            )}

            <div className="gp-table-wrap">
              <table className="gp-tco-table tnum">
                <thead>
                  <tr>
                    <th>Автомобиль</th>
                    <th>Fixed (₽/мес)</th>
                    <th>Variable (₽/км)</th>
                    <th>Итого TCO</th>
                    <th>
                      Динамика
                      <span className="gp-th-sub">
                        единая шкала до {sharedSparkMax > 0 ? money(sharedSparkMax) : "—"}
                      </span>
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {comparedCars.map((car) => {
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
                          <div className="gp-tco-car-cell">
                            <button
                              type="button"
                              className="gp-car-link"
                              onClick={() => onSelectCar(car.carId)}
                            >
                              <strong>{car.carName}</strong>
                            </button>
                            <div className="gp-tco-badges">
                              {car.rightCensored ? (
                                <span
                                  className="gp-badge gp-badge-censored"
                                  title="Владение продолжается: будущие крупные ремонты и цена продажи ещё не реализованы (Right-Censoring)"
                                >
                                  Активна · неполный цикл
                                </span>
                              ) : (
                                <span className="gp-badge gp-badge-archived">Архив · завершён</span>
                              )}
                              <span className="gp-badge gp-badge-nominal">
                                {car.yearSpanLabel} · Ном. ₽
                              </span>
                              {car.cohortIncomplete && (
                                <span className="gp-badge gp-badge-warn">Когорта неполная</span>
                              )}
                            </div>
                            <div className="gp-tco-meta">
                              {car.days > 0 ? `${car.days} дн.` : "Нет данных"}
                              {car.distanceKm != null && ` · ${formatOdometerKm(car.distanceKm)}`}
                            </div>
                          </div>
                        </td>
                        <td>
                          <div className="gp-cell-primary">
                            {fixedMo != null ? `${money(fixedMo)}/мес` : "—"}
                          </div>
                          <div className="gp-cell-sub">
                            Страх.: {money(car.fixedInsuranceKopecks)}
                            {car.marketAvailable && car.fixedMarketKopecks != null
                              ? ` · Рынок: ${money(car.fixedMarketKopecks)}`
                              : ""}
                          </div>
                        </td>
                        <td>
                          <div className="gp-cell-primary">
                            {car.variablePerKmKopecks != null
                              ? `${money(car.variablePerKmKopecks, { alwaysShowKopecks: true })}/км`
                              : "—"}
                          </div>
                          <div className="gp-cell-sub">
                            Всего: {money(car.variableTotalKopecks)}
                          </div>
                        </td>
                        <td>
                          <div className="gp-cell-primary">
                            {totalMo != null ? `${money(totalMo)}/мес` : "—"}
                          </div>
                          <div className="gp-cell-sub">
                            {totalKm != null
                              ? `${money(totalKm, { alwaysShowKopecks: true })}/км`
                              : "нет пробега"}
                          </div>
                        </td>
                        <td>
                          <SharedScaleSparkline
                            points={car.sparkline}
                            sharedMax={sharedSparkMax}
                            label={car.carName}
                          />
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
                <tfoot>
                  <tr className="gp-tco-total-row">
                    <td>
                      <strong>Портфельный итог</strong>
                      <div className="gp-tco-meta">
                        Ratio-of-Sums ({subsetTotals.includedCars} авто · {subsetTotals.totalDays} дн.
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
                          ? `${money(
                              (includeMarket
                                ? subsetTotals.fixedPerMonthWithMarketKopecks
                                : subsetTotals.fixedPerMonthKopecks)!,
                            )}/мес`
                          : "—"}
                      </div>
                      <div className="gp-cell-sub">Σ Fixed / Σ дней</div>
                    </td>
                    <td>
                      <div className="gp-cell-primary">
                        {subsetTotals.variablePerKmKopecks != null
                          ? `${money(subsetTotals.variablePerKmKopecks, { alwaysShowKopecks: true })}/км`
                          : "—"}
                      </div>
                      <div className="gp-cell-sub">
                        Σ Variable / Σ км ({subsetTotals.carsWithDistance} авто)
                      </div>
                    </td>
                    <td>
                      <div className="gp-cell-primary">
                        {(includeMarket
                          ? subsetTotals.totalPerMonthWithMarketKopecks
                          : subsetTotals.totalPerMonthKopecks) != null
                          ? `${money(
                              (includeMarket
                                ? subsetTotals.totalPerMonthWithMarketKopecks
                                : subsetTotals.totalPerMonthKopecks)!,
                            )}/мес`
                          : "—"}
                      </div>
                      <div className="gp-cell-sub">
                        {(includeMarket
                          ? subsetTotals.totalPerKmWithMarketKopecks
                          : subsetTotals.totalPerKmKopecks) != null
                          ? `${money(
                              (includeMarket
                                ? subsetTotals.totalPerKmWithMarketKopecks
                                : subsetTotals.totalPerKmKopecks)!,
                              { alwaysShowKopecks: true },
                            )}/км`
                          : "—"}
                      </div>
                    </td>
                    <td>
                      <span className="gp-cell-sub">Неаддитивное отношение сумм</span>
                    </td>
                  </tr>
                </tfoot>
              </table>
            </div>
          </section>
        </div>
      ) : null}
    </main>
  );
}
