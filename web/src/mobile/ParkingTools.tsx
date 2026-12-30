import { ChoiceGroup } from "../ui/ChoiceGroup.tsx";
import { useEffect, useId, useLayoutEffect, useRef, useState, type SubmitEvent } from "react";
import type { ParkingCityCode, ParkingSession, StartParkingRequest } from "@shared/types";
import { useMobile } from "./context.ts";
import { CityField, GeoButton, PhotoButton, durations, type Car, type Coordinates, type ParkingMutation } from "../features/parking/ParkingControls.tsx";
import { ParkingSmsSection } from "../features/parking/ParkingSmsSection.tsx";
import { useSavedPlaces } from "../features/places/useSavedPlaces.ts";
import { locale, t } from "../lib/i18n.ts";
import { hasSavedPlacePoint } from "../lib/saved-places.ts";
import { kopecksToInputString, ledgerLabel, parseRublesToKopecks } from "../lib/money.ts";
import { buildParkingMapLinks, formatParkingCountdown, formatParkingElapsed } from "../lib/parking-sms.ts";
import { AnimatedClock } from "../ui/Number.tsx";
import { useParkingClock } from "../lib/use-parking-clock.ts";
import { SaveParkingPlace } from "./SaveParkingPlace.tsx";

function parkingTime(active: ParkingSession, now: number, showUnits = false) {
  if (!active.expiresAt) {
    const elapsed = formatParkingElapsed(active.startedAt, now);
    return { label: t("ParkingTools.parkedElapsed", { elapsed: elapsed }), urgent: false };
  }
  const timer = formatParkingCountdown(active.expiresAt, now);
  if (showUnits && !timer.isExpired) {
    const total = Math.ceil(timer.remainingMs / 1000);
    const minutes = Math.floor(total / 60);
    const seconds = total % 60;
    const label = minutes
      ? t("ParkingTools.minutesMinSecondsSecLeft", { minutes: minutes, seconds: seconds })
      : t("ParkingTools.secondsSecLeft", { seconds: seconds });
    return { label, urgent: timer.isWarning };
  }
  return {
    label: timer.isExpired ? t("ParkingTools.timeIsUp") : t("ParkingSheet.labelLeft", { label: timer.label }),
    urgent: timer.isWarning,
  };
}

export function MobileParkingClock({ session, showUnits }: { session: ParkingSession; showUnits?: boolean }) {
  const { label, urgent } = parkingTime(session, useParkingClock(), showUnits);
  return <strong className="road-time" data-parking-clock="" data-urgent={urgent ? "" : undefined} aria-live="off"><AnimatedClock label={label} /></strong>;
}

