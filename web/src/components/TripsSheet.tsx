import "../styles/records.css";
import "../styles/secondary.css";
import { useId, useRef, useState } from "react";
import { zodResolver } from "@hookform/resolvers/zod";
import { useForm } from "react-hook-form";
import type { CarResponse, Expense, StartTripRequest, Trip } from "@shared/types";
import { getErrorMessage, isRetryableWriteError } from "../lib/api.ts";
import { displayCarName } from "../lib/car-name.ts";
import { getCategoryMeta } from "../lib/categories.ts";
import { formatDateRu } from "../lib/date.ts";
import { generateIdempotencyKey } from "../lib/draft.ts";
import { useGarageAccess } from "../lib/garage-access.tsx";
import { t } from "../lib/i18n.ts";
import { distanceLabel, formatLiters, formatOdometerKm, formatWrappableKopecks as money, ledgerLabel, parseOdometerKm } from "../lib/money.ts";
import { useSaveTripMutation, useTripExpensesQuery, useTripsQuery } from "../lib/queries.ts";
import { distanceFactor } from "../lib/regional.ts";
import { tripFormSchema } from "../lib/trips.ts";
import { Sheet } from "../ui/Sheet.tsx";
import { useDiscardChanges } from "../ui/useDiscardChanges.tsx";
import { ExpenseRow } from "./ExpenseRow.tsx";
import { Icon } from "../ui/Icon.tsx";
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

type View = { kind: "list" | "start" } | { kind: "summary" | "finish" | "split"; id: number };

function tripDates({ startDate, endDate }: Trip) {
  const year = new Date().getFullYear();
  const start = formatDateRu(startDate, year);
  if (!endDate) return t("TripsSheet.sinceStart", { start });
  return startDate === endDate ? start : `${start} — ${formatDateRu(endDate, year)}`;
}

function TripHistory({ items, onSelect }: { items: Trip[]; onSelect: (id: number) => void }) {
  return (
    <section className="section-block" aria-labelledby="trip-history-heading">
      <h3 className="section-title" id="trip-history-heading">{t("TripsSheet.tripHistory")}</h3>
      {items.length ? (
        <div className="form-group">
          {items.map((trip) => (
            <button key={trip.id} type="button" className="ios-row plain-sep trip-history-row" onClick={() => onSelect(trip.id)}>
              <span className="maintenance-row-text grid gap-1 min-w-0">
                <span className="maintenance-row-title">{trip.name}</span>
                <span className="maintenance-meta">{tripDates(trip)} · {formatOdometerKm(trip.distanceKm)}</span>
              </span>
              <span className="row-amount tnum">{money(trip.totalKopecks)}</span>
              <span className="chevron"><Icon name="next" size={12} weight="bold" /></span>
            </button>
          ))}
        </div>
      ) : <p className="maintenance-meta">{t("TripsSheet.noPastTrips")}</p>}
    </section>
  );
}

function TripQueryNotice({ offline, offlineText, error, fetching, onRetry }: {
  offline: boolean;
  offlineText: string;
  error: unknown;
  fetching: boolean;
  onRetry: () => void;
}) {
  if (!offline && !error) return null;
  return (
    <div className="maintenance-query-state trip-query-state">
      <span role="status">{offline ? offlineText : getErrorMessage(error)}</span>
      {!offline && <button type="button" className="section-action" onClick={onRetry} disabled={fetching}>{t("TripsSheet.retry")}</button>}
    </div>
  );
}

function TripExpenses({ id, onEdit }: { id: number; onEdit: Props["onEditExpense"] }) {
  const expenses = useTripExpensesQuery(id);
  const year = new Date().getFullYear();
  return (
    <>
      <TripQueryNotice offline={expenses.isPaused} offlineText={t("TripsSheet.connectToLoadExpenses")}
        error={expenses.error} fetching={expenses.isFetching} onRetry={() => void expenses.refetch()} />
      {expenses.data ? (expenses.data.items.length ? (
        <div className="form-group trip-operations">
          {expenses.data.items.map((expense) => (
            <ExpenseRow key={expense.id} expense={expense} referenceYear={year} onSelect={onEdit} />
          ))}
        </div>
      ) : <p className="maintenance-meta">{t("TripsSheet.noExpensesForThisTrip")}</p>) : (
        expenses.isLoading && <p className="maintenance-meta" role="status">{t("TripsSheet.loadingExpenses")}</p>
      )}
    </>
  );
}

