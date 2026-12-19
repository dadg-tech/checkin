import { ledgerLabel } from "../lib/money.ts";
import { t } from "../lib/i18n.ts";
import { useCallback, useEffect, useId, useRef, useState, type FormEvent } from "react";
import type { ParkingCityCode, ParkingSession, StartParkingRequest } from "@shared/types";
import { ApiError, getErrorMessage } from "../lib/api.ts";
import { writeClipboard } from "../lib/clipboard.ts";
import { generateIdempotencyKey } from "../lib/draft.ts";
import { useGarageAccess } from "../lib/garage-access.tsx";
import { kopecksToInputString, parseRublesToKopecks } from "../lib/money.ts";
import {
  buildMessengerShareText, buildParkingMapLinks, buildParkingSms, buildSmsHref, buildTelegramShareUrl,
  cleanSmsPhone, estimateParkingCostKopecks, formatParkingCountdown, formatParkingElapsed,
  parkingCities, type ParkingSmsAction,
} from "../lib/parking-sms.ts";
import { useParkingMutation, useParkingQuery } from "../lib/queries.ts";
import { getTelegramWebApp, syncTelegramBackButton } from "../lib/telegram.ts";
import { useParkingClock } from "../lib/use-parking-clock.ts";
import { DraggableSheet } from "./DraggableSheet.tsx";
import "./ParkingSheet.css";

type Coordinates = { latitude: number; longitude: number };
type ParkingMutation = ReturnType<typeof useParkingMutation>;
type Car = { id: number; name: string; plate: string };

const durations = [
  [0, t("ParkingSheet.noTimer")], [30, t("ParkingSheet.30Min")], [60, t("ParkingSheet.1H")], [120, t("ParkingSheet.2H")], [180, t("ParkingSheet.3H")], [240, t("ParkingSheet.4H")],
] as const;
const cityCodes: ParkingCityCode[] = ["msk", "spb", "kzn", ""];
const smsActions = [["start", t("ParkingSheet.pay")], ["extend", t("ParkingSheet.extend")], ["stop", t("ParkingSheet.stop")]] as const;
const photoLimit = 10 * 1024 * 1024;

function CityField({ city, onChange }: { city: ParkingCityCode; onChange: (city: ParkingCityCode) => void }) {
  return <label>{t("ParkingSheet.city")}
    <select value={city} onChange={event => {
      const value = cityCodes.find(code => code === event.currentTarget.value);
      if (value !== undefined) onChange(value);
    }}>
      {cityCodes.map(code => <option key={code} value={code}>{parkingCities[code].label}</option>)}
    </select>
  </label>;
}

function GeoButton({ disabled, onSave }: { disabled: boolean; onSave: (point: Coordinates) => void }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  function capture() {
    setError("");
    if (!navigator.geolocation) {
      setError(t("ParkingSheet.locationIsUnavailableInThisBrowser"));
      return;
    }
    setBusy(true);
    navigator.geolocation.getCurrentPosition(
      ({ coords: { latitude, longitude } }) => {
        setBusy(false);
        onSave({ latitude, longitude });
      },
      failure => {
        setBusy(false);
        setError(failure.code === 1
          ? t("ParkingSheet.allowLocationAccessInYourBrowserOrTelegram")
          : t("ParkingSheet.couldNotGetYourLocationTryAgain"));
      },
      { enableHighAccuracy: true, timeout: 12_000, maximumAge: 30_000 },
    );
  }
  return <div className="parking-capture">
    <button type="button" disabled={disabled || busy} onClick={capture}>{busy ? t("ParkingSheet.findingLocation") : t("ParkingSheet.location")}</button>
    {error && <small role="alert">{error}</small>}
  </div>;
}

function PhotoButton({ disabled, label, onPick }: { disabled: boolean; label: string; onPick: (file: File) => void }) {
  const input = useRef<HTMLInputElement>(null);
  const [error, setError] = useState("");
  return <div className="parking-capture">
    <button type="button" disabled={disabled} onClick={() => input.current?.click()}>{label}</button>
    <input ref={input} type="file" accept="image/*" capture="environment" hidden disabled={disabled} onChange={event => {
      const file = event.currentTarget.files?.[0];
      event.currentTarget.value = "";
      if (!file) return;
      if (file.size > photoLimit) {
        setError(t("ParkingSheet.chooseAPhotoUpTo10MiB"));
        return;
      }
      setError("");
      onPick(file);
    }} />
    {error && <small role="alert">{error}</small>}
  </div>;
}