function StartOptions({ setNote, disabled, point, setPoint, file, setFile, city, setCity, zone, setZone, rate, setRate, rateError }: {
  setNote: (update: (note: string) => string) => void;
  disabled: boolean;
  point: Coordinates | null;
  setPoint: (point: Coordinates | null) => void;
  file: File | null;
  setFile: (file: File | null) => void;
  city: ParkingCityCode;
  setCity: (city: ParkingCityCode) => void;
  zone: string;
  setZone: (zone: string) => void;
  rate: string;
  setRate: (rate: string) => void;
  rateError: string;
}) {
  const rateErrorId = useId();
  const [preview, setPreview] = useState("");
  useEffect(() => {
    if (!file) {
      setPreview("");
      return;
    }
    const url = URL.createObjectURL(file);
    setPreview(url);
    return () => URL.revokeObjectURL(url);
  }, [file]);
  const [optionsOpen, setOptionsOpen] = useState(false);
  return <details className="parking-sheet pt-3 pb-4" open={optionsOpen || !!rateError} onToggle={event => setOptionsOpen(event.currentTarget.open)}>
    <summary tabIndex={0}>{t("ParkingTools.photoCoordinatesAndRate")}</summary>
    <div className="parking-layout">
      <div className="parking-actions parking-actions-pair">
        <GeoButton disabled={disabled} onSave={setPoint} />
        <PhotoButton disabled={disabled} label={t("ParkingSheet.parkingSpotPhoto")} onPick={setFile} />
      </div>
      {point && <div className="parking-inline">
        <span className="tnum">{point.latitude.toFixed(5)}, {point.longitude.toFixed(5)}</span>
        <button type="button" onClick={() => setPoint(null)}>{t("ParkingSheet.removeLocation")}</button>
      </div>}
      {file && preview && <div className="parking-inline">
        <img className="parking-thumb w-[72px] h-[54px] object-cover rounded-(--radius-xs)" src={preview} alt={t("ParkingSheet.parkingSpotPhoto")} />
        <button type="button" onClick={() => setFile(null)}>{t("ParkingSheet.removePhoto")}</button>
      </div>}
      <div className="parking-actions" role="group" aria-label={t("ParkingSheet.parkingSpotSuggestions")}>
        {[t("ParkingSheet.level1"), t("ParkingSheet.level2"), t("ParkingSheet.byTheElevator"), t("ParkingSheet.byTheEntrance")].map(chip =>
          <button type="button" key={chip} onClick={() => setNote(note => {
            const parts = note.split(",").map(part => part.trim()).filter(Boolean);
            if (parts.includes(chip)) return note;
            return [...parts, chip].join(", ").slice(0, 120);
          })}>{chip}</button>)}
      </div>
      <small>{t("ParkingSheet.timerReminder")}</small>
      <CityField city={city} onChange={setCity} />
      <div className="parking-fields-pair">
        <label>{t("ParkingSheet.zone")}<input name="zone" maxLength={32} placeholder="1001" value={zone} onChange={event => setZone(event.currentTarget.value)} /></label>
        <label>{ledgerLabel(t("ParkingSheet.rateH"))}
          <input name="rate" inputMode="decimal" value={rate} aria-invalid={!!rateError || undefined} aria-describedby={rateError ? rateErrorId : undefined}
            onChange={event => setRate(event.currentTarget.value)} />
        </label>
      </div>
      {rateError && <div className="sheet-error-box" id={rateErrorId} role="alert">{rateError}</div>}
      <ChoiceGroup className="parking-actions" label={ledgerLabel(t("ParkingSheet.hourlyRatesInRubles"))}
        choices={[50, 60, 150, 380, 450].map(String)} value={rate} onChange={setRate}>
        {value => <>{value} {ledgerLabel(t("ParkingSheet.h"))}</>}
      </ChoiceGroup>
    </div>
  </details>;
}

function ParkingEndPreview({ minutes }: { minutes: number }) {
  const now = useParkingClock();
  const end = new Date(now + minutes * 60_000);
  const nextDay = end.toDateString() !== new Date(now).toDateString();
  return <p className="parking-preview tnum" role="status">
    {t("ParkingTools.timerEndsAt")}{" "}
    <time dateTime={end.toISOString()}>{end.toLocaleTimeString(locale, { hour: "2-digit", minute: "2-digit" })}</time>
    {nextDay && <> · {end.toLocaleDateString(locale, { day: "numeric", month: "short" })}</>}
  </p>;
}

