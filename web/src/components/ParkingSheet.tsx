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
  [0, "Без таймера"], [30, "30 мин"], [60, "1 ч"], [120, "2 ч"], [180, "3 ч"], [240, "4 ч"],
] as const;
const cityCodes: ParkingCityCode[] = ["msk", "spb", "kzn", ""];
const smsActions = [["start", "Оплатить"], ["extend", "Продлить"], ["stop", "Стоп"]] as const;
const photoLimit = 10 * 1024 * 1024;

function CityField({ city, onChange }: { city: ParkingCityCode; onChange: (city: ParkingCityCode) => void }) {
  return <label>Город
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
      setError("Геолокация недоступна в этом браузере.");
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
          ? "Разрешите доступ к геопозиции в настройках браузера или Telegram."
          : "Не удалось получить геопозицию. Попробуйте ещё раз.");
      },
      { enableHighAccuracy: true, timeout: 12_000, maximumAge: 30_000 },
    );
  }
  return <div className="parking-capture">
    <button type="button" disabled={disabled || busy} onClick={capture}>{busy ? "Ищем геопозицию…" : "Геоточка"}</button>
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
        setError("Выберите фото размером до 10 МиБ.");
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
      setError("Укажите тариф от 1 копейки до 100 000 ₽ в час.");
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
        <PhotoButton disabled={mutation.isPending} label="Фото места" onPick={setFile} />
      </div>
      {point && <div className="parking-inline">
        <span className="tnum">{point.latitude.toFixed(5)}, {point.longitude.toFixed(5)}</span>
        <button type="button" onClick={() => setPoint(null)}>Убрать геоточку</button>
      </div>}
      {file && preview && <div className="parking-inline">
        <img className="parking-thumb" src={preview} alt="Фото места" />
        <button type="button" onClick={() => setFile(null)}>Убрать фото</button>
      </div>}
      <label>Место парковки
        <input value={note} maxLength={120} placeholder="Этаж -2, место B-14" onChange={event => setNote(event.target.value)} />
      </label>
      <div className="parking-actions" aria-label="Подсказки для места" role="group">
        {["-1 этаж", "-2 этаж", "У лифта", "У входа"].map(chip => (
          <button type="button" key={chip} onClick={() => setNote(value => [value.trim(), chip].filter(Boolean).join(", ").slice(0, 120))}>{chip}</button>
        ))}
      </div>
      <section className="parking-card">
        <h3>Таймер парковки</h3>
        <div className="parking-actions" role="group" aria-label="Длительность парковки">
          {durations.map(([minutes, label]) => (
            <button type="button" key={minutes} aria-pressed={duration === minutes} onClick={() => setDuration(minutes)}>{label}</button>
          ))}
        </div>
        <small>Пуш в Telegram за 10 мин до конца</small>
        <details>
          <summary>Город, зона и тариф</summary>
          <div className="parking-layout">
            <CityField city={city} onChange={setCity} />
            <div className="parking-fields-pair">
              <label>Зона<input maxLength={32} placeholder="1001" value={zone} onChange={event => setZone(event.target.value)} /></label>
              <label>Тариф, ₽/ч<input inputMode="decimal" value={rate} onChange={event => setRate(event.target.value)} /></label>
            </div>
            <div className="parking-actions" role="group" aria-label="Тарифы в рублях за час">
              {[50, 60, 150, 380, 450].map(value => <button key={value} type="button" aria-pressed={rate === String(value)}
                onClick={() => setRate(String(value))}>{value} ₽/ч</button>)}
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
    <h3>SMS / Сообщения / Мессенджер</h3>
    <CityField city={city} onChange={setCity} />
    {city ? <>
      <div className="parking-actions" role="group" aria-label="Команда SMS">
        {smsActions.map(([value, label]) => (
          <button key={value} type="button" aria-pressed={value === action} onClick={() => setAction(value)}>{label}</button>
        ))}
      </div>
      {action === "start" && <div className="parking-fields-pair">
        <label>Зона<input maxLength={32} placeholder="1001" value={zone} onChange={event => setZone(event.target.value)} /></label>
        <label>Госномер<input value={plate ?? car.plate} onChange={event => setPlate(event.target.value)} autoCapitalize="characters" /></label>
      </div>}
      {action !== "stop" && <div className="parking-actions" role="group" aria-label="Количество часов">
        {[1, 2, 3, 4, ...(hours > 4 ? [hours] : [])].map(value => <button type="button" key={value} aria-pressed={hours === value}
          onClick={() => setHoursOverride(value)}>{value} ч</button>)}
      </div>}
    </> : <>
      <label>Номер получателя<input type="tel" value={customPhone} onChange={event => setCustomPhone(event.target.value)} /></label>
      <label>Текст SMS<textarea rows={2} value={customBody} onChange={event => setCustomBody(event.target.value)} /></label>
    </>}
    {(sms.phone || sms.body) && <output className="parking-command">{[sms.phone, sms.body].filter(Boolean).join(" · ")}</output>}
    {city && action === "start" && timerHours !== null && hours !== timerHours &&
      <p className="parking-sms-warning" role="status">
        Таймер на {timerHours} ч, а SMS на {hours} ч — проверьте часы, чтобы пуш не пришёл позже оплаченного времени.
      </p>}
    <div className="parking-actions">
      {ready
        ? <a href={buildSmsHref(sms.phone, sms.body)}>В Сообщения</a>
        : <button type="button" disabled>В Сообщения</button>}
      <button type="button" onClick={() => void share()}>В мессенджер</button>
      <button type="button" disabled={!sms.body} onClick={async () => setCopyStatus({ body: sms.body, ok: await writeClipboard(sms.body) })}>
        {copyStatus?.body === sms.body && copyStatus.ok ? "Скопировано" : "Скопировать"}
      </button>
    </div>
    {copyStatus?.body === sms.body && <small role="status">{copyStatus.ok ? "SMS скопировано" : "Выделите и скопируйте текст SMS вручную."}</small>}
    <details className="parking-sms-help">
      <summary>Как работает оплата по SMS</summary>
      <ul>
        <li>Чек-ин сам не списывает деньги и не отправляет SMS. «В Сообщения» откроет приложение с готовым текстом.</li>
        <li>Оплата списывается с баланса <strong>SIM-карты, с которой вы отправили SMS</strong>, или с парковочного счёта этого номера.</li>
        <li>Дождитесь <strong>ответного SMS с подтверждением</strong> от оператора или парковочной службы.</li>
        <li>Команда «Стоп» (<code>С</code>, <code>Р16*С</code> или <code>S</code>) завершает оплаченную парковку досрочно. Остаток по правилам города возвращается на парковочный счёт номера.</li>
        <li>«В мессенджер» пересылает текст SMS или карточку места со ссылкой на карту без оплаты парковки.</li>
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
  if (active.expenseId !== null) return <p className="parking-recorded">Записано в расходы</p>;

  function submit(event: FormEvent) {
    event.preventDefault();
    if (mutation.isPending) return;
    const parsed = parseRublesToKopecks(amount ?? "");
    if (parsed === null || parsed < 1) {
      setError("Укажите сумму больше нуля.");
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
    }}>Записать в расходы</button>
  ) : (
    <form className={active.endedAt ? "parking-layout" : "parking-card"} onSubmit={submit}>
      <fieldset className="parking-layout" disabled={mutation.isPending}>
        <label>Сумма, ₽<input inputMode="decimal" value={amount} onChange={event => setAmount(event.target.value)} /></label>
        {active.endedAt === null && <label className="parking-checkbox"><input type="checkbox" checked={finish}
          onChange={event => setFinish(event.target.checked)} />Сразу завершить парковку</label>}
        {error && <p role="alert">{error}</p>}
        <button className="sheet-primary-btn" type="submit">Сохранить расход</button>
        <button type="button" onClick={() => setAmount(null)}>Отмена</button>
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
  const timer = countdown ? countdown.isExpired ? "Таймер истёк" : `Осталось ${countdown.label}` : `На парковке ${elapsed}`;
  const maps = active.latitude !== null && active.longitude !== null ? buildParkingMapLinks(active.latitude, active.longitude) : null;
  const busy = mutation.isPending;

  return <div className="parking-layout" aria-busy={busy}>
    <section className="parking-card parking-clock" data-tone={tone}>
      <h3>{countdown ? countdown.isExpired ? "Время вышло" : "Осталось" : "На парковке"}</h3>
      <strong className="tnum">{countdown?.label ?? elapsed}</strong>
      {countdown && <small>На парковке {elapsed}</small>}
      {canEdit && <div className="parking-actions" role="group" aria-label={countdown ? "Продление таймера" : "Установить таймер"}>
        {durations.slice(1, countdown ? 3 : 4).map(([minutes, label]) => (
          <button type="button" key={minutes} disabled={busy}
            onClick={() => mutation.mutate({ kind: "update", id: active.id, body: countdown ? { extendMinutes: minutes } : { durationMinutes: minutes } })}>
            {countdown && "+"}{label}
          </button>
        ))}
      </div>}
    </section>
    <section className="parking-card">
      <h3>Место парковки</h3>
      {note !== null && canEdit ? <form className="parking-layout" onSubmit={event => {
        event.preventDefault();
        if (!busy) mutation.mutate({ kind: "update", id: active.id, body: { spotNote: note } }, { onSuccess: () => setNote(null) });
      }}>
        <label>Заметка<input value={note} disabled={busy} maxLength={120} onChange={event => setNote(event.target.value)} /></label>
        <div className="parking-actions">
          <button type="submit" disabled={busy}>Сохранить место</button>
          <button type="button" disabled={busy} onClick={() => setNote(null)}>Отмена</button>
        </div>
      </form> : <div className="parking-inline">
        {active.spotNote && <strong>{active.spotNote}</strong>}
        {active.zoneCode && <small>Зона {active.zoneCode}</small>}
        {canEdit && <button type="button" disabled={busy} onClick={() => setNote(active.spotNote)}>
          {active.spotNote ? "Изменить место" : "Добавить место"}
        </button>}
      </div>}
      {photoUrl && <button className="parking-photo" type="button" onClick={() => onShowPhoto(photoUrl)} aria-label="Открыть фото места">
        <img src={photoUrl} alt="Фото места" />
      </button>}
      <div className="parking-actions">
        {maps && <>
          <a href={maps.yandex} target="_blank" rel="noreferrer">Яндекс Карты</a>
          <a href={maps.twoGis} target="_blank" rel="noreferrer">2ГИС</a>
        </>}
        {canEdit && !maps && <GeoButton disabled={busy} onSave={point => mutation.mutate({ kind: "update", id: active.id, body: point })} />}
        {canEdit && <PhotoButton disabled={busy} label={active.photoUrl ? "Заменить фото" : "Фото места"}
          onPick={file => mutation.mutate({ kind: "photo", id: active.id, file }, {
            onSuccess: () => setPhotoRevision(revision => revision + 1),
          })} />}
      </div>
    </section>
    <ParkingSms active={active} car={car} mapUrl={maps?.yandex} timer={timer} />
    {canEdit ? <ParkingExpense active={active} mutation={mutation} />
      : active.expenseId !== null && <p className="parking-recorded">Записано в расходы</p>}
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
  const title = photoOpen ? "Фото места" : active || finishedPendingExpense ? "Парковка" : "Я припарковался";

  return <DraggableSheet open title={title} onClose={close} dismissDisabled={mutation.isPending}
    leftAction={<button type="button" className="sheet-nav-btn left" disabled={mutation.isPending} onClick={close}>
      {photoOpen ? "Назад" : "Закрыть"}
    </button>}
    bottomAction={!photoOpen && (canEdit && active
      ? <button type="button" className="parking-finish" disabled={mutation.isPending}
          onClick={() => mutation.mutate({ kind: "finish", id: active.id }, {
            onSuccess: session => {
              if (session.expenseId === null) setFinishedPendingExpense(session);
            },
          })}>Я уехал</button>
      : parking.data && !active && canStart && !forbidden
        ? <button type="submit" form={formId} className="sheet-primary-btn" disabled={mutation.isPending}>
            {mutation.isPending ? "Сохраняем…" : "Я припарковался"}
          </button> : null)}>
    <div className="parking-layout parking-sheet">
      {mutation.error && <p role="alert" className="sheet-error-box">
        {forbidden && editor && active ? "Изменить парковку может её автор или владелец машины." : getErrorMessage(mutation.error)}
      </p>}
      {active && editor && !canChangeRecord(active.createdBy) && !readOnly && !archived && !forbidden &&
        <small>Изменить парковку может её автор или владелец машины.</small>}
      {!parking.data && (parking.isError ? <>
        <p role="alert">{getErrorMessage(parking.error)}</p>
        <button type="button" onClick={() => void parking.refetch()}>Повторить</button>
      </> : <p role="status">Загружаем парковку…</p>)}
      {photoOpen && <img className="parking-full-photo" src={photo.url} alt="Фото места парковки" />}
      {active && <div hidden={photoOpen}>
        <ActiveParking key={active.id} active={active} car={car} canEdit={canEdit} mutation={mutation}
          onShowPhoto={url => setPhoto({ id: active.id, url })} />
      </div>}
      {!photoOpen && finishedPendingExpense?.carId === car.id && canStart && canChangeRecord(finishedPendingExpense.createdBy) &&
        <section className="parking-card">
          <h3>Парковка завершена — записать в расходы?</h3>
          <ParkingExpense key={finishedPendingExpense.id} active={finishedPendingExpense} mutation={mutation}
            onSaved={() => setFinishedPendingExpense(null)} />
          <button type="button" disabled={mutation.isPending} onClick={() => setFinishedPendingExpense(null)}>Скрыть</button>
        </section>}
      {parking.data && !active && (canStart && !forbidden
        ? <StartParking mutation={mutation} formId={formId} />
        : <p>Активной парковки нет.</p>)}
    </div>
  </DraggableSheet>;
}
