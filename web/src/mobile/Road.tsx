import "../styles/records.css";
import "../styles/secondary.css";
import "./styles/trips.css";
import { useState } from "react";
import type { Expense } from "@shared/types";
import { useGarageAccess } from "../lib/garage-access.tsx";
import { t } from "../lib/i18n.ts";
import { formatOdometerKm, formatWrappableKopecks as money } from "../lib/money.ts";
import { useParkingQuery, useTripsQuery } from "../lib/queries.ts";
import { tripDates } from "../lib/trips.ts";
import { useWorkspaceFeatures, useWorkspaceNavigationContext, useWorkspaceSession } from "./context.ts";
import { MoneyExpenseDetails } from "./MoneyExpenseDetails.tsx";
import { RoadStatus, RoadTripDetails, RoadTripExpenses, RoadTripSplit, tripCostLabel, tripCostPerDistance } from "./RoadTripDetails.tsx";
import { RoadTripForm, TripStart } from "./RoadTripForm.tsx";
import SavedPlacesSection from "./SavedPlaces.tsx";
import { Glyph, MobileHead } from "./ui.tsx";
import { MobileParkingClock } from "./ParkingTools.tsx";

export { RoadTripDetails };

type Overlay = { kind: "start" }
  | { kind: "trip" | "finish" | "split"; id: number }
  | { kind: "expense"; id: number; expense: Expense; standalone?: boolean };

