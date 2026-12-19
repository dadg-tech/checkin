import { displayCarName } from "../lib/car-name.ts";
import { ledgerLabel } from "../lib/money.ts";
import { distanceLabel } from "../lib/money.ts";
import { distanceFactor } from "../lib/regional.ts";
import { t } from "../lib/i18n.ts";
import { useId, useState, type ReactNode } from "react";
import { zodResolver } from "@hookform/resolvers/zod";
import { useForm } from "react-hook-form";
import type { CarResponse, Expense, Trip } from "@shared/types";
import { getErrorMessage } from "../lib/api.ts";
import { getCategoryMeta } from "../lib/categories.ts";
import { formatDateRu } from "../lib/date.ts";
import { generateIdempotencyKey } from "../lib/draft.ts";
import { useGarageAccess } from "../lib/garage-access.tsx";
import { formatLiters, formatOdometerKm, formatWrappableKopecks as money, parseOdometerKm } from "../lib/money.ts";
import { useSaveTripMutation, useTripExpensesQuery, useTripsQuery } from "../lib/queries.ts";
import { tripFormSchema } from "../lib/trips.ts";
import { DraggableSheet } from "./DraggableSheet.tsx";
import { ExpenseRow } from "./ExpenseRow.tsx";
import { CategoryIcon, ChevronRightIcon, Icon } from "./Icons.tsx";
import { DistanceInput, MaintenanceInput } from "./MaintenanceFormSheet.tsx";
import { RecordByline } from "./RecordByline.tsx";
import { TripSplitSheet } from "./TripSplitSheet.tsx";
import "./TripsSheet.css";

interface Props {
  car: CarResponse;
  archived: boolean;
  offline: boolean;
  onClose: () => void;
  onAddExpense: () => void;
  onEditExpense: (expense: Expense) => void;
}

function tripDates({ startDate, endDate }: Trip) {
  const year = new Date().getFullYear();
  const start = formatDateRu(startDate, year);
  if (!endDate) return t("TripsSheet.sinceStart", { start: start });
  return startDate === endDate ? start : `${start} — ${formatDateRu(endDate, year)}`;
}

function TripHistory({ items, onSelect }: { items: Trip[]; onSelect: (id: number) => void }) {
  if (!items.length) return null;
  return (
    <section className="section-block" aria-label={t("TripsSheet.tripHistory")}>
      <h3 className="section-title">{t("TripsSheet.tripHistory")}</h3>
      <div className="form-group">
        {items.map((trip) => (
          <button key={trip.id} type="button" className="ios-row plain-sep trip-history-row" onClick={() => onSelect(trip.id)}>
            <span className="maintenance-row-text">
              <span className="maintenance-row-title">{trip.name}</span>
              <span className="maintenance-meta">{tripDates(trip)} · {formatOdometerKm(trip.distanceKm)}</span>
            </span>
            <span className="row-right">
              <span className="row-amount tnum">{money(trip.totalKopecks)}</span>
              <ChevronRightIcon />
            </span>
          </button>
        ))}
      </div>
    </section>
  );
}

function TripExpenses({ id, onEdit }: { id: number; onEdit: Props["onEditExpense"] }) {
  const expenses = useTripExpensesQuery(id);
  if (expenses.error || expenses.isPaused) {
    return (
      <div role="status" className="maintenance-query-state">
        {expenses.isPaused ? t("TripsSheet.connectToLoadExpenses") : getErrorMessage(expenses.error)}
        <button type="button" className="section-action" onClick={() => void expenses.refetch()}>{t("TripsSheet.retry")}</button>
      </div>
    );
  }
  if (!expenses.data) return <p role="status">{t("TripsSheet.loadingExpenses")}</p>;
  const year = new Date().getFullYear();
  return (
    <div className="form-group">
      {expenses.data.items.map((expense) => (
        <ExpenseRow key={expense.id} expense={expense} referenceYear={year} onSelect={onEdit} />
      ))}
    </div>
  );
}