function TripSummary({ trip, writable, onEdit, onSplit }: {
  trip: Trip;
  writable: boolean;
  onEdit: Props["onEditExpense"];
  onSplit: () => void;
}) {
  const [showEntries, setShowEntries] = useState(false);
  const expenseGroup = useId();
  const { budgetKopecks: budget } = trip;
  const remaining = budget === null ? null : budget - trip.totalKopecks;
  const lastKm = trip.endOdometerKm ?? trip.startOdometerKm + trip.distanceKm;
  return (
    <>
      <section className="form-group trip-summary tnum" aria-labelledby="trip-summary-heading">
        <div className="trip-title flex gap-3 items-start wrap-anywhere">
          <Icon name="route" size={24} />
          <div>
            {!trip.endDate && <span className="trip-active-status block">{t("TripsSheet.activeTrip")}</span>}
            <h3 id="trip-summary-heading">{trip.name}</h3>
            <span className="maintenance-meta">{tripDates(trip)}</span>
            <RecordByline author={trip.createdBy} />
          </div>
        </div>
        <div>
          <div className="trip-caption text-secondary">{t("TripsSheet.spent")}</div>
          <strong className="trip-total block wrap-anywhere">{money(trip.totalKopecks)}</strong>
          {budget !== null && remaining !== null ? (
            <div className="trip-budget" data-over={remaining < 0}>
              <progress aria-label={t("TripsSheet.budgetSpent")} value={Math.min(Math.max(trip.totalKopecks, 0), budget)} max={budget} />
              <dl className="trip-metrics grid grid-cols-2 gap-2">
                <div><dt>{t("TripsSheet.budget")}</dt><dd>{money(budget)}</dd></div>
                <div><dt>{remaining < 0 ? t("TripsSheet.overBudget") : t("TripsSheet.remaining")}{" "}</dt><dd>{money(Math.abs(remaining))}</dd></div>
              </dl>
            </div>
          ) : <p className="maintenance-meta">{t("TripsSheet.noBudget")}</p>}
        </div>
        <div className="trip-distance">
          <div className="trip-line wrap-anywhere flex items-center justify-between flex-wrap gap-x-2 gap-y-1 min-w-0">
            <span>{t("TripsSheet.distanceTraveled")}</span>
            <strong>{formatOdometerKm(trip.distanceKm)}</strong>
          </div>
          <dl className="trip-metrics grid grid-cols-2 gap-2">
            <div><dt>{t("TripsSheet.start")}</dt><dd>{formatOdometerKm(trip.startOdometerKm)}</dd></div>
            <div><dt>{trip.endDate ? t("TripsSheet.finish") : t("TripsSheet.now")}</dt><dd>{formatOdometerKm(lastKm)}</dd></div>
          </dl>
        </div>
        {(trip.costPerKmKopecks !== null || trip.fuelCount > 0) && (
          <div className="trip-stats grid gap-2">
            {trip.costPerKmKopecks !== null && (
              <div className="trip-line wrap-anywhere flex items-center justify-between flex-wrap gap-x-2 gap-y-1 min-w-0"><span>{distanceLabel(t("TripsSheet.costPerKm"))}</span><strong>{money(Math.round(trip.costPerKmKopecks * distanceFactor))}</strong></div>
            )}
            {trip.fuelCount > 0 && (
              <div className="trip-line wrap-anywhere flex items-center justify-between flex-wrap gap-x-2 gap-y-1 min-w-0">
                <span>{t("TripsSheet.fillUpsOnTrip")} {trip.fuelCount}</span>
                <strong>{trip.totalLiters > 0 ? formatLiters(trip.totalLiters) : t("TripsSheet.volumeUnknown")}</strong>
              </div>
            )}
          </div>
        )}
      </section>
      <section className="section-block">
        <div className="section-head flex items-center justify-between gap-2 flex-wrap">
          <h3 className="section-title">{t("TripsSheet.expenses")}{trip.entryCount > 0 ? ` · ${trip.entryCount}` : ""}</h3>
          {trip.entryCount > 0 && <button type="button" className="section-action" aria-controls={expenseGroup}
            aria-expanded={showEntries} onClick={() => setShowEntries(!showEntries)}>
            {showEntries ? t("TripsSheet.byCategory") : t("TripsSheet.allRecords")}
          </button>}
        </div>
        <div id={expenseGroup}>
          {trip.entryCount > 0 ? (showEntries ? <TripExpenses id={trip.id} onEdit={onEdit} /> : (
            <ul className="form-group trip-categories" aria-label={t("TripsSheet.expensesByCategory")}>
              {trip.byCategory.map((row) => (
                <li key={row.category} className="ios-row static operation-row" data-category={row.category}>
                  <span className="row-left flex items-center min-w-0">
                    <span className="row-glyph"><Icon name={row.category} size={19} /></span>
                    <span>{getCategoryMeta(row.category).label} <span className="maintenance-meta">× {row.count}</span></span>
                  </span>
                  <strong className="row-amount tnum">{money(row.totalKopecks)}</strong>
                </li>
              ))}
            </ul>
          )) : (
            <p className="maintenance-meta">{trip.endDate || !writable ? t("TripsSheet.noExpensesForThisTrip") : t("TripsSheet.noExpensesYetAddOneHereOrSend")}</p>
          )}
        </div>
        <div className="form-group">
          <button className="ios-row trip-split-link" type="button" onClick={onSplit}>
            <span className="maintenance-row-title">{t("TripsSheet.sharedExpensesAndTransfers")}</span>
            <span className="chevron"><Icon name="next" size={12} weight="bold" /></span>
          </button>
        </div>
      </section>
    </>
  );
}

