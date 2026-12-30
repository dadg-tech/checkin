import "../styles/records.css";
import "../styles/secondary.css";
import { useEffect, useId, useRef, useState } from "react";
import type { Expense, Trip } from "@shared/types";
import { TripSplitSheet } from "../components/TripSplitSheet.tsx";
import "../components/TripsSheet.css";
import { getErrorMessage } from "../lib/api.ts";
import { todayIso } from "../lib/date.ts";
import { useGarageAccess } from "../lib/garage-access.tsx";
import { t } from "../lib/i18n.ts";
import { formatLiters, formatOdometerKm, formatWrappableKopecks as money } from "../lib/money.ts";
import { useTripExpensesQuery, useTripsQuery } from "../lib/queries.ts";
import { distanceFactor, regional } from "../lib/regional.ts";
import { tripDates } from "../lib/trips.ts";
import { useMobile } from "./context.ts";
import { isMoneyRefund, moneyCategories, moneyDay, signedMoneyAmount } from "./MoneyData.ts";
import { MoneyExpenseDetails } from "./MoneyExpenseDetails.tsx";
import { Glyph, MobileSheet } from "./ui.tsx";
import "./RoadAdaptive.css";

export function tripCostPerDistance(trip: Trip) {
  return trip.costPerKmKopecks === null ? "—" : money(Math.round(trip.costPerKmKopecks * distanceFactor), { alwaysShowKopecks: true });
}

export function tripCostLabel() {
  return regional.distance === "mi" ? t("RoadTripDetails.perMile") : t("RoadTripDetails.perKilometre");
}

export function RoadStatus({ offline, loading, error, fetching, onRetry, loadingText }: {
  offline: boolean;
  loading: boolean;
  error: unknown;
  fetching: boolean;
  onRetry: () => void;
  loadingText: string;
}) {
  if (offline) return <p className="mobile-empty" role="status">{t("RoadTripDetails.youAreOffline")}</p>;
  if (error) return <div className="mobile-empty">
    <p role="alert">{getErrorMessage(error)}</p>
    <button type="button" className="mobile-text-button" onClick={onRetry} disabled={fetching}>{t("TripsSheet.retry")}</button>
  </div>;
  return loading ? <p className="mobile-empty" role="status">{loadingText}</p> : null;
}

export function RoadTripExpenses({ tripId, empty, onExpense, returnFocus }: {
  tripId: number;
  empty: string;
  onExpense: (expense: Expense) => void;
  returnFocus?: number;
}) {
  const query = useTripExpensesQuery(tripId);
  const { isOnline } = useMobile();
  const focusRef = useRef<HTMLButtonElement>(null);
  const focused = useRef<number | undefined>(undefined);
  const items = query.data?.items;
  useEffect(() => {
    if (returnFocus === undefined) {
      focused.current = undefined;
      return;
    }
    if (!items || focused.current === returnFocus) return;
    const frame = requestAnimationFrame(() => {
      if (!focusRef.current) return;
      focusRef.current.focus();
      focused.current = returnFocus;
    });
    return () => cancelAnimationFrame(frame);
  }, [items, returnFocus]);
  const today = todayIso();
  return <>
    <RoadStatus offline={(!isOnline || query.isPaused) && !query.data} loading={query.isLoading} error={query.error}
      fetching={query.isFetching} onRetry={() => void query.refetch()} loadingText={t("TripsSheet.loadingExpenses")} />
    {items && (items.length > 0
      ? <div className="op-list mobile-flat-list trip-list">{items.map(expense => {
        const category = moneyCategories[expense.category];
        const meta = [moneyDay(expense.date, today, expense.datePrecision), expense.liters != null && formatLiters(expense.liters),
          isMoneyRefund(expense) && t("ExpenseRow.refund")].filter(Boolean).join(" · ");
        return <button key={expense.id} ref={returnFocus === expense.id ? focusRef : undefined} type="button" className="op-row"
          data-op={expense.id} aria-haspopup="dialog" onClick={() => onExpense(expense)}>
          <span className={`op-ico tint-${category.key}`} style={{ color: category.color }}><Glyph name={category.glyph} /></span>
          <div className="op-main"><div className="op-title">{expense.comment.trim() || category.label}</div><div className="op-meta">{meta}</div></div>
          <span className="op-amt">{money(signedMoneyAmount(expense), { currency: expense.ledgerCurrency })}</span>
        </button>;
      })}</div>
      : <p className="mobile-empty">{empty}</p>)}
  </>;
}