export function MobileParkingStart({ mutation, writable, onStarted, onDirtyChange }: {
  mutation: ParkingMutation;
  writable: boolean;
  onStarted: () => void;
  onDirtyChange: (dirty: boolean) => void;
}) {
  const { user, car, notify } = useMobile();
  const { places } = useSavedPlaces(user.id, car.id, car.name, () => notify(t("SavedPlaces.storageError")));
  const savedParking = places.filter(place => place.category === "parking");
  const [point, setPoint] = useState<Coordinates | null>(null);
  const [file, setFile] = useState<File | null>(null);
  const [note, setNote] = useState("");
  const [duration, setDuration] = useState("");
  const [customTime, setCustomTime] = useState(false);
  function chooseDuration(next: string) {
    setCustomTime(false);
    setDuration(next);
  }
  const minutes = Number(duration);
  const extraDurations = durations.filter(([value]) => value > 60).map(([value]) => value);
  const extraDurationValue = extraDurations.find(value => value === minutes) ?? null;
  const [city, setCity] = useState<ParkingCityCode>("");
  const [zone, setZone] = useState("");
  const [rate, setRate] = useState("");
  const [error, setError] = useState("");
  const dirty = Boolean(point || file || note.trim() || duration || city || zone.trim() || rate.trim());
  useEffect(() => { onDirtyChange(dirty); }, [dirty, onDirtyChange]);
  const disabled = !writable || mutation.isPending;
  const updateRate = (value: string) => {
    setRate(value);
    if (error) setError("");
  };
  function applySavedParking(place: (typeof savedParking)[number]) {
    setPoint(hasSavedPlacePoint(place) ? { latitude: place.latitude, longitude: place.longitude } : null);
    setNote(place.name);
    setCity(place.parking?.cityCode ?? "");
    setZone(place.parking?.zoneCode ?? "");
    updateRate(place.parking?.hourlyRateKopecks == null ? "" : kopecksToInputString(place.parking.hourlyRateKopecks));
  }
  function submit(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault();
    if (disabled) return;
    const trimmedRate = rate.trim();
    const hourlyRateKopecks = trimmedRate ? parseRublesToKopecks(trimmedRate) : null;
    if (trimmedRate && (hourlyRateKopecks === null || hourlyRateKopecks > 10_000_000)) {
      setError(ledgerLabel(t("ParkingSheet.enterAnHourlyRateFrom001To")));
      const input = event.currentTarget.querySelector<HTMLInputElement>('input[name="rate"]');
      requestAnimationFrame(() => {
        input?.focus({ preventScroll: true });
        input?.scrollIntoView({ block: "center" });
      });
      return;
    }
    setError("");
    const body: StartParkingRequest = {
      ...point, spotNote: note.trim(), cityCode: city, zoneCode: zone.trim(),
      durationMinutes: duration ? minutes : null, hourlyRateKopecks,
    };
    mutation.mutate({ kind: "start", body, file }, { onSuccess: onStarted });
  }
  return <form id="parking-start" onSubmit={submit}>
    <fieldset className="home-form m-0 min-w-0 border-none p-0" disabled={disabled}>
      {savedParking.length > 0 && <div className="parking-actions" role="group" aria-label={t("SavedPlaces.useSavedParking")}>
        <span>{t("SavedPlaces.useSavedParking")}</span>
        {savedParking.map(place => <button type="button" key={place.id} onClick={() => applySavedParking(place)}>{place.name}</button>)}
      </div>}
      <label>{t("ParkingTools.whereIsTheCar")}
        <input className="input" name="place" maxLength={120} placeholder={t("ParkingTools.streetLevelOrSpotNumber")}
          value={note} onChange={event => setNote(event.currentTarget.value)} />
      </label>
      <ChoiceGroup<number> className="parking-actions parking-presets mt-3" label={t("ParkingSheet.parkingDuration")}
        choices={[0, 15, 30, 60]} value={customTime ? null : minutes}
        onChange={value => chooseDuration(value ? String(value) : "")}>
        {value => value ? t("ParkingTools.valueMin", { value }) : t("ParkingTools.noTimer")}
      </ChoiceGroup>
      {customTime && <>
        <ChoiceGroup<number> className="parking-actions parking-presets" label={t("ParkingTools.customDuration")}
          choices={extraDurations} value={extraDurationValue}
          onChange={value => setDuration(String(value))}>
          {value => durations.find(([minutes]) => minutes === value)?.[1]}
        </ChoiceGroup>
        <label>{t("ParkingTools.timerMin")}
          <input className="input" name="minutes" type="number" inputMode="numeric" min={5} max={1440} required
            autoFocus onFocus={event => event.currentTarget.select()}
            value={duration} onChange={event => setDuration(event.currentTarget.value)} />
        </label>
      </>}
      <div className="parking-timer-options flex min-h-tap flex-wrap items-center justify-between gap-2">
        {!customTime && <button type="button" className="mobile-text-button" onClick={() => setCustomTime(true)}>
          {t("ParkingTools.customDuration")}
        </button>}
        {Number.isInteger(minutes) && minutes >= 5 && minutes <= 1440 && <ParkingEndPreview minutes={minutes} />}
      </div>
      <button className="btn-primary" type="submit">{mutation.isPending ? t("ParkingSheet.saving") : t("ParkingTools.iParked")}</button>
      <StartOptions setNote={setNote} disabled={disabled} point={point} setPoint={setPoint}
        file={file} setFile={setFile} city={city} setCity={setCity} zone={zone} setZone={setZone} rate={rate} setRate={updateRate}
        rateError={error} />
    </fieldset>
  </form>;
}

function ParkingSharing({ session, car, mapUrl }: { session: ParkingSession; car: Car; mapUrl?: string }) {
  const timer = parkingTime(session, useParkingClock());
  return <ParkingSmsSection active={session} car={car} mapUrl={mapUrl} timer={timer.label} />;
}