function StartParking({ mutation, formId }: { mutation: ParkingMutation; formId: string }) {
  const [point, setPoint] = useState<Coordinates | null>(null);
  const [file, setFile] = useState<File | null>(null);
  const [preview, setPreview] = useState("");
  const [note, setNote] = useState("");
  const [duration, setDuration] = useState(0);
  const [city, setCity] = useState<ParkingCityCode>("");
  const [zone, setZone] = useState("");
  const [rate, setRate] = useState("");
  const [error, setError] = useState("");

  useEffect(() => {
    if (!file) return;
    const url = URL.createObjectURL(file);
    setPreview(url);
    return () => URL.revokeObjectURL(url);
  }, [file]);

  function submit(event: FormEvent) {
    event.preventDefault();
    if (mutation.isPending) return;
    const hourlyRateKopecks = parseRublesToKopecks(rate);
    if (rate.trim() && (hourlyRateKopecks === null || hourlyRateKopecks < 1 || hourlyRateKopecks > 10_000_000)) {
      setError(ledgerLabel(t("ParkingSheet.enterAnHourlyRateFrom001To")));
      return;
    }
    setError("");
    const body: StartParkingRequest = {
      ...point, spotNote: note, cityCode: city, zoneCode: zone,
      durationMinutes: duration || null, hourlyRateKopecks,
    };
    mutation.mutate({ kind: "start", body, file });
  }

  return <form id={formId} className="parking-layout" onSubmit={submit}>
    <fieldset className="parking-layout" disabled={mutation.isPending}>
      <div className="parking-actions parking-actions-pair">
        <GeoButton disabled={mutation.isPending} onSave={setPoint} />
        <PhotoButton disabled={mutation.isPending} label={t("ParkingSheet.parkingSpotPhoto")} onPick={setFile} />
      </div>
      {point && <div className="parking-inline">
        <span className="tnum">{point.latitude.toFixed(5)}, {point.longitude.toFixed(5)}</span>
        <button type="button" onClick={() => setPoint(null)}>{t("ParkingSheet.removeLocation")}</button>
      </div>}
      {file && preview && <div className="parking-inline">
        <img className="parking-thumb" src={preview} alt={t("ParkingSheet.parkingSpotPhoto")} />
        <button type="button" onClick={() => setFile(null)}>{t("ParkingSheet.removePhoto")}</button>
      </div>}
      <label>{t("ParkingSheet.parkingSpot")}
        <input value={note} maxLength={120} placeholder={t("ParkingSheet.level2SpaceB14")} onChange={event => setNote(event.target.value)} />
      </label>
      <div className="parking-actions" aria-label={t("ParkingSheet.parkingSpotSuggestions")} role="group">
        {[t("ParkingSheet.level1"), t("ParkingSheet.level2"), t("ParkingSheet.byTheElevator"), t("ParkingSheet.byTheEntrance")].map(chip => (
          <button type="button" key={chip} onClick={() => setNote(value => [value.trim(), chip].filter(Boolean).join(", ").slice(0, 120))}>{chip}</button>
        ))}
      </div>
      <section className="parking-card">
        <h3>{t("ParkingSheet.parkingTimer")}</h3>
        <div className="parking-actions" role="group" aria-label={t("ParkingSheet.parkingDuration")}>
          {durations.map(([minutes, label]) => (
            <button type="button" key={minutes} aria-pressed={duration === minutes} onClick={() => setDuration(minutes)}>{label}</button>
          ))}
        </div>
        <small>{t("ParkingSheet.telegramReminder10MinutesBeforeExpiry")}</small>
        <details>
          <summary>{t("ParkingSheet.cityZoneAndRate")}</summary>
          <div className="parking-layout">
            <CityField city={city} onChange={setCity} />
            <div className="parking-fields-pair">
              <label>{t("ParkingSheet.zone")}<input maxLength={32} placeholder="1001" value={zone} onChange={event => setZone(event.target.value)} /></label>
              <label>{ledgerLabel(t("ParkingSheet.rateH"))}<input inputMode="decimal" value={rate} onChange={event => setRate(event.target.value)} /></label>
            </div>
            <div className="parking-actions" role="group" aria-label={ledgerLabel(t("ParkingSheet.hourlyRatesInRubles"))}>
              {[50, 60, 150, 380, 450].map(value => <button key={value} type="button" aria-pressed={rate === String(value)}
                onClick={() => setRate(String(value))}>{value} {ledgerLabel(t("ParkingSheet.h"))}</button>)}
            </div>
          </div>
        </details>
      </section>
      {error && <p className="sheet-error-box" role="alert">{error}</p>}
    </fieldset>
  </form>;
}

