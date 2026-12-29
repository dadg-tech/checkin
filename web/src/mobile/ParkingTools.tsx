import { useEffect, useId, useState, type SubmitEvent } from "react";
import type { ParkingCityCode, ParkingSession, StartParkingRequest } from "@shared/types";
import { useMobile } from "./context.ts";
import { CityField, GeoButton, PhotoButton, durations, type Car, type Coordinates, type ParkingMutation } from "../features/parking/ParkingControls.tsx";
import { ParkingSmsSection } from "../features/parking/ParkingSmsSection.tsx";
import { useSavedPlaces } from "../features/places/useSavedPlaces.ts";
import { t } from "../lib/i18n.ts";
import { kopecksToInputString, ledgerLabel, parseRublesToKopecks } from "../lib/money.ts";
import { buildParkingMapLinks, formatParkingCountdown, formatParkingElapsed } from "../lib/parking-sms.ts";
import { useParkingClock } from "../lib/use-parking-clock.ts";
import { SaveParkingPlace } from "./SaveParkingPlace.tsx";

function parkingTime(active: ParkingSession, now: number) {
  if (!active.expiresAt) {
    const elapsed = formatParkingElapsed(active.startedAt, now);
    return { label: t("ParkingTools.parkedElapsed", { elapsed: elapsed }), urgent: false };
  }
  const timer = formatParkingCountdown(active.expiresAt, now);
  return {
    label: timer.isExpired ? t("ParkingTools.timeIsUp") : t("ParkingSheet.labelLeft", { label: timer.label }),
    urgent: timer.isWarning,
  };
}

export function MobileParkingClock({ session }: { session: ParkingSession }) {
  const { label, urgent } = parkingTime(session, useParkingClock());
  return <strong className="road-time" data-parking-clock="" data-urgent={urgent ? "" : undefined} aria-live="off">{label}</strong>;
}

function StartOptions({ duration, setDuration, setNote, disabled, point, setPoint, file, setFile, city, setCity, zone, setZone, rate, setRate, rateInvalid, rateErrorId }: {
  duration: string;
  setDuration: (minutes: string) => void;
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
  rateInvalid: boolean;
  rateErrorId?: string;
}) {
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
  return <details className="parking-sheet">
    <summary tabIndex={0}>{t("ParkingTools.moreParkingOptions")}</summary>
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
        <img className="parking-thumb" src={preview} alt={t("ParkingSheet.parkingSpotPhoto")} />
        <button type="button" onClick={() => setFile(null)}>{t("ParkingSheet.removePhoto")}</button>
      </div>}
      <div className="parking-actions" role="group" aria-label={t("ParkingSheet.parkingSpotSuggestions")}>
        {[t("ParkingSheet.level1"), t("ParkingSheet.level2"), t("ParkingSheet.byTheElevator"), t("ParkingSheet.byTheEntrance")].map(chip =>
          <button type="button" key={chip} onClick={() => setNote(note => [note.trim(), chip].filter(Boolean).join(", ").slice(0, 120))}>{chip}</button>)}
      </div>
      <div className="parking-actions" role="group" aria-label={t("ParkingSheet.parkingDuration")}>
        {durations.map(([minutes, label]) => <button type="button" key={minutes} aria-pressed={Number(duration) === minutes}
          onClick={() => setDuration(minutes ? String(minutes) : "")}>{label}</button>)}
      </div>
      <small>{t("ParkingSheet.telegramReminder10MinutesBeforeExpiry")}</small>
      <CityField city={city} onChange={setCity} />
      <div className="parking-fields-pair">
        <label>{t("ParkingSheet.zone")}<input name="zone" maxLength={32} placeholder="1001" value={zone} onChange={event => setZone(event.currentTarget.value)} /></label>
        <label>{ledgerLabel(t("ParkingSheet.rateH"))}
          <input name="rate" inputMode="decimal" value={rate} aria-invalid={rateInvalid || undefined} aria-describedby={rateErrorId}
            onChange={event => setRate(event.currentTarget.value)} />
        </label>
      </div>
      <div className="parking-actions" role="group" aria-label={ledgerLabel(t("ParkingSheet.hourlyRatesInRubles"))}>
        {[50, 60, 150, 380, 450].map(value => <button key={value} type="button" aria-pressed={rate === String(value)}
          onClick={() => setRate(String(value))}>{value} {ledgerLabel(t("ParkingSheet.h"))}</button>)}
      </div>
    </div>
  </details>;
}