export function ActiveParkingTools({ session, car, canEdit, canSavePlace, mutation, onPhoto, onSpotDraft, onFinishLater }: {
  session: ParkingSession;
  car: Car;
  canEdit: boolean;
  canSavePlace: boolean;
  mutation: ParkingMutation;
  onPhoto: (url: string) => void;
  onSpotDraft: (input: HTMLInputElement | null) => void;
  onFinishLater: () => void;
}) {
  const [open, setOpen] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const noteField = useRef<HTMLInputElement>(null);
  const dirty = note !== null && note !== session.spotNote;
  useLayoutEffect(() => {
    onSpotDraft(dirty ? noteField.current : null);
    return () => onSpotDraft(null);
  }, [dirty, onSpotDraft]);
  const [photoRevision, setPhotoRevision] = useState(0);
  const busy = mutation.isPending;
  const maps = session.latitude !== null && session.longitude !== null ? buildParkingMapLinks(session.latitude, session.longitude) : null;
  const photoUrl = session.photoUrl && `${session.photoUrl}?v=${encodeURIComponent(session.updatedAt)}-${photoRevision}`;
  return <details className="parking-sheet pt-3 pb-4" onToggle={event => setOpen(event.currentTarget.open)}>
    <summary tabIndex={0}>{t("ParkingTools.parkingSpotPhotoAndPayment")}</summary>
    <div className="parking-layout" aria-busy={busy}>
      <section className="parking-card">
        <h3>{t("ParkingSheet.parkingSpot")}</h3>
        {note !== null ? <form className="parking-layout" onSubmit={event => {
          event.preventDefault();
          if (canEdit && !busy) mutation.mutate({ kind: "update", id: session.id, body: { spotNote: note } }, { onSuccess: () => setNote(null) });
        }}>
          <label>{t("ParkingSheet.note")}<input ref={noteField} value={note} maxLength={120} disabled={busy} readOnly={!canEdit} onChange={event => setNote(event.currentTarget.value)} /></label>
          <div className="parking-actions">
            <button type="submit" disabled={busy || !canEdit}>{t("ParkingSheet.saveSpot")}</button>
            <button type="button" disabled={busy} onClick={() => setNote(null)}>{t("ParkingSheet.cancel")}</button>
          </div>
        </form> : <div className="parking-inline">
          {session.spotNote && <strong>{session.spotNote}</strong>}
          {session.zoneCode && <small>{t("ParkingSheet.zone")} {session.zoneCode}</small>}
          {canEdit && <button type="button" disabled={busy} onClick={() => setNote(session.spotNote)}>
            {session.spotNote ? t("ParkingSheet.editSpot") : t("ParkingSheet.addSpot")}
          </button>}
        </div>}
        {photoUrl && <button type="button" className="parking-photo max-w-full w-fit rounded-(--radius-sm) overflow-hidden" onClick={() => onPhoto(photoUrl)} aria-label={t("ParkingSheet.viewParkingSpotPhoto")}>
          <img src={photoUrl} alt={t("ParkingSheet.parkingSpotPhoto2")} />
        </button>}
        <div className="parking-actions">
          {maps && <>
            <a href={maps.yandex} target="_blank" rel="noreferrer">{t("ParkingSheet.yandexMaps")}</a>
            <a href={maps.twoGis} target="_blank" rel="noreferrer">{t("ParkingSheet.2gis")}</a>
          </>}
          {canEdit && !maps && <GeoButton disabled={busy} onSave={point => mutation.mutate({ kind: "update", id: session.id, body: point })} />}
          {canEdit && <PhotoButton disabled={busy} label={session.photoUrl ? t("ParkingSheet.replacePhoto") : t("ParkingSheet.parkingSpotPhoto")}
            onPick={file => mutation.mutate({ kind: "photo", id: session.id, file }, { onSuccess: () => setPhotoRevision(revision => revision + 1) })} />}
        </div>
        {canSavePlace && maps && <SaveParkingPlace session={session} />}
      </section>
      {canEdit && <section className="parking-card">
        <h3>{session.expiresAt ? t("ParkingSheet.extendTimer") : t("ParkingSheet.setTimer")}</h3>
        <div className="parking-actions">
          {durations.slice(1, session.expiresAt ? 3 : 4).map(([minutes, label]) => <button type="button" key={minutes} disabled={busy}
            onClick={() => mutation.mutate({ kind: "update", id: session.id,
              body: session.expiresAt ? { extendMinutes: minutes } : { durationMinutes: minutes } })}>
            {session.expiresAt && "+"}{label}
          </button>)}
        </div>
      </section>}
      {open && <ParkingSharing session={session} car={car} mapUrl={maps?.yandex} />}
      {canEdit && session.expenseId === null && <div className="parking-actions">
        <button type="submit" form="parking-end" value="expense-only" disabled={busy}>{t("ParkingTools.recordExpenseWithoutEnding")}</button>
        <button type="button" onClick={onFinishLater} disabled={busy}>{t("ParkingTools.finishAndRecordTheExpenseLater")}</button>
      </div>}
    </div>
  </details>;
}
