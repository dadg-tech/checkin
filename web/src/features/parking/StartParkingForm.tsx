import { useEffect, useState, type FormEvent } from "react";
import type { ParkingCityCode, StartParkingRequest } from "@shared/types";
import { ledgerLabel } from "../../lib/money.ts";
import { t } from "../../lib/i18n.ts";
import { parseRublesToKopecks } from "../../lib/money.ts";
import { CityField, GeoButton, PhotoButton, durations, type Coordinates, type ParkingMutation } from "./ParkingControls.tsx";

type StartFormState = {
  point: Coordinates | null;
  file: File | null;
  note: string;
  duration: number;
  city: ParkingCityCode;
  zone: string;
  rate: string;
  error: string;
};

const initialFormState: StartFormState = {
  point: null, file: null, note: "", duration: 0, city: "", zone: "", rate: "", error: "",
};

export function StartParkingForm({ mutation, formId }: { mutation: ParkingMutation; formId: string }) {
  const [form, setForm] = useState(initialFormState);
  const [preview, setPreview] = useState("");
  const { point, file, note, duration, city, zone, rate, error } = form;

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
      setForm(value => ({ ...value, error: ledgerLabel(t("ParkingSheet.enterAnHourlyRateFrom001To")) }));
      return;
    }
    setForm(value => ({ ...value, error: "" }));
    const body: StartParkingRequest = {
      ...point, spotNote: note, cityCode: city, zoneCode: zone,
      durationMinutes: duration || null, hourlyRateKopecks,
    };
    mutation.mutate({ kind: "start", body, file });
  }

  return <form id={formId} className="parking-layout" onSubmit={submit}>
    <fieldset className="parking-layout" disabled={mutation.isPending}>
      <div className="parking-actions parking-actions-pair">
        <GeoButton disabled={mutation.isPending} onSave={point => setForm(value => ({ ...value, point }))} />
        <PhotoButton disabled={mutation.isPending} label={t("ParkingSheet.parkingSpotPhoto")} onPick={file => setForm(value => ({ ...value, file }))} />
      </div>
      {point && <div className="parking-inline">
        <span className="tnum">{point.latitude.toFixed(5)}, {point.longitude.toFixed(5)}</span>
        <button type="button" onClick={() => setForm(value => ({ ...value, point: null }))}>{t("ParkingSheet.removeLocation")}</button>
      </div>}
      {file && preview && <div className="parking-inline">
        <img className="parking-thumb" src={preview} alt={t("ParkingSheet.parkingSpotPhoto")} />
        <button type="button" onClick={() => setForm(value => ({ ...value, file: null }))}>{t("ParkingSheet.removePhoto")}</button>
      </div>}
      <label>{t("ParkingSheet.parkingSpot")}
        <input value={note} maxLength={120} placeholder={t("ParkingSheet.level2SpaceB14")} onChange={event => {
          const nextNote = event.target.value;
          setForm(value => ({ ...value, note: nextNote }));
        }} />
      </label>
      <div className="parking-actions" aria-label={t("ParkingSheet.parkingSpotSuggestions")} role="group">
        {[t("ParkingSheet.level1"), t("ParkingSheet.level2"), t("ParkingSheet.byTheElevator"), t("ParkingSheet.byTheEntrance")].map(chip => (
          <button type="button" key={chip} onClick={() => setForm(value => ({ ...value, note: [value.note.trim(), chip].filter(Boolean).join(", ").slice(0, 120) }))}>{chip}</button>
        ))}
      </div>
      <section className="parking-card">
        <h3>{t("ParkingSheet.parkingTimer")}</h3>
        <div className="parking-actions" role="group" aria-label={t("ParkingSheet.parkingDuration")}>
          {durations.map(([minutes, label]) => (
            <button type="button" key={minutes} aria-pressed={duration === minutes} onClick={() => setForm(value => ({ ...value, duration: minutes }))}>{label}</button>
          ))}
        </div>
        <small>{t("ParkingSheet.telegramReminder10MinutesBeforeExpiry")}</small>
        <details>
          <summary>{t("ParkingSheet.cityZoneAndRate")}</summary>
          <div className="parking-layout">
            <CityField city={city} onChange={city => setForm(value => ({ ...value, city }))} />
            <div className="parking-fields-pair">
              <label>{t("ParkingSheet.zone")}<input maxLength={32} placeholder="1001" value={zone} onChange={event => {
                const nextZone = event.target.value;
                setForm(value => ({ ...value, zone: nextZone }));
              }} /></label>
              <label>{ledgerLabel(t("ParkingSheet.rateH"))}<input inputMode="decimal" value={rate} onChange={event => {
                const nextRate = event.target.value;
                setForm(value => ({ ...value, rate: nextRate }));
              }} /></label>
            </div>
            <div className="parking-actions" role="group" aria-label={ledgerLabel(t("ParkingSheet.hourlyRatesInRubles"))}>
              {[50, 60, 150, 380, 450].map(value => <button key={value} type="button" aria-pressed={rate === String(value)}
                onClick={() => setForm(state => ({ ...state, rate: String(value) }))}>{value} {ledgerLabel(t("ParkingSheet.h"))}</button>)}
            </div>
          </div>
        </details>
      </section>
      {error && <p className="sheet-error-box" role="alert">{error}</p>}
    </fieldset>
  </form>;
}
