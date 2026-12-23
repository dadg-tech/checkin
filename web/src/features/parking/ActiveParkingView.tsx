import { useState } from "react";
import type { ParkingSession } from "@shared/types";
import { t } from "../../lib/i18n.ts";
import { buildParkingMapLinks, formatParkingCountdown, formatParkingElapsed } from "../../lib/parking-sms.ts";
import { useParkingClock } from "../../lib/use-parking-clock.ts";
import { GeoButton, PhotoButton, durations, type Car, type ParkingMutation } from "./ParkingControls.tsx";
import { ParkingExpenseForm } from "./ParkingExpenseForm.tsx";
import { ParkingSmsSection } from "./ParkingSmsSection.tsx";

export function ActiveParkingView({ active, car, canEdit, mutation, onShowPhoto }: {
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
    <ParkingSmsSection active={active} car={car} mapUrl={maps?.yandex} timer={timer} />
    {canEdit ? <ParkingExpenseForm active={active} mutation={mutation} />
      : active.expenseId !== null && <p className="parking-recorded">{t("ParkingSheet.expenseRecorded")}</p>}
  </div>;
}