function TripForm({ car, finishing, offline, disabled, error, fetching, onRetry, onBack, onSaved }: {
  car: CarResponse;
  finishing?: Trip;
  offline: boolean;
  disabled: boolean;
  error: unknown;
  fetching: boolean;
  onRetry: () => void;
  onBack: () => void;
  onSaved: (trip: Trip) => void;
}) {
  const formId = useId();
  const [idempotencyKey] = useState(generateIdempotencyKey);
  const [retryStart, setRetryStart] = useState<StartTripRequest | null>(null);
  const submitting = useRef(false);
  const save = useSaveTripMutation();
  const currentKm = Math.max(car.odometerKm, finishing ? finishing.startOdometerKm + finishing.distanceKm : 0);
  const { control, register, handleSubmit, watch, formState: { errors, isDirty } } = useForm({
    values: { name: finishing?.name ?? "", odometerKm: currentKm ? String(currentKm) : "", budget: "" },
    resetOptions: { keepDirtyValues: true },
    resolver: zodResolver(tripFormSchema(currentKm)),
  });
  const finishKm = finishing ? parseOdometerKm(watch("odometerKm")) : null;
  const { requestClose, discardDialog } = useDiscardChanges({
    dirty: isDirty, busy: save.isPending, onClose: onBack, telegram: true,
  });
  const send = async (input: Parameters<typeof save.mutateAsync>[0]) => {
    if (submitting.current || disabled) return;
    submitting.current = true;
    try {
      onSaved(await save.mutateAsync(input));
    } catch (err) {
      // A request without a definitive response might already have created the trip.
      if (!("id" in input)) setRetryStart(isRetryableWriteError(err) ? input.body : null);
    } finally {
      submitting.current = false;
    }
  };
  const submit = handleSubmit((body) => {
    const utcOffsetMinutes = -new Date().getTimezoneOffset();
    return send(finishing
      ? { id: finishing.id, body: { odometerKm: body.odometerKm, utcOffsetMinutes } }
      : { body: { ...body, utcOffsetMinutes }, idempotencyKey });
  });
  return (
    <Sheet open formLayout focusOnOpen title={finishing ? t("TripsSheet.finishTrip") : t("TripsSheet.startTrip")} onClose={requestClose}
      dismissDisabled={save.isPending}
      leftAction={<button type="button" className="sheet-nav-btn left" disabled={save.isPending} onClick={requestClose}>{t("TripsSheet.back")}</button>}
      bottomAction={
        <>
          {save.error && <div role="alert" className="sheet-error-box">{getErrorMessage(save.error)}{retryStart && <p>{t("TripsSheet.startNotConfirmed")}</p>}</div>}
          <button type="submit" form={formId} className="sheet-primary-btn trip-primary-action" disabled={save.isPending || disabled}>
            {save.isPending ? t("TripsSheet.saving") : retryStart ? t("TripsSheet.retry") : finishing ? t("TripsSheet.confirmFinish") : t("TripsSheet.startTrip")}
          </button>
        </>
      }>
      <TripQueryNotice offline={offline} offlineText={t("TripsSheet.connectToUpdateTrips")} error={error} fetching={fetching} onRetry={onRetry} />
      <form className="maintenance-form trip-sheet-content" id={formId} onSubmit={(event) => {
        if (retryStart) {
          event.preventDefault();
          void send({ body: retryStart, idempotencyKey });
        } else void submit(event);
      }} noValidate aria-busy={save.isPending}>
        <div className="trip-title flex gap-3 items-start wrap-anywhere">
          <Icon name="route" size={24} />
          <div>
            <h3>{finishing?.name ?? displayCarName(car.name)}</h3>
            <p className="maintenance-meta">{finishing
              ? t("TripsSheet.initialReadingFormatOdometerKmCheckYourOdometerAndAdd", { formatOdometerKm: formatOdometerKm(finishing.startOdometerKm) })
              : t("TripsSheet.newExpensesForThisCarDuringYourTrip")}</p>
          </div>
        </div>
        <fieldset className="form-group maintenance-fields" disabled={save.isPending || !!retryStart}>
          {!finishing && <MaintenanceInput label={t("TripsSheet.tripName")} registration={register("name")}
            error={errors.name?.message} placeholder={t("TripsSheet.moscowToKazan")} />}
          <DistanceInput label={finishing ? t("TripsSheet.finalReadingKm") : t("TripsSheet.startingReadingKm")} control={control} name="odometerKm"
            inputMode="numeric" placeholder={t("TripsSheet.odometerReading")} error={errors.odometerKm?.message} />
          {!finishing && <MaintenanceInput label={ledgerLabel(t("TripsSheet.budget2"))} registration={register("budget")}
            inputMode="decimal" placeholder={t("TripsSheet.optional")} error={errors.budget?.message} />}
        </fieldset>
        {finishing && (
          <div className="trip-line wrap-anywhere flex items-center justify-between flex-wrap gap-x-2 gap-y-1 min-w-0 tnum" role="status">
            <span>{t("TripsSheet.thisTrip")}</span>
            <strong>{finishKm !== null && finishKm >= currentKm ? formatOdometerKm(finishKm - finishing.startOdometerKm) : "—"}</strong>
          </div>
        )}
        <p className="maintenance-meta">{t("TripsSheet.theNewReadingWillBeSavedToThe")}</p>
      </form>
      {discardDialog}
    </Sheet>
  );
}