function ParkingSms({ active, car, mapUrl, timer }: { active: ParkingSession; car: Car; mapUrl?: string; timer: string }) {
  const [city, setCity] = useState(active.cityCode);
  const [zone, setZone] = useState(active.zoneCode);
  const [plate, setPlate] = useState<string | null>(null);
  const [hoursOverride, setHoursOverride] = useState<number | null>(null);
  const timerHours = active.expiresAt
    ? Math.max(1, Math.min(24, Math.ceil((Date.parse(active.expiresAt) - Date.parse(active.startedAt)) / 3600_000)))
    : null;
  const hours = hoursOverride ?? timerHours ?? 1;
  const [action, setAction] = useState<ParkingSmsAction>("start");
  const [customPhone, setCustomPhone] = useState("");
  const [customBody, setCustomBody] = useState("");
  const [copyStatus, setCopyStatus] = useState<{ body: string; ok: boolean } | null>(null);
  const sms = city ? buildParkingSms(city, action, zone, plate ?? car.plate, hours) : { phone: cleanSmsPhone(customPhone), body: customBody.trim() };
  const ready = /\d/.test(sms.phone) && !!sms.body;

  async function share() {
    const text = buildMessengerShareText({ ...(ready ? sms : {}), carName: car.name, spot: active.spotNote || active.zoneCode, mapUrl, timer });
    if (navigator.share) {
      try {
        await navigator.share({ text });
        return;
      } catch (error) {
        if (error instanceof Error && error.name === "AbortError") return;
      }
    }
    const url = buildTelegramShareUrl(text, mapUrl ?? window.location.origin);
    const telegram = getTelegramWebApp();
    if (telegram?.openTelegramLink) telegram.openTelegramLink(url);
    else window.location.assign(url);
  }

  return <section className="parking-card">
    <h3>{t("ParkingSheet.smsMessagesMessenger")}</h3>
    <CityField city={city} onChange={setCity} />
    {city ? <>
      <div className="parking-actions" role="group" aria-label={t("ParkingSheet.smsCommand")}>
        {smsActions.map(([value, label]) => (
          <button key={value} type="button" aria-pressed={value === action} onClick={() => setAction(value)}>{label}</button>
        ))}
      </div>
      {action === "start" && <div className="parking-fields-pair">
        <label>{t("ParkingSheet.zone")}<input maxLength={32} placeholder="1001" value={zone} onChange={event => setZone(event.target.value)} /></label>
        <label>{t("ParkingSheet.licensePlate")}<input value={plate ?? car.plate} onChange={event => setPlate(event.target.value)} autoCapitalize="characters" /></label>
      </div>}
      {action !== "stop" && <div className="parking-actions" role="group" aria-label={t("ParkingSheet.numberOfHours")}>
        {[1, 2, 3, 4, ...(hours > 4 ? [hours] : [])].map(value => <button type="button" key={value} aria-pressed={hours === value}
          onClick={() => setHoursOverride(value)}>{value} {t("ParkingSheet.h2")}</button>)}
      </div>}
    </> : <>
      <label>{t("ParkingSheet.recipientNumber")}<input type="tel" value={customPhone} onChange={event => setCustomPhone(event.target.value)} /></label>
      <label>{t("ParkingSheet.smsText")}<textarea rows={2} value={customBody} onChange={event => setCustomBody(event.target.value)} /></label>
    </>}
    {(sms.phone || sms.body) && <output className="parking-command">{[sms.phone, sms.body].filter(Boolean).join(" · ")}</output>}
    {city && action === "start" && timerHours !== null && hours !== timerHours &&
      <p className="parking-sms-warning" role="status">
        {t("ParkingSheet.timerSetFor")} {timerHours} {t("ParkingSheet.hSMSFor")} {hours} {t("ParkingSheet.hCheckBothDurationsSoYourReminderArrives")}
      </p>}
    <div className="parking-actions">
      {ready
        ? <a href={buildSmsHref(sms.phone, sms.body)}>{t("ParkingSheet.openMessages")}</a>
        : <button type="button" disabled>{t("ParkingSheet.openMessages")}</button>}
      <button type="button" onClick={() => void share()}>{t("ParkingSheet.shareInMessenger")}</button>
      <button type="button" disabled={!sms.body} onClick={async () => setCopyStatus({ body: sms.body, ok: await writeClipboard(sms.body) })}>
        {copyStatus?.body === sms.body && copyStatus.ok ? t("ParkingSheet.copied") : t("ParkingSheet.copy")}
      </button>
    </div>
    {copyStatus?.body === sms.body && <small role="status">{copyStatus.ok ? t("ParkingSheet.smsCopied") : t("ParkingSheet.selectAndCopyTheSMSTextManually")}</small>}
    <details className="parking-sms-help">
      <summary>{t("ParkingSheet.howSMSPaymentsWork")}</summary>
      <ul>
        <li>{t("ParkingSheet.checkInNeverTakesPaymentOrSendsAn")}</li>
        <li>{t("ParkingSheet.paymentComesFromTheBalanceOfThe")} <strong>{t("ParkingSheet.simCardYouUseToSendTheSMS")}</strong>{t("ParkingSheet.orTheParkingAccountLinkedToThatNumber")}</li>
        <li>{t("ParkingSheet.waitForA")} <strong>{t("ParkingSheet.confirmationSMS")}</strong> {t("ParkingSheet.fromYourCarrierOrParkingService")}</li>
        <li>{t("ParkingSheet.theStopCommand")}<code>С</code>, <code>Р16*С</code> {t("ParkingSheet.or")} <code>S</code>{t("ParkingSheet.endsPaidParkingEarlyAnyRemainingBalanceReturns")}</li>
        <li>{t("ParkingSheet.shareInMessengerSendsTheSMSTextOr")}</li>
      </ul>
    </details>
  </section>;
}

