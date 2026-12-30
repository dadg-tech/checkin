import "../styles/records.css";
import "../styles/secondary.css";
import { useId, useRef, useState, type SubmitEvent } from "react";
import type { ParkingSession } from "@shared/types";
import "../components/ParkingSheet.css";
import type { ParkingMutation } from "../features/parking/ParkingControls.tsx";
import { ApiError, getErrorMessage } from "../lib/api.ts";
import { displayCarName } from "../lib/car-name.ts";
import { todayIso } from "../lib/date.ts";
import { deferredParking, loadDeferredParking, saveDeferredParking, type DeferredParking } from "../lib/deferred-parking.ts";
import { generateIdempotencyKey } from "../lib/draft.ts";
import { useGarageAccess } from "../lib/garage-access.tsx";
import { locale, t } from "../lib/i18n.ts";
import { formatWrappableKopecks as money, kopecksToInputString, ledgerLabel, parseRublesToKopecks } from "../lib/money.ts";
import { estimateParkingCostKopecks } from "../lib/parking-sms.ts";
import { useParkingMutation, useParkingQuery, useTripsQuery } from "../lib/queries.ts";
import { useMobile } from "./context.ts";
import { ActiveParkingTools, MobileParkingClock, MobileParkingStart } from "./ParkingTools.tsx";
import { MobileSheet } from "./ui.tsx";
import "./Parking.css";

function parkingDate(item: DeferredParking) {
  return new Date(item.endedAt).toLocaleString(locale, { dateStyle: "medium", timeStyle: "short" });
}