export default function TripsSheet({ car, archived, offline, onClose, onAddExpense, onEditExpense }: Props) {
  const { readOnly, canWriteNonFuel, canChangeRecord } = useGarageAccess();
  const trips = useTripsQuery(false);
  const [view, setView] = useState<View>({ kind: "list" });
  const active = trips.data?.items.find((trip) => !trip.endDate);
  const requested = "id" in view ? trips.data?.items.find((item) => item.id === view.id) : undefined;
  const selected = requested?.endDate && (view.kind === "summary" || view.kind === "finish") ? requested : undefined;
  const writable = canWriteNonFuel && !archived;
  const canFinish = !!active && writable && canChangeRecord(active.createdBy);
  const disconnected = offline || trips.isPaused;
  const disabled = disconnected || !trips.data || trips.isError;
  const back = () => setView({ kind: "list" });
  const select = (id: number) => setView({ kind: "summary", id });
  const retry = () => void trips.refetch();

  if (view.kind === "split" && requested) {
    return <TripSplitSheet key={requested.id} trip={requested} writable={writable && canChangeRecord(requested.createdBy)} offline={disconnected}
      onClose={() => requested.endDate ? select(requested.id) : back()} />;
  }

  const finishing = view.kind === "finish" && canFinish && active.id === view.id ? active : undefined;
  if (writable && (finishing || view.kind === "start" && !active && trips.data)) {
    return <TripForm key={finishing?.id ?? "start"} car={car} finishing={finishing} offline={disconnected} disabled={disabled}
      error={trips.error} fetching={trips.isFetching} onRetry={retry} onBack={back}
      onSaved={(trip) => trip.endDate ? select(trip.id) : back()} />;
  }

  const trip = selected ?? active;
  return (
    <Sheet key={selected?.id ?? (active ? "active" : "list")} open formLayout focusOnOpen focusableBody
      title={selected ? t("TripsSheet.summary") : active ? t("TripsSheet.onTheRoad") : t("TripsSheet.trips")}
      onClose={selected ? back : onClose}
      leftAction={<button className="sheet-nav-btn left" type="button" onClick={onClose}>{t("TripsSheet.close")}</button>}
      rightAction={selected && <button className="sheet-nav-btn right" type="button" onClick={back}>{t("TripsSheet.backToList")}</button>}
      bottomAction={active && !selected && !archived && !readOnly && (
        <div className="trip-actions flex items-center justify-between flex-wrap gap-x-2 gap-y-1 min-w-0">
          <button type="button" className="sheet-primary-btn" disabled={disabled} onClick={onAddExpense}>{writable ? t("TripsSheet.addExpense") : t("MoneyData.fuel")}</button>
          {canFinish && <button type="button" className="maintenance-action" disabled={disabled}
            onClick={() => setView({ kind: "finish", id: active.id })}>{t("TripsSheet.finishTrip")}</button>}
        </div>
      )}>
      <div className="trip-sheet-content">
        {view.kind === "finish" && selected && <p role="alert">{t("R5Service.tripFinishedElsewhere")}</p>}
        <TripQueryNotice offline={disconnected} offlineText={t("TripsSheet.connectToUpdateTrips")}
          error={trips.error} fetching={trips.isFetching} onRetry={retry} />
        {trips.isLoading && !disconnected && <p className="maintenance-meta" role="status">{t("TripsSheet.loadingTrips")}</p>}
        {trip && <TripSummary key={trip.id} trip={trip} writable={writable} onEdit={onEditExpense}
          onSplit={() => setView({ kind: "split", id: trip.id })} />}
        {!selected && active && writable && !canFinish && (
          <p className="maintenance-meta">{t("TripsSheet.onlyTheTripCreatorOrCarOwnerCan")}</p>
        )}
        {!writable && <p className="maintenance-meta">{t("TripsSheet.tripsAreReadOnly")}</p>}
        {trips.data && !trip && (
          <section className="trip-intro section-block">
            <div className="trip-title flex gap-3 items-start wrap-anywhere">
              <Icon name="route" size={24} />
              <div>
                <h3>{displayCarName(car.name)}</h3>
                <p className="maintenance-meta">{t("TripsSheet.noActiveTrip")}</p>
              </div>
            </div>
            {writable && <button className="sheet-primary-btn trip-primary-action" type="button" disabled={disabled || trips.isFetching}
              onClick={() => setView({ kind: "start" })}>{t("TripsSheet.startTrip")}</button>}
          </section>
        )}
        {trips.data && !selected && <TripHistory items={trips.data.items.filter((item) => item.endDate)} onSelect={select} />}
      </div>
    </Sheet>
  );
}