function ParkingExpense({ active, mutation, onSaved }: {
  active: ParkingSession;
  mutation: ParkingMutation;
  onSaved?: () => void;
}) {
  const [amount, setAmount] = useState<string | null>(null);
  const [finish, setFinish] = useState(active.endedAt === null);
  const [error, setError] = useState("");
  const attempt = useRef<{ amount: number; finish: boolean; key: string } | null>(null);
  if (active.expenseId !== null) return <p className="parking-recorded">{t("ParkingSheet.expenseRecorded")}</p>;

  function submit(event: FormEvent) {
    event.preventDefault();
    if (mutation.isPending) return;
    const parsed = parseRublesToKopecks(amount ?? "");
    if (parsed === null || parsed < 1) {
      setError(t("ParkingSheet.enterAnAmountAboveZero"));
      return;
    }
    setError("");
    if (attempt.current?.amount !== parsed || attempt.current.finish !== finish) {
      attempt.current = { amount: parsed, finish, key: generateIdempotencyKey() };
    }
    mutation.mutate({ kind: "expense", id: active.id, body: { amountKopecks: parsed, finish }, key: attempt.current.key }, { onSuccess: onSaved });
  }

  return amount === null ? (
    <button className="sheet-primary-btn" type="button" disabled={mutation.isPending} onClick={() => {
      const cost = estimateParkingCostKopecks(active.startedAt, active.endedAt ?? Date.now(), active.hourlyRateKopecks ?? 0);
      setAmount(cost ? kopecksToInputString(cost) : "");
    }}>{t("ParkingSheet.recordExpense")}</button>
  ) : (
    <form className={active.endedAt ? "parking-layout" : "parking-card"} onSubmit={submit}>
      <fieldset className="parking-layout" disabled={mutation.isPending}>
        <label>{ledgerLabel(t("ParkingSheet.amount"))}<input inputMode="decimal" value={amount} onChange={event => setAmount(event.target.value)} /></label>
        {active.endedAt === null && <label className="parking-checkbox"><input type="checkbox" checked={finish}
          onChange={event => setFinish(event.target.checked)} />{t("ParkingSheet.endParkingNow")}</label>}
        {error && <p role="alert">{error}</p>}
        <button className="sheet-primary-btn" type="submit">{t("ParkingSheet.saveExpense")}</button>
        <button type="button" onClick={() => setAmount(null)}>{t("ParkingSheet.cancel")}</button>
      </fieldset>
    </form>
  );
}