function ParkingExpense({ session, mutation, writable, expenseRecorded, onFinish, onSaved }: {
  session: ParkingSession | DeferredParking;
  mutation: ParkingMutation;
  writable: boolean;
  expenseRecorded?: boolean;
  onFinish?: () => void;
  onSaved: (amount: number, finish: boolean) => void;
}) {
  const { notify } = useMobile();
  const active = "expenseId" in session ? session : undefined;
  const pending = mutation.isPending;
  const trips = useTripsQuery(true);
  const activeTrip = trips.data?.items[0];
  const [selectedTrip, setSelectedTrip] = useState<number>();
  const [cost, setCost] = useState(() => {
    const estimate = "estimate" in session ? session.estimate
      : estimateParkingCostKopecks(session.startedAt, Date.now(), session.hourlyRateKopecks ?? 0);
    return estimate ? kopecksToInputString(estimate) : "";
  });
  const [error, setError] = useState("");
  const errorId = useId();
  const costInput = useRef<HTMLInputElement>(null);
  const attempt = useRef<{ signature: string; key: string; date: string } | null>(null);
  const recordedRef = useRef(false);
  const hasExpense = active?.expenseId != null || Boolean(expenseRecorded);
  const tripId = activeTrip && selectedTrip === activeTrip.id ? activeTrip.id : 0;
  const canSave = writable && !pending;
  const [confirmFree, setConfirmFree] = useState(false);

  function submit(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!canSave || hasExpense || recordedRef.current) return;
    const amountKopecks = parseRublesToKopecks(cost);
    if (amountKopecks === null) {
      setError(t("ParkingSheet.enterAnAmountAboveZero"));
      costInput.current?.focus();
      costInput.current?.select();
      return;
    }
    setError("");
    const submitter = event.nativeEvent.submitter;
    const finish = session.endedAt === null && !(submitter instanceof HTMLButtonElement && submitter.value === "expense-only");
    const signature = `${amountKopecks}:${finish}:${tripId}`;
    if (attempt.current?.signature !== signature) {
      const date = session.endedAt ? todayIso(new Date(session.endedAt)) : todayIso();
      attempt.current = { signature, key: generateIdempotencyKey(), date };
    }
    const { date, key } = attempt.current;
    mutation.mutate({ kind: "expense", id: session.id, body: { amountKopecks, finish, tripId, date }, key },
      { onSuccess: () => { recordedRef.current = true; onSaved(amountKopecks, finish); } });
  }
  return <form className="home-form" id="parking-end" onSubmit={submit} noValidate>
    {active && <>
      <MobileParkingClock session={active} />
      <p>{t("Parking.theCheckInTimerDoesNotControlPayment")}</p>
      {writable && <button className="btn-ghost" type="button" data-action="extend-parking" disabled={pending} onClick={() => mutation.mutate({
        kind: "update", id: session.id, body: active.expiresAt ? { extendMinutes: 60 } : { durationMinutes: 60 },
      }, { onSuccess: () => notify(t("Home.parkingExtended")) })}>{active.expiresAt ? t("Parking.extendTimerByAnHour") : t("Parking.setAOneHourTimer")}</button>}
    </>}
    {hasExpense ? <p className="parking-recorded justify-self-start px-3 py-2 rounded-(--radius-sm) text-(--success) bg-(--success-soft)">{t("ParkingSheet.expenseRecorded")}</p> : writable && <>
      <label>{ledgerLabel(t("Parking.expense"))}
        <input ref={costInput} className="input" name="cost" inputMode="decimal" required value={cost} disabled={pending}
          aria-invalid={!!error || undefined} aria-describedby={error ? errorId : undefined}
          onChange={event => { setCost(event.currentTarget.value); setConfirmFree(false); setError(""); }} />
      </label>
      {error && <p id={errorId} role="alert">{error}</p>}
      {activeTrip && <label className="parking-trip">
        <input type="checkbox" name="inTrip" checked={selectedTrip === activeTrip.id} disabled={pending}
          onChange={event => setSelectedTrip(event.currentTarget.checked ? activeTrip.id : undefined)} />
        {t("Parking.includeInTrip")}
      </label>}
      {trips.isError && <div>
        <p role="alert">{getErrorMessage(trips.error)}</p>
        <button type="button" className="btn-ghost" onClick={() => void trips.refetch()} disabled={trips.isFetching}>{t("ParkingSheet.retry")}</button>
      </div>}
      {!trips.data && trips.isLoading && <p role="status">{t("TripsSheet.loadingTrips")}</p>}
      <button type="submit" className="btn-primary" disabled={!canSave}>
        {pending ? t("ParkingSheet.saving") : session.endedAt ? t("ParkingSheet.saveExpense") : t("Parking.finishAndRecordExpense")}
      </button>
    </>}
    {writable && onFinish && <button type="button" className="btn-ghost" data-action="parking-free" disabled={pending} onClick={() => {
      if (!hasExpense && !confirmFree) { setConfirmFree(true); return; }
      setConfirmFree(false);
      onFinish();
    }}>
      {confirmFree ? t("FamilyAccessSection.confirm") : !active ? t("Parking.skipExpense") : !hasExpense ? t("Parking.iLeftWithoutAnExpense") : t("ParkingSheet.iLeft")}
    </button>}
  </form>;
}