function TripSummary({ trip, writable, onEdit }: { trip: Trip; writable: boolean; onEdit: Props["onEditExpense"] }) {
  const [showEntries, setShowEntries] = useState(false);
  const remaining = trip.budgetKopecks === null ? null : trip.budgetKopecks - trip.totalKopecks;
  const lastKm = trip.endOdometerKm ?? trip.startOdometerKm + trip.distanceKm;
  return (
    <>
      <section className="form-group trip-summary tnum" aria-label={t("TripsSheet.tripSummary")}>
        <div className="trip-title">
          <Icon name="route" size={26} />
          <div>
            <h3>{trip.name}</h3>
            <span className="maintenance-meta">{tripDates(trip)}</span>
            <RecordByline author={trip.createdBy} />
          </div>
        </div>
        <div>
          <div className="maintenance-meta">{t("TripsSheet.spent")}</div>
          <strong className="trip-total">{money(trip.totalKopecks)}</strong>
          {remaining !== null && trip.budgetKopecks !== null && (
            <div className="trip-budget" data-over={remaining < 0}>
              <progress aria-label={t("TripsSheet.budgetSpent")} value={Math.min(trip.totalKopecks, trip.budgetKopecks)}
                max={trip.budgetKopecks} />
              <div className="trip-line">
                <strong>{remaining < 0 ? t("TripsSheet.overBudget") : t("TripsSheet.remaining")} {money(Math.abs(remaining))}</strong>
                <span>{t("TripsSheet.budget")} {money(trip.budgetKopecks)}</span>
              </div>
            </div>
          )}
        </div>
        <div className="trip-distance">
          <div className="trip-line">
            <span>{t("TripsSheet.distanceTraveled")}</span>
            <strong>{formatOdometerKm(trip.distanceKm)}</strong>
          </div>
          <div className="trip-readings">
            <span>{t("TripsSheet.start")}<strong>{formatOdometerKm(trip.startOdometerKm)}</strong></span>
            <span>{trip.endDate ? t("TripsSheet.finish") : t("TripsSheet.now")}<strong>{formatOdometerKm(lastKm)}</strong></span>
          </div>
        </div>
        {trip.costPerKmKopecks !== null && (
          <div className="trip-line"><span>{distanceLabel(t("TripsSheet.costPerKm"))}</span><strong>{money(Math.round(trip.costPerKmKopecks * distanceFactor))}</strong></div>
        )}
        {trip.fuelCount > 0 && (
          <div className="trip-line">
            <span>{t("TripsSheet.fillUpsOnTrip")} {trip.fuelCount}</span>
            <strong>{trip.totalLiters > 0 ? formatLiters(trip.totalLiters) : t("TripsSheet.volumeUnknown")}</strong>
          </div>
        )}
      </section>
      {trip.entryCount > 0 ? (
        <section className="section-block">
          <div className="section-head">
            <h3 className="section-title">{t("TripsSheet.expenses")} {trip.entryCount}</h3>
            <button type="button" className="section-action" onClick={() => setShowEntries(!showEntries)}>
              {showEntries ? t("TripsSheet.byCategory") : t("TripsSheet.allRecords")}
            </button>
          </div>
          {showEntries ? <TripExpenses id={trip.id} onEdit={onEdit} /> : (
            <ul className="form-group trip-categories" aria-label={t("TripsSheet.expensesByCategory")}>
              {trip.byCategory.map((row) => (
                <li key={row.category} className="ios-row static operation-row" data-category={row.category}>
                  <span className="row-left">
                    <span className="row-glyph"><CategoryIcon category={row.category} size={19} /></span>
                    <span>{getCategoryMeta(row.category).label} <span className="maintenance-meta">× {row.count}</span></span>
                  </span>
                  <strong className="row-right row-amount tnum">{money(row.totalKopecks)}</strong>
                </li>
              ))}
            </ul>
          )}
        </section>
      ) : (
        <p className="maintenance-meta">{trip.endDate || !writable ? t("TripsSheet.noExpensesForThisTrip") :
          t("TripsSheet.noExpensesYetAddOneHereOrSend")}</p>
      )}
    </>
  );
}