export function RoadTripSplit({ trip, onClose }: { trip: Trip; onClose: () => void }) {
  const { isArchived, isOnline } = useMobile();
  const { canChangeRecord, canWriteNonFuel } = useGarageAccess();
  return <TripSplitSheet trip={trip} writable={!isArchived && canWriteNonFuel && canChangeRecord(trip.createdBy)} offline={!isOnline} onClose={onClose} />;
}

function TripDetail({ trip, onClose, onBack }: { trip: Trip; onClose: () => void; onBack?: () => void }) {
  const [view, setView] = useState<"trip" | "split">("trip");
  const [expense, setExpense] = useState<Expense>();
  const [returnFocus, setReturnFocus] = useState<number>();
  const expenseTitle = useId();
  const { sheets } = useMobile();
  const backToTrip = () => setView("trip");
  if (sheets.expenseSheet) return null;
  if (expense) {
    const returnToTrip = () => {
      setReturnFocus(expense.id);
      setExpense(undefined);
    };
    return <MoneyExpenseDetails expense={expense} trip={trip} onClose={onClose} onBack={returnToTrip} onEdit={returnToTrip} />;
  }
  if (view === "split") return <RoadTripSplit trip={trip} onClose={backToTrip} />;
  return <MobileSheet className="road-trip-detail-sheet" title={trip.endDate ? t("RoadTripDetails.pastTrip") : t("RoadTripDetails.currentTrip")} sub={trip.name} onClose={onClose}
    footer={onBack && <button className="btn-ghost wide" type="button" onClick={onBack}>{t("RoadTripDetails.backToExpense")}</button>}>
    <div className="trip-past-detail">
      <p className="mobile-trip-meta text-secondary text-caption leading-[1.4] wrap-anywhere tabular-nums">{tripDates(trip)}</p>
      {trip.endOdometerKm !== null && <p className="mobile-trip-meta text-secondary text-caption leading-[1.4] wrap-anywhere tabular-nums">{t("RoadTripDetails.odometer")} {formatOdometerKm(trip.startOdometerKm)} → {formatOdometerKm(trip.endOdometerKm)}</p>}
      <dl className="mobile-metrics flex flex-wrap gap-x-4 gap-y-2.5 mt-3 mb-0 mx-0 *:flex-auto rounded-(--radius-sm) bg-(--surface-1) px-3.5 py-3 wrap-anywhere [border:1px_solid_var(--line)]">
        <div><dt>{t("RoadTripDetails.travelled")}</dt><dd>{formatOdometerKm(trip.distanceKm)}</dd></div>
        <div><dt>{t("RoadTripDetails.spent")}</dt><dd>{money(trip.totalKopecks)}</dd></div>
        {trip.budgetKopecks !== null && <div><dt>{t("RoadTripDetails.budget")}</dt><dd>{money(trip.budgetKopecks)}</dd></div>}
        <div><dt>{tripCostLabel()}</dt><dd>{tripCostPerDistance(trip)}</dd></div>
      </dl>
      <section className="trip-past-expenses mt-4 pt-3 [border-top:1px_solid_var(--line)]" aria-labelledby={expenseTitle}>
        <h3 id={expenseTitle} className="text-[length:var(--fs-15)] font-[number:var(--weight-bold)] tracking-[-.015em]">{t("RoadTripDetails.tripExpenses")}</h3>
        <RoadTripExpenses tripId={trip.id} onExpense={setExpense} returnFocus={returnFocus}
          empty={t("RoadTripDetails.noExpensesAreLinkedToThisTripYet")} />
      </section>
      <button type="button" className="mobile-text-button" onClick={() => setView("split")}>
        {t("TripsSheet.sharedExpensesAndTransfers")}
      </button>
    </div>
  </MobileSheet>;
}

export function RoadTripDetails({ tripId, onClose, onBack }: { tripId: number; onClose: () => void; onBack?: () => void }) {
  const { isOnline } = useMobile();
  const query = useTripsQuery(false);
  const trip = query.data?.items.find(item => item.id === tripId);
  if (trip) return <TripDetail key={trip.id} trip={trip} onClose={onClose} onBack={onBack} />;
  return <MobileSheet title={t("RoadTripDetails.trip")} onClose={onClose}
    footer={onBack && <button className="btn-ghost wide" type="button" onClick={onBack}>{t("RoadTripDetails.backToExpense")}</button>}>
    <RoadStatus offline={!isOnline || query.isPaused} loading={query.isFetching} error={query.error}
      fetching={query.isFetching} onRetry={() => void query.refetch()} loadingText={t("TripsSheet.loadingTrips")} />
    {isOnline && query.isSuccess && !query.isFetching && !query.isPaused && <p className="mobile-empty">{t("RoadTripDetails.tripNotFound")}</p>}
  </MobileSheet>;
}
