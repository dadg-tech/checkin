import { useState, type SubmitEvent } from "react";
import type { ParkingSession } from "@shared/types";
import { useSavedPlaces } from "../features/places/useSavedPlaces.ts";
import { t } from "../lib/i18n.ts";
import { sameSavedPlaceCoordinates, savedPlaceFromParking } from "../lib/saved-places.ts";
import { useMobile } from "./context.ts";

export function SaveParkingPlace({ session }: { session: ParkingSession }) {
  const { user, car, notify } = useMobile();
  const { places, save } = useSavedPlaces(user.id, car.id, car.name, () => notify(t("SavedPlaces.storageError")));
  const [open, setOpen] = useState(false);
  const [name, setName] = useState(() => session.spotNote || session.zoneCode || t("saved-places.parkingPlace"));
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const { latitude, longitude } = session;
  if (latitude === null || longitude === null) return null;
  const existing = places.some(place =>
    place.category === "parking" && sameSavedPlaceCoordinates(place, { latitude, longitude }));
  if (existing) return <small role="status">{t("SavedPlaces.parkingAlreadySaved")}</small>;
  async function submit(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault();
    if (saving) return;
    const trimmed = name.trim();
    if (!trimmed) {
      setError(t("SavedPlaces.nameRequired"));
      return;
    }
    try {
      const place = savedPlaceFromParking(session, trimmed);
      setSaving(true);
      if (!await save([...places, place])) {
        setError(t("SavedPlaces.storageError"));
        return;
      }
      setError("");
      setOpen(false);
      notify(t("SavedPlaces.parkingSaved"));
    } catch {
      setError(t("SavedPlaces.coordinatesInvalid"));
    } finally {
      setSaving(false);
    }
  }
  if (!open) return <div className="parking-actions">
    <button type="button" onClick={() => setOpen(true)}>{t("SavedPlaces.saveParkingSpot")}</button>
  </div>;
  return <form className="parking-layout" onSubmit={submit}>
    <label>{t("SavedPlaces.name")}
      <input value={name} maxLength={120} onChange={event => { setName(event.currentTarget.value); setError(""); }} />
    </label>
    {error && <p role="alert">{error}</p>}
    <div className="parking-actions">
      <button type="submit" disabled={saving}>{t("SavedPlaces.save")}</button>
      <button type="button" onClick={() => { setOpen(false); setError(""); }}>{t("SavedPlaces.cancel")}</button>
    </div>
    <small>{t("SavedPlaces.privateNote")}</small>
  </form>;
}
