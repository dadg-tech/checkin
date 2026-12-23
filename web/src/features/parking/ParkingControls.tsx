import { useRef, useState } from "react";
import type { ParkingCityCode } from "@shared/types";
import { t } from "../../lib/i18n.ts";
import { parkingCities } from "../../lib/parking-sms.ts";
import type { useParkingMutation } from "../../lib/queries.ts";

export type Coordinates = { latitude: number; longitude: number };
export type ParkingMutation = ReturnType<typeof useParkingMutation>;
export type Car = { id: number; name: string; plate: string };

export const durations = [
  [0, t("ParkingSheet.noTimer")], [30, t("ParkingSheet.30Min")], [60, t("ParkingSheet.1H")], [120, t("ParkingSheet.2H")], [180, t("ParkingSheet.3H")], [240, t("ParkingSheet.4H")],
] as const;
export const cityCodes: ParkingCityCode[] = ["msk", "spb", "kzn", ""];
export const smsActions = [["start", t("ParkingSheet.pay")], ["extend", t("ParkingSheet.extend")], ["stop", t("ParkingSheet.stop")]] as const;
export const photoLimit = 10 * 1024 * 1024;

export function CityField({ city, onChange }: { city: ParkingCityCode; onChange: (city: ParkingCityCode) => void }) {
  return <label>{t("ParkingSheet.city")}
    <select value={city} onChange={event => {
      const value = cityCodes.find(code => code === event.currentTarget.value);
      if (value !== undefined) onChange(value);
    }}>
      {cityCodes.map(code => <option key={code} value={code}>{parkingCities[code].label}</option>)}
    </select>
  </label>;
}

export function GeoButton({ disabled, onSave }: { disabled: boolean; onSave: (point: Coordinates) => void }) {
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

export function PhotoButton({ disabled, label, onPick }: { disabled: boolean; label: string; onPick: (file: File) => void }) {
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