export function MobileParkingStart({ mutation, writable, onStarted }: {
  mutation: ParkingMutation;
  writable: boolean;
  onStarted: () => void;
}) {
  const { user, car, notify } = useMobile();
  const { places } = useSavedPlaces(user.id, car.id, car.name, () => notify(t("SavedPlaces.storageError")));
  const savedParking = places.filter(place => place.category === "parking");
  const [point, setPoint] = useState<Coordinates | null>(null);
  const [file, setFile] = useState<File | null>(null);
  const [note, setNote] = useState("");
  const [duration, setDuration] = useState("");
  const [city, setCity] = useState<ParkingCityCode>("");
  const [zone, setZone] = useState("");
  const [rate, setRate] = useState("");
  const [error, setError] = useState("");
  const errorId = useId();
  const disabled = !writable || mutation.isPending;
  const updateRate = (value: string) => {
    setRate(value);
    if (error) setError("");
  };
  function applySavedParking(place: (typeof savedParking)[number]) {
    setPoint({ latitude: place.latitude, longitude: place.longitude });
    setNote(place.name);
    setCity(place.parking?.cityCode ?? "");
    setZone(place.parking?.zoneCode ?? "");
    setRate(place.parking?.hourlyRateKopecks == null ? "" : kopecksToInputString(place.parking.hourlyRateKopecks));
  }
  function submit(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault();
    if (disabled) return;
    const trimmedRate = rate.trim();
    const hourlyRateKopecks = trimmedRate ? parseRublesToKopecks(trimmedRate) : null;
    if (trimmedRate && (hourlyRateKopecks === null || hourlyRateKopecks > 10_000_000)) {
      setError(ledgerLabel(t("ParkingSheet.enterAnHourlyRateFrom001To")));
      return;
    }
    setError("");
    const body: StartParkingRequest = {
      ...point, spotNote: note.trim(), cityCode: city, zoneCode: zone.trim(),
      durationMinutes: duration ? Number(duration) : null, hourlyRateKopecks,
    };
    mutation.mutate({ kind: "start", body, file }, { onSuccess: onStarted });
  }
  return <form id="parking-start" onSubmit={submit}>
    <fieldset className="home-form" disabled={disabled}>
      {savedParking.length > 0 && <div className="parking-actions" role="group" aria-label={t("SavedPlaces.useSavedParking")}>
        <span>{t("SavedPlaces.useSavedParking")}</span>
        {savedParking.map(place => <button type="button" key={place.id} onClick={() => applySavedParking(place)}>{place.name}</button>)}
      </div>}
      <label>{t("ParkingTools.whereIsTheCar")}
        <input className="input" name="place" maxLength={120} placeholder={t("ParkingTools.streetLevelOrSpotNumber")}
          value={note} onChange={event => setNote(event.currentTarget.value)} />
      </label>
      <label>{t("ParkingTools.timerMin")}
        <input className="input" name="minutes" type="number" inputMode="numeric" min={5} max={1440} placeholder={t("ParkingTools.noTimer")}
          value={duration} onChange={event => setDuration(event.currentTarget.value)} />
      </label>
      {error && <p id={errorId} role="alert">{error}</p>}
      <button className="btn-primary" type="submit">{mutation.isPending ? t("ParkingSheet.saving") : t("ParkingTools.iParked")}</button>
      <StartOptions duration={duration} setDuration={setDuration} setNote={setNote} disabled={disabled} point={point} setPoint={setPoint}
        file={file} setFile={setFile} city={city} setCity={setCity} zone={zone} setZone={setZone} rate={rate} setRate={updateRate}
        rateInvalid={!!error} rateErrorId={error ? errorId : undefined} />
    </fieldset>
  </form>;
}

function ParkingSharing({ session, car, mapUrl }: { session: ParkingSession; car: Car; mapUrl?: string }) {
  const timer = parkingTime(session, useParkingClock());
  return <ParkingSmsSection active={session} car={car} mapUrl={mapUrl} timer={timer.label} />;
}

export function ActiveParkingTools({ session, car, canEdit, canSavePlace, mutation, onPhoto, onFinishLater }: {
  session: ParkingSession;
  car: Car;
  canEdit: boolean;
  canSavePlace: boolean;
  mutation: ParkingMutation;
  onPhoto: (url: string) => void;
  onFinishLater: () => void;
}) {
  const [open, setOpen] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const [photoRevision, setPhotoRevision] = useState(0);
  const busy = mutation.isPending;
  const maps = session.latitude !== null && session.longitude !== null ? buildParkingMapLinks(session.latitude, session.longitude) : null;
  const photoUrl = session.photoUrl && `${session.photoUrl}?v=${encodeURIComponent(session.updatedAt)}-${photoRevision}`;
  return <details className="parking-sheet" onToggle={event => setOpen(event.currentTarget.open)}>
    <summary tabIndex={0}>{t("ParkingTools.parkingSpotPhotoAndPayment")}</summary>
    <div className="parking-layout" aria-busy={busy}>
      <section className="parking-card">
        <h3>{t("ParkingSheet.parkingSpot")}</h3>
        {note !== null && canEdit ? <form className="parking-layout" onSubmit={event => {
          event.preventDefault();
          if (!busy) mutation.mutate({ kind: "update", id: session.id, body: { spotNote: note } }, { onSuccess: () => setNote(null) });
        }}>
          <label>{t("ParkingSheet.note")}<input value={note} maxLength={120} disabled={busy} onChange={event => setNote(event.currentTarget.value)} /></label>
          <div className="parking-actions">
            <button type="submit" disabled={busy}>{t("ParkingSheet.saveSpot")}</button>
            <button type="button" disabled={busy} onClick={() => setNote(null)}>{t("ParkingSheet.cancel")}</button>
          </div>
        </form> : <div className="parking-inline">
          {session.spotNote && <strong>{session.spotNote}</strong>}
          {session.zoneCode && <small>{t("ParkingSheet.zone")} {session.zoneCode}</small>}
          {canEdit && <button type="button" disabled={busy} onClick={() => setNote(session.spotNote)}>
            {session.spotNote ? t("ParkingSheet.editSpot") : t("ParkingSheet.addSpot")}
          </button>}
        </div>}
        {photoUrl && <button type="button" className="parking-photo" onClick={() => onPhoto(photoUrl)} aria-label={t("ParkingSheet.viewParkingSpotPhoto")}>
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
