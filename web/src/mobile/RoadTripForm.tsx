import { useId, useRef, useState, type SubmitEvent } from "react";
import type { StartTripRequest, Trip } from "@shared/types";
import { ReadingInput } from "../components/ReadingInput.tsx";
import { getErrorMessage, isRetryableWriteError } from "../lib/api.ts";
import { displayCarName } from "../lib/car-name.ts";
import { generateIdempotencyKey } from "../lib/draft.ts";
import { useGarageAccess } from "../lib/garage-access.tsx";
import { t } from "../lib/i18n.ts";
import { distanceLabel, formatOdometerKm, ledgerLabel, parseOdometerKm, parseRublesToKopecks } from "../lib/money.ts";
import { useSaveTripMutation, useTripsQuery } from "../lib/queries.ts";
import { regional } from "../lib/regional.ts";
import { useDiscardChanges } from "../ui/useDiscardChanges.tsx";
import { useMobile } from "./context.ts";
import { MobileSheet } from "./ui.tsx";

const ROUTE_LIMIT = 72;
const ODOMETER_MAX = 9_999_999;

type Field = "route" | "budget" | "km";

export function RoadTripForm({ trip, offline, blocked, onRetry, onClose, onSaved, onOpenSaved }: {
  trip?: Trip;
  offline: boolean;
  blocked?: string;
  onRetry?: () => void;
  onClose: () => void;
  onSaved: (saved: Trip) => void;
  onOpenSaved?: () => void;
}) {
  const { car } = useMobile();
  const save = useSaveTripMutation();
  const attemptKey = useRef<string | null>(null);
  const submitting = useRef(false);
  const [retryStart, setRetryStart] = useState<StartTripRequest | null>(null);
  const [fieldError, setFieldError] = useState<{ field: Field; message: string }>();
  const [confirmZero, setConfirmZero] = useState(false);
  const [route, setRoute] = useState("");
  const [budget, setBudget] = useState("");
  const [odometer, setOdometer] = useState<string>();
  const errorId = useId();
  const kmMin = Math.max(1, car.odometerKm, trip ? trip.startOdometerKm + trip.distanceKm : 0);
  const initialKm = car.odometerKm > 0 || trip ? String(kmMin) : "";
  const kmReading = odometer ?? initialKm;
  const dirty = kmReading !== initialKm || (!trip && (route.trim() !== "" || budget.trim() !== ""));
  const { requestClose, discardDialog } = useDiscardChanges({ dirty, busy: save.isPending, onClose });
  const title = trip ? t("RoadTripForm.finishTrip") : t("RoadTripForm.newTrip");

  async function submit(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault();
    if (submitting.current || trip?.endDate || offline || (blocked && !retryStart)) return;
    const form = event.currentTarget;
    const field = (name: Field) => form.elements.namedItem(name) as HTMLInputElement;
    function invalid(name: Field, message: string) {
      save.reset();
      setFieldError({ field: name, message });
      field(name).focus();
    }
    function readBody() {
      const name = trip?.name ?? field("route").value.trim();
      if (!trip && (!name || name.length > ROUTE_LIMIT)) {
        return invalid("route", t("RoadTripForm.enterARouteUpTo72Characters"));
      }
      const budget = trip ? "" : field("budget").value.trim();
      const budgetKopecks = budget ? parseRublesToKopecks(budget) : undefined;
      if (budgetKopecks === null) return invalid("budget", ledgerLabel(t("trips.enter001To100000000With")));
      const odometerKm = parseOdometerKm(kmReading);
      if (odometerKm === null || odometerKm < kmMin) {
        const range = `${formatOdometerKm(kmMin)} — ${formatOdometerKm(ODOMETER_MAX)}`;
        return invalid("km", t("RoadTripForm.enterAnOdometerReadingBetweenRange", { range: range }));
      }
      return { name, budgetKopecks, odometerKm, utcOffsetMinutes: -new Date().getTimezoneOffset() };
    }
    const body = retryStart ?? readBody();
    if (!body) return;
    setFieldError(undefined);
    if (trip && body.odometerKm === trip.startOdometerKm && !confirmZero) {
      setConfirmZero(true);
      return;
    }
    submitting.current = true;
    try {
      onSaved(await save.mutateAsync(trip
        ? { id: trip.id, body: { odometerKm: body.odometerKm, utcOffsetMinutes: body.utcOffsetMinutes } }
        : { body, idempotencyKey: (attemptKey.current ??= generateIdempotencyKey()) }));
    } catch (error) {
      // Replay the exact attempt if the server may have already created the trip.
      if (!trip) setRetryStart(isRetryableWriteError(error) ? body : null);
    } finally {
      submitting.current = false;
    }
  }

  if (trip?.endDate && !save.isPending && !save.isSuccess) return <MobileSheet title={title} sub={trip.name} onClose={onClose}>
    <div className="home-form">
      <p role="alert">{t("R5Service.tripFinishedElsewhere")}</p>
      {trip.endOdometerKm != null && <p>{t("RoadTripDetails.odometer")} {formatOdometerKm(trip.endOdometerKm)}</p>}
      {onOpenSaved && <button type="button" className="btn-primary" onClick={onOpenSaved}>{t("R5Service.showTrip")}</button>}
    </div>
  </MobileSheet>;

  const hints = (name: Field) => ({
    "aria-describedby": fieldError?.field === name ? errorId : undefined,
    "aria-invalid": fieldError?.field === name || undefined,
  });
  const clearError = (name: Field) => { if (fieldError?.field === name) setFieldError(undefined); };
  const inputsLocked = save.isPending || !!retryStart || (!!blocked && !retryStart);
  const parsedFinishKm = trip ? parseOdometerKm(kmReading) : null;
  const finishDelta = trip && parsedFinishKm != null && parsedFinishKm >= trip.startOdometerKm
    ? parsedFinishKm - trip.startOdometerKm : null;
  return <MobileSheet className="road-trip-form-sheet" title={title} sub={trip?.name} onClose={requestClose} busy={save.isPending}>
    <form className="home-form trip-form" id={trip ? "mileage" : "trip-form"} data-trip-form noValidate onSubmit={submit}>
      {trip ? <p>{t("RoadTripForm.atTheStartFormatOdometerKmTravelledFormatOdometerKm2", { formatOdometerKm: formatOdometerKm(trip.startOdometerKm), formatOdometerKm2: formatOdometerKm(finishDelta ?? trip.distanceKm) })}</p> : <>
        <label>{t("RoadTripForm.route")}
          <input className="input" id="trip-route" name="route" required maxLength={ROUTE_LIMIT}
            placeholder={t("RoadTripForm.moscowKazan")} autoComplete="off" disabled={inputsLocked}
            value={route} onChange={event => { setRoute(event.currentTarget.value); clearError("route"); }} {...hints("route")} />
        </label>
        <label><span>{ledgerLabel(t("RoadTripForm.budget"))} · {t("RoadTripForm.optional")}</span>
          <input className="input" name="budget" inputMode="decimal" autoComplete="off" placeholder={t("RoadTripForm.forExample12000")}
            disabled={inputsLocked} value={budget}
            onChange={event => { setBudget(event.currentTarget.value); clearError("budget"); }} {...hints("budget")} />
        </label>
      </>}
      <label>
        <span className="trip-odometer-label flex flex-wrap justify-between gap-x-2 gap-y-0.5 wrap-anywhere">
          <span>{distanceLabel(trip ? t("RoadTripForm.finalOdometerKm") : t("RoadTripForm.startingOdometerKm"))}</span>
          {!trip && <span>{displayCarName(car.name)}</span>}
        </span>
        <ReadingInput className="input" name="km" unit={regional.distance} groupKilometers autoComplete="off" required value={kmReading}
          onReading={value => { setConfirmZero(false); setOdometer(value); clearError("km"); }} disabled={inputsLocked} {...hints("km")} />
      </label>
      {!trip && <p>{t("RoadTripForm.selectThisTripWhenRecordingAnExpense")}</p>}
      {offline && <p role="status">{t("TripsSheet.connectToUpdateTrips")}</p>}
      {blocked && !retryStart && !save.isPending && <p role="alert">{blocked}</p>}
      {onRetry && !offline && !retryStart && <button className="btn-ghost" type="button" onClick={onRetry}>{t("TripsSheet.retry")}</button>}
      <p className="trip-form-error" id={errorId} role="alert">{fieldError?.message ?? (save.error ? getErrorMessage(save.error) : "")}</p>
      {retryStart && <p>{t("TripsSheet.startNotConfirmed")}</p>}
      {retryStart && !save.isPending && <button className="btn-ghost" type="button" onClick={() => { setRetryStart(null); attemptKey.current = null; }}>{t("PendingDrafts.edit")}</button>}
      {confirmZero && <p role="alert">{t("RoadTripForm.zeroDistance")}</p>}
      <button className="btn-primary" type="submit" disabled={save.isPending || offline || (!!blocked && !retryStart)}>
        {save.isPending ? t("TripsSheet.saving") : retryStart ? t("TripsSheet.retry") : confirmZero ? t("TripsSheet.confirmFinish") : trip ? title : t("RoadTripForm.startTrip")}
      </button>
    </form>
    {discardDialog}
  </MobileSheet>;
}

export function TripStart({ onClose }: { onClose: () => void }) {
  const { car, isArchived, isOnline, navigate, notify } = useMobile();
  const { canWriteNonFuel } = useGarageAccess();
  const query = useTripsQuery(true);
  if (!canWriteNonFuel || isArchived) {
    return <MobileSheet title={t("RoadTripForm.newTrip")} onClose={onClose}>
      <p className="mobile-empty">{t("TripsSheet.tripsAreReadOnly")}</p>
    </MobileSheet>;
  }
  const offline = !isOnline || query.isPaused;
  const blocked = query.data?.items.length
    ? t("RoadTripForm.finishTheCurrentTripFirst")
    : query.isError ? getErrorMessage(query.error)
      : !query.data && !offline ? t("TripsSheet.loadingTrips") : undefined;
  return <RoadTripForm key={car.id} offline={offline} blocked={blocked} onRetry={query.isError && !query.isFetching ? () => void query.refetch() : undefined}
    onClose={onClose} onSaved={() => {
    onClose();
    navigate("road");
    notify(t("RoadTripForm.tripStarted"));
  }} />;
}