function TripForm({ car, finishing, disabled, onClose, onSaved, children }: {
  car: CarResponse;
  finishing?: Trip;
  disabled: boolean;
  onClose: () => void;
  onSaved: (trip: Trip) => void;
  children: ReactNode;
}) {
  const formId = useId();
  const [idempotencyKey] = useState(generateIdempotencyKey);
  const save = useSaveTripMutation();
  const currentKm = Math.max(car.odometerKm, finishing ? finishing.startOdometerKm + finishing.distanceKm : 0);
  const { control, register, handleSubmit, watch, formState: { errors } } = useForm({
    values: { name: finishing?.name ?? "", odometerKm: currentKm ? String(currentKm) : "", budget: "" },
    resetOptions: { keepDirtyValues: true },
    resolver: zodResolver(tripFormSchema(currentKm)),
  });
  const finishKm = finishing && parseOdometerKm(watch("odometerKm"));
  const submit = handleSubmit((body) => {
    if (save.isPending || disabled) return;
    const utcOffsetMinutes = -new Date().getTimezoneOffset();
    save.mutate(finishing
      ? { id: finishing.id, body: { odometerKm: body.odometerKm, utcOffsetMinutes } }
      : { body: { ...body, utcOffsetMinutes }, idempotencyKey }, { onSuccess: onSaved });
  });
  return (
    <DraggableSheet open formLayout focusOnOpen title={finishing ? t("TripsSheet.finish") : t("TripsSheet.trips")} onClose={onClose}
      dismissDisabled={save.isPending}
      leftAction={<button type="button" className="sheet-nav-btn left" disabled={save.isPending}
        onClick={onClose}>{finishing ? t("TripsSheet.back") : t("TripsSheet.close")}</button>}
      bottomAction={
        <>
          {save.error && <div role="alert" className="sheet-error-box">{getErrorMessage(save.error)}</div>}
          <button type="submit" form={formId} className="sheet-primary-btn" disabled={save.isPending || disabled}>
            {save.isPending ? t("TripsSheet.saving") : finishing ? t("TripsSheet.confirmFinish") : t("TripsSheet.startTrip")}
          </button>
        </>
      }>
      <form className="maintenance-form" id={formId} onSubmit={submit} noValidate aria-busy={save.isPending}>
        <div className="trip-title">
          <Icon name="route" size={26} />
          <div>
            <h3>{finishing?.name ?? displayCarName(car.name)}</h3>
            <p className="maintenance-meta">{finishing
              ? t("TripsSheet.initialReadingFormatOdometerKmCheckYourOdometerAndAdd", { formatOdometerKm: formatOdometerKm(finishing.startOdometerKm) })
              : t("TripsSheet.newExpensesForThisCarDuringYourTrip")}</p>
          </div>
        </div>
        <fieldset className="form-group maintenance-fields" disabled={save.isPending}>
          {!finishing && <MaintenanceInput label={t("TripsSheet.tripName")} registration={register("name")}
            error={errors.name?.message} placeholder={t("TripsSheet.moscowToKazan")} />}
          <DistanceInput label={finishing ? t("TripsSheet.finalReadingKm") : t("TripsSheet.startingReadingKm")} control={control} name="odometerKm"
            inputMode="numeric" placeholder={t("TripsSheet.odometerReading")} error={errors.odometerKm?.message} />
          {!finishing && <MaintenanceInput label={ledgerLabel(t("TripsSheet.budget2"))} registration={register("budget")}
            inputMode="decimal" placeholder={t("TripsSheet.optional")} error={errors.budget?.message} />}
        </fieldset>
        {finishing && (
          <div className="trip-line tnum" role="status">
            <span>{t("TripsSheet.thisTrip")}</span>
            <strong>{finishKm && finishKm >= currentKm ? formatOdometerKm(finishKm - finishing.startOdometerKm) : "—"}</strong>
          </div>
        )}
        <p className="maintenance-meta">{t("TripsSheet.theNewReadingWillBeSavedToThe")}</p>
      </form>
      {children}
    </DraggableSheet>
  );
}