function ActiveParking({ active, car, canEdit, mutation, onShowPhoto }: {
  active: ParkingSession;
  car: Car;
  canEdit: boolean;
  mutation: ParkingMutation;
  onShowPhoto: (url: string) => void;
}) {
  const [note, setNote] = useState<string | null>(null);
  const [photoRevision, setPhotoRevision] = useState(0);
  const photoUrl = active.photoUrl && `${active.photoUrl}?v=${encodeURIComponent(active.updatedAt)}-${photoRevision}`;
  const now = useParkingClock();
  const countdown = active.expiresAt ? formatParkingCountdown(active.expiresAt, now) : null;
  const elapsed = formatParkingElapsed(active.startedAt, now);
  const tone = countdown?.isExpired ? "expired" : countdown?.isWarning ? "warning" : undefined;
  const timer = countdown ? countdown.isExpired ? t("ParkingSheet.timerExpired") : t("ParkingSheet.labelLeft", { label: countdown.label }) : t("ParkingSheet.parkedForElapsed", { elapsed: elapsed });
  const maps = active.latitude !== null && active.longitude !== null ? buildParkingMapLinks(active.latitude, active.longitude) : null;
  const busy = mutation.isPending;

  return <div className="parking-layout" aria-busy={busy}>
    <section className="parking-card parking-clock" data-tone={tone}>
      <h3>{countdown ? countdown.isExpired ? t("ParkingSheet.timeIsUp") : t("ParkingSheet.remaining") : t("ParkingSheet.parkedFor")}</h3>
      <strong className="tnum">{countdown?.label ?? elapsed}</strong>
      {countdown && <small>{t("ParkingSheet.parkedFor")} {elapsed}</small>}
      {canEdit && <div className="parking-actions" role="group" aria-label={countdown ? t("ParkingSheet.extendTimer") : t("ParkingSheet.setTimer")}>
        {durations.slice(1, countdown ? 3 : 4).map(([minutes, label]) => (
          <button type="button" key={minutes} disabled={busy}
            onClick={() => mutation.mutate({ kind: "update", id: active.id, body: countdown ? { extendMinutes: minutes } : { durationMinutes: minutes } })}>
            {countdown && "+"}{label}
          </button>
        ))}
      </div>}
    </section>
    <section className="parking-card">
      <h3>{t("ParkingSheet.parkingSpot")}</h3>
      {note !== null && canEdit ? <form className="parking-layout" onSubmit={event => {
        event.preventDefault();
        if (!busy) mutation.mutate({ kind: "update", id: active.id, body: { spotNote: note } }, { onSuccess: () => setNote(null) });
      }}>
        <label>{t("ParkingSheet.note")}<input value={note} disabled={busy} maxLength={120} onChange={event => setNote(event.target.value)} /></label>
        <div className="parking-actions">
          <button type="submit" disabled={busy}>{t("ParkingSheet.saveSpot")}</button>
          <button type="button" disabled={busy} onClick={() => setNote(null)}>{t("ParkingSheet.cancel")}</button>
        </div>
      </form> : <div className="parking-inline">
        {active.spotNote && <strong>{active.spotNote}</strong>}
        {active.zoneCode && <small>{t("ParkingSheet.zone")} {active.zoneCode}</small>}
        {canEdit && <button type="button" disabled={busy} onClick={() => setNote(active.spotNote)}>
          {active.spotNote ? t("ParkingSheet.editSpot") : t("ParkingSheet.addSpot")}
        </button>}
      </div>}
      {photoUrl && <button className="parking-photo" type="button" onClick={() => onShowPhoto(photoUrl)} aria-label={t("ParkingSheet.viewParkingSpotPhoto")}>
        <img src={photoUrl} alt={t("ParkingSheet.parkingSpotPhoto")} />
      </button>}
      <div className="parking-actions">
        {maps && <>
          <a href={maps.yandex} target="_blank" rel="noreferrer">{t("ParkingSheet.yandexMaps")}</a>
          <a href={maps.twoGis} target="_blank" rel="noreferrer">{t("ParkingSheet.2gis")}</a>
        </>}
        {canEdit && !maps && <GeoButton disabled={busy} onSave={point => mutation.mutate({ kind: "update", id: active.id, body: point })} />}
        {canEdit && <PhotoButton disabled={busy} label={active.photoUrl ? t("ParkingSheet.replacePhoto") : t("ParkingSheet.parkingSpotPhoto")}
          onPick={file => mutation.mutate({ kind: "photo", id: active.id, file }, {
            onSuccess: () => setPhotoRevision(revision => revision + 1),
          })} />}
      </div>
    </section>
    <ParkingSms active={active} car={car} mapUrl={maps?.yandex} timer={timer} />
    {canEdit ? <ParkingExpense active={active} mutation={mutation} />
      : active.expenseId !== null && <p className="parking-recorded">{t("ParkingSheet.expenseRecorded")}</p>}
  </div>;
}