export default function MobileParking({ onClose }: { onClose: () => void }) {
  const { car, user, isArchived, isOnline, notify } = useMobile();
  const { canChangeRecord, readOnly, editor, canWriteSavedPlaces } = useGarageAccess();
  const parking = useParkingQuery(car.id);
  const mutation = useParkingMutation();
  const [photo, setPhoto] = useState<{ id: number; url: string }>();
  const [deferred, setDeferred] = useState(() => loadDeferredParking(user.id, car.id));
  const [finished, setFinished] = useState<DeferredParking>();
  const [expenseRecordedId, setExpenseRecordedId] = useState<number | null>(null);
  const remember = (items: DeferredParking[]) => {
    setDeferred(items);
    if (!saveDeferredParking(user.id, car.id, items)) {
      notify(t("Parking.theBrowserCouldNotSaveTheParkingReminder"));
    }
  };
  const dismiss = () => {
    remember(deferred.filter(item => item.id !== finished?.id));
    setFinished(undefined);
  };
  const active = parking.data?.active;
  const session = finished ?? active;
  const viewing = !!photo && photo.id === active?.id;
  const forbidden = mutation.error instanceof ApiError && mutation.error.status === 403;
  const canSavePlace = canWriteSavedPlaces && !isArchived;
  const canStart = !readOnly && !isArchived && !forbidden;
  const ownsSession = finished ? !editor || finished.authorId === user.id : !!active && canChangeRecord(active.createdBy);
  const canEdit = canStart && ownsSession && isOnline;
  const close = () => {
    if (mutation.isPending) return;
    if (viewing) setPhoto(undefined);
    else if (finished) setFinished(undefined);
    else onClose();
  };
  const onFinish = (leaveOpen: boolean) => {
    if (!active || !canEdit || mutation.isPending) return;
    mutation.mutate({ kind: "finish", id: active.id }, { onSuccess: saved => {
      if (leaveOpen && saved.expenseId === null && saved.endedAt) {
        const item = deferredParking(saved, saved.endedAt);
        remember([item, ...deferred]);
        setFinished(item);
      } else {
        onClose();
        notify(saved.expenseId === null ? t("Parking.parkingEndedWithoutAnExpense")
          : t("Parking.parkingEnded"));
      }
    } });
  };
  const onExpenseSaved = (amount: number, finish: boolean) => {
    if (finished) dismiss();
    if (finish || finished) {
      onClose();
      notify(t("Parking.parkingEndedMoneyAddedToTheJournal", { money: money(amount) }));
    } else {
      if (active) setExpenseRecordedId(active.id);
      notify(t("ParkingSheet.expenseRecorded"));
    }
  };

  return <MobileSheet className="mobile-parking-sheet" title={viewing ? t("ParkingSheet.parkingSpotPhoto") : t("Parking.parking")}
    sub={viewing ? undefined : finished ? parkingDate(finished) : active ? active.spotNote || active.zoneCode || undefined : displayCarName(car.name)} onClose={close} busy={mutation.isPending}
    footer={viewing && <button type="button" className="btn-ghost wide" onClick={close}>{t("ParkingSheet.back")}</button>}>
    {viewing && <img className="parking-full-photo w-full max-h-[75dvh] object-contain" src={photo.url} alt={t("ParkingSheet.parkingSpotPhoto2")} />}
    <div className={viewing ? "mobile-parking-content" : "mobile-parking-content grid gap-3"} hidden={viewing}>
      {!isOnline && <p role="status">{t("Parking.youAreOffline")}</p>}
      {mutation.error && <p role="alert" className="sheet-error-box">
        {forbidden && editor && session ? t("ParkingSheet.onlyThePersonWhoCreatedThisEntryOr") : getErrorMessage(mutation.error)}
      </p>}
      {session && editor && !ownsSession && !readOnly && !isArchived && !forbidden &&
        <p>{t("ParkingSheet.onlyThePersonWhoCreatedThisEntryOr")}</p>}
      {!parking.data && (parking.isError ? <>
        <p role="alert">{getErrorMessage(parking.error)}</p>
        <button type="button" className="btn-ghost" disabled={parking.isFetching || !isOnline} onClick={() => void parking.refetch()}>{t("ParkingSheet.retry")}</button>
      </> : isOnline && <p role="status">{t("ParkingSheet.loadingParking")}</p>)}
      {!finished && canStart && deferred.map(item => <button type="button" key={item.id} className="btn-ghost" disabled={mutation.isPending}
        onClick={() => setFinished(item)}>{t("Parking.parkingExpense")} · {parkingDate(item)}</button>)}
      {session && <>
        {session.endedAt && <p>{t("ParkingSheet.parkingEndedRecordTheExpense")}</p>}
        <ParkingExpense key={session.id} session={session} mutation={mutation} writable={canEdit}
          expenseRecorded={!finished && active != null && expenseRecordedId === active.id}
          onFinish={finished ? dismiss : () => onFinish(false)} onSaved={onExpenseSaved} />
      </>}
      {active && !finished && <ActiveParkingTools key={active.id} session={active} car={car} canEdit={canEdit} canSavePlace={canSavePlace} mutation={mutation}
        onPhoto={url => setPhoto({ id: active.id, url })} onFinishLater={() => onFinish(true)} />}
      {parking.data && !session && (canStart ? <MobileParkingStart mutation={mutation} writable={isOnline} onStarted={onClose} />
        : <p>{t("ParkingSheet.noActiveParking")}</p>)}
    </div>
  </MobileSheet>;
}