export default function TripsSheet({ car, archived, offline, onClose, onAddExpense, onEditExpense }: Props) {
  const { readOnly, canChangeRecord } = useGarageAccess();
  const trips = useTripsQuery(false);
  const [selectedId, select] = useState<number | null>(null);
  const [finishingId, finish] = useState<number | null>(null);
  const [splitId, split] = useState<number | null>(null);
  const active = trips.data?.items.find((trip) => !trip.endDate);
  const history = trips.data?.items.filter((trip) => trip.endDate) ?? [];
  const selected = history.find((trip) => trip.id === selectedId);
  const writable = !readOnly && !archived;
  const canFinish = active && writable && canChangeRecord(active.createdBy);
  const disabled = offline || trips.isPaused || trips.isError;
  const notice = disabled && (
    <div role="status" className="maintenance-query-state">
      {offline || trips.isPaused ? t("TripsSheet.connectToUpdateTrips") : getErrorMessage(trips.error)}
      <button type="button" className="section-action" onClick={() => void trips.refetch()}>{t("TripsSheet.retry")}</button>
    </div>
  );
  const list = <TripHistory items={history} onSelect={select} />;
  const finishing = canFinish && active.id === finishingId ? active : undefined;

  const splitTrip = trips.data?.items.find((item) => item.id === splitId);
  if (splitTrip) {
    return <TripSplitSheet key={splitTrip.id} trip={splitTrip} writable={writable && canChangeRecord(splitTrip.createdBy)}
      onClose={() => {
        if (splitTrip.endDate) select(splitTrip.id);
        split(null);
      }} />;
  }

  if (trips.data && !selected && writable && (!active || finishing)) {
    return (
      <TripForm key={finishing?.id ?? "start"} car={car} finishing={finishing} disabled={disabled}
        onClose={finishing ? () => finish(null) : onClose}
        onSaved={(trip) => {
          finish(null);
          if (trip.endDate) select(trip.id);
        }}>
        {notice}
        {!finishing && list}
      </TripForm>
    );
  }

  const trip = selected ?? active;
  const back = () => select(null);
  return (
    <DraggableSheet key={trip?.id} open formLayout focusOnOpen focusableBody title={selected ? t("TripsSheet.summary") : active ? t("TripsSheet.onTheRoad") : t("TripsSheet.trips")}
      onClose={selected ? back : onClose}
      leftAction={<button className="sheet-nav-btn left" type="button" onClick={onClose}>{t("TripsSheet.close")}</button>}
      rightAction={selected && <button className="sheet-nav-btn right" type="button" onClick={back}>{t("TripsSheet.backToList")}</button>}
      bottomAction={active && !selected && writable && (
        <div className="trip-actions">
          <button type="button" className="sheet-primary-btn" disabled={disabled} onClick={onAddExpense}>{t("TripsSheet.addExpense")}</button>
          {canFinish && <button type="button" className="maintenance-action" disabled={disabled}
            onClick={() => finish(active.id)}>{t("TripsSheet.finishTrip")}</button>}
        </div>
      )}>
      {notice}
      {trips.isLoading && <p role="status">{t("TripsSheet.loadingTrips")}</p>}
      {trip && <TripSummary trip={trip} writable={writable} onEdit={onEditExpense} />}
      {trip && <button className="maintenance-action" type="button" onClick={() => split(trip.id)} disabled={disabled}>
        {t("TripsSheet.sharedExpensesAndTransfers")}
      </button>}
      {!selected && active && writable && !canFinish && (
        <p className="maintenance-meta">{t("TripsSheet.onlyTheTripCreatorOrCarOwnerCan")}</p>
      )}
      {!selected && !writable && <p className="maintenance-meta">{t("TripsSheet.tripsAreReadOnly")}</p>}
      {!selected && list}
    </DraggableSheet>
  );
}