export default function Road() {
  const { car, user, isArchived, isOnline } = useWorkspaceSession();
  const { back, notify, openExpense, openParking } = useWorkspaceNavigationContext();
  const { sheets } = useWorkspaceFeatures();
  const { canAddExpense, canWriteNonFuel, canChangeRecord } = useGarageAccess();
  const trips = useTripsQuery(false);
  const { data: parking } = useParkingQuery(car.id);
  const parked = parking?.active;
  const [overlay, setOverlay] = useState<Overlay>();
  const [returnFocus, setReturnFocus] = useState<number>();
  const active = trips.data?.items.find(trip => !trip.endDate);
  const past = trips.data?.items.filter(trip => trip.endDate);
  const writable = canWriteNonFuel && !isArchived;
  const canFinish = writable && active && canChangeRecord(active.createdBy);
  const offline = !isOnline || trips.isPaused;
  const disabled = offline || trips.isError;
  const close = () => setOverlay(undefined);
  const selected = overlay && "id" in overlay ? trips.data?.items.find(trip => trip.id === overlay.id) : undefined;
  const returnToExpenseList = (expense: Expense) => {
    setReturnFocus(expense.id);
    close();
  };
  const budget = active?.budgetKopecks;
  const balance = active && budget != null ? budget - active.totalKopecks : null;

  return <>
    <MobileHead title={t("Road.onTheRoad")} onBack={back} action={null} />
    <div className="road-overview contents">
      <div className="road-primary contents">
        {(writable || parked) && <button type="button" className="auto-row road-trip road-parking-action" data-action="parking" aria-haspopup="dialog" onClick={openParking}>
          <Glyph name="parking" />
          <span>{parked ? writable && canChangeRecord(parked.createdBy)
            ? <>{t("Road.manageParking")}<small>{t("Road.extendTheTimerOrFinish")}</small></>
            : <>{t("Home.parking")}<small>{parked.spotNote || parked.zoneCode}</small></>
            : <>{t("Road.iParked")}<small>{t("Road.saveYourSpotAndSetATimer")}</small></>}</span>
          {parked && <MobileParkingClock session={parked} />}
          <Glyph name="chevron-right" className="sm" />
        </button>}
        <RoadStatus offline={offline} loading={trips.isLoading} error={trips.error} fetching={trips.isFetching}
          onRetry={() => void trips.refetch()} loadingText={t("TripsSheet.loadingTrips")} />
        {active ? <>
          <section className="mobile-trip-current" aria-labelledby="active-trip-title">
            <p className="mobile-trip-status uppercase">{t("Road.currentTrip")}</p>
            <h2 id="active-trip-title">{active.name}</h2>
            <p className="mobile-trip-meta text-secondary text-caption leading-[1.4] wrap-anywhere tabular-nums">{tripDates(active)} · {formatOdometerKm(active.distanceKm)}</p>
            <div className="mobile-trip-budget tabular-nums" data-over={balance !== null && balance < 0 ? "" : undefined}>
              <span>{t("Road.spent")} <b>{money(active.totalKopecks)}</b>{budget != null && <> <span>{t("Road.of")} {money(budget)}</span></>}</span>
              {budget != null && budget > 0 && <progress max={budget} value={Math.min(Math.max(active.totalKopecks, 0), budget)}
                aria-label={t("Road.budgetUsed")}
                aria-valuetext={`${money(active.totalKopecks)} ${t("Road.of")} ${money(budget)}${balance !== null && balance < 0 ? ` · ${t("Road.overBudget")}` : ""}`} />}
            </div>
            <dl className="mobile-metrics flex flex-wrap gap-x-4 gap-y-2.5 mt-3 mb-0 mx-0 *:flex-auto">
              {balance !== null && <div><dt>{balance < 0 ? t("Road.overBudget") : t("Road.remaining")}</dt><dd>{money(Math.abs(balance))}</dd></div>}
              <div><dt>{tripCostLabel()}</dt><dd>{tripCostPerDistance(active)}</dd></div>
            </dl>
            {canAddExpense && !isArchived && <div className="mobile-trip-actions">
              <button className="btn-primary" type="button" data-action="add-expense" disabled={disabled}
                onClick={() => openExpense(active.id)}>{writable ? t("Road.addExpense") : t("MoneyData.fuel")}</button>
              {canFinish && <button className="mobile-text-button" type="button" data-action="end-trip" aria-haspopup="dialog" disabled={disabled}
                onClick={() => setOverlay({ kind: "finish", id: active.id })}>{t("Road.finish")}</button>}
            </div>}
            {writable && !canFinish && <p className="mobile-trip-meta text-secondary text-caption leading-[1.4] wrap-anywhere tabular-nums">{t("TripsSheet.onlyTheTripCreatorOrCarOwnerCan")}</p>}
          </section>
          <section className="auto-section road-expenses" aria-labelledby="active-trip-expenses-title">
            <div className="auto-section-title"><h2 id="active-trip-expenses-title">{t("Road.tripExpenses")}</h2></div>
            <RoadTripExpenses tripId={active.id} returnFocus={sheets.expenseSheet ? undefined : returnFocus} onExpense={expense => {
              setReturnFocus(undefined);
              setOverlay({ kind: "expense", expense, id: active.id });
            }}
              empty={writable ? t("Road.noExpensesYetAddTheFirstOneTo") : t("TripsSheet.noExpensesForThisTrip")} />
            <button className="mobile-text-button" type="button" aria-haspopup="dialog" onClick={() => setOverlay({ kind: "split", id: active.id })}>
              {t("TripsSheet.sharedExpensesAndTransfers")}
            </button>
          </section>
        </> : trips.data && writable && <section className="mobile-trip-current">
          <button type="button" className="road-new" data-trip-new="" aria-haspopup="dialog" disabled={disabled}
            onClick={() => setOverlay({ kind: "start" })}>
            <b>{t("Road.newTrip")}</b>
            <small>{t("Road.enterARouteTheBudgetIsOptional")}</small>
            <Glyph name="plus" />
          </button>
        </section>}
        {!writable && <p className="mobile-empty">{t("TripsSheet.tripsAreReadOnly")}</p>}
        <SavedPlacesSection key={`${user.id}:${car.id}`} parking={parked}
          onOpenExpense={expense => setOverlay({ kind: "expense", id: 0, expense, standalone: true })} />
      </div>
      {past && past.length > 0 && <section className="auto-section road-history" aria-labelledby="past-trips-title">
        <div className="auto-section-title"><h2 id="past-trips-title">{t("Road.pastTrips")}</h2></div>
        <div className="r-list mobile-flat-list trip-list">
          {past.map(trip => <button key={trip.id} type="button" className="r-row" data-action="trip-past" aria-haspopup="dialog"
            onClick={() => setOverlay({ kind: "trip", id: trip.id })}>
            <span className="op-ico tint-teal"><Glyph name="map" /></span>
            <span className="r-main"><span className="r-title">{trip.name}</span><span className="r-meta">{tripDates(trip)} · {formatOdometerKm(trip.distanceKm)}</span></span>
            <span className="r-val">{money(trip.totalKopecks)}</span>
            <Glyph name="chevron-right" className="sm chev" />
          </button>)}
        </div>
      </section>}
    </div>
    {overlay?.kind === "start" && <TripStart onClose={close} />}
    {overlay?.kind === "finish" && selected && (selected.endDate || (canFinish && selected.id === active.id)) &&
      <RoadTripForm key={selected.id} trip={selected} offline={offline} onClose={close}
      onOpenSaved={() => setOverlay({ kind: "trip", id: selected.id })}
      onSaved={trip => {
        close();
        notify(t("Road.tripFinishedFormatOdometerKm", { formatOdometerKm: formatOdometerKm(trip.distanceKm) }));
      }} />}
    {overlay?.kind === "trip" && <RoadTripDetails tripId={overlay.id} onClose={close} />}
    {overlay?.kind === "split" && selected && <RoadTripSplit trip={selected} onClose={close} />}
    {overlay?.kind === "expense" && <MoneyExpenseDetails expense={overlay.expense} trip={selected} onClose={close}
      onBack={overlay.standalone ? undefined : () => returnToExpenseList(overlay.expense)}
      onEdit={overlay.standalone ? undefined : () => returnToExpenseList(overlay.expense)} />}
  </>;
}