export default function ParkingSheet({ car, archived, onClose, tgReadyTick }: {
  car: Car;
  archived: boolean;
  onClose: () => void;
  tgReadyTick: number;
}) {
  const { readOnly, editor, canChangeRecord } = useGarageAccess();
  const parking = useParkingQuery(car.id);
  const mutation = useParkingMutation();
  const [photo, setPhoto] = useState<{ id: number; url: string } | null>(null);
  const [finishedPendingExpense, setFinishedPendingExpense] = useState<ParkingSession | null>(null);
  const formId = useId();
  const active = parking.data?.active;
  const canStart = !readOnly && !archived;
  const forbidden = mutation.error instanceof ApiError && mutation.error.status === 403;
  const canEdit = Boolean(active && canStart && canChangeRecord(active.createdBy) && !forbidden);
  const photoOpen = photo !== null && photo.id === active?.id;
  const close = useCallback(() => {
    if (mutation.isPending) return;
    if (photoOpen) setPhoto(null);
    else onClose();
  }, [mutation.isPending, onClose, photoOpen]);
  useEffect(() => syncTelegramBackButton(true, close, 1), [close, tgReadyTick]);
  const title = photoOpen ? t("ParkingSheet.parkingSpotPhoto") : active || finishedPendingExpense ? t("ParkingSheet.parking") : t("ParkingSheet.iParked");

  return <DraggableSheet open title={title} onClose={close} dismissDisabled={mutation.isPending}
    leftAction={<button type="button" className="sheet-nav-btn left" disabled={mutation.isPending} onClick={close}>
      {photoOpen ? t("ParkingSheet.back") : t("ParkingSheet.close")}
    </button>}
    bottomAction={!photoOpen && (canEdit && active
      ? <button type="button" className="parking-finish" disabled={mutation.isPending}
          onClick={() => mutation.mutate({ kind: "finish", id: active.id }, {
            onSuccess: session => {
              if (session.expenseId === null) setFinishedPendingExpense(session);
            },
          })}>{t("ParkingSheet.iLeft")}</button>
      : parking.data && !active && canStart && !forbidden
        ? <button type="submit" form={formId} className="sheet-primary-btn" disabled={mutation.isPending}>
            {mutation.isPending ? t("ParkingSheet.saving") : t("ParkingSheet.iParked")}
          </button> : null)}>
    <div className="parking-layout parking-sheet">
      {mutation.error && <p role="alert" className="sheet-error-box">
        {forbidden && editor && active ? t("ParkingSheet.onlyThePersonWhoCreatedThisEntryOr") : getErrorMessage(mutation.error)}
      </p>}
      {active && editor && !canChangeRecord(active.createdBy) && !readOnly && !archived && !forbidden &&
        <small>{t("ParkingSheet.onlyThePersonWhoCreatedThisEntryOr")}</small>}
      {!parking.data && (parking.isError ? <>
        <p role="alert">{getErrorMessage(parking.error)}</p>
        <button type="button" onClick={() => void parking.refetch()}>{t("ParkingSheet.retry")}</button>
      </> : <p role="status">{t("ParkingSheet.loadingParking")}</p>)}
      {photoOpen && <img className="parking-full-photo" src={photo.url} alt={t("ParkingSheet.parkingSpotPhoto2")} />}
      {active && <div hidden={photoOpen}>
        <ActiveParking key={active.id} active={active} car={car} canEdit={canEdit} mutation={mutation}
          onShowPhoto={url => setPhoto({ id: active.id, url })} />
      </div>}
      {!photoOpen && finishedPendingExpense?.carId === car.id && canStart && canChangeRecord(finishedPendingExpense.createdBy) &&
        <section className="parking-card">
          <h3>{t("ParkingSheet.parkingEndedRecordTheExpense")}</h3>
          <ParkingExpense key={finishedPendingExpense.id} active={finishedPendingExpense} mutation={mutation}
            onSaved={() => setFinishedPendingExpense(null)} />
          <button type="button" disabled={mutation.isPending} onClick={() => setFinishedPendingExpense(null)}>{t("ParkingSheet.hide")}</button>
        </section>}
      {parking.data && !active && (canStart && !forbidden
        ? <StartParking mutation={mutation} formId={formId} />
        : <p>{t("ParkingSheet.noActiveParking")}</p>)}
    </div>
  </DraggableSheet>;
}
