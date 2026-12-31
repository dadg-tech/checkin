import { useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import type { ParkingSession } from "@shared/types";
import { getErrorMessage } from "../lib/api.ts";
import { useCarScope } from "../lib/car-scope.ts";
import { deferredParking, loadDeferredParking, saveDeferredParking } from "../lib/deferred-parking.ts";
import { useGarageAccess } from "../lib/garage-access.tsx";
import { t } from "../lib/i18n.ts";
import { useParkingMutation } from "../lib/queries.ts";
import { isActiveUser } from "../lib/queries/keys.ts";
import { useParkingClock } from "../lib/use-parking-clock.ts";
import { useMobile } from "./context.ts";
import { Glyph } from "./ui.tsx";

export function HomeParkingCard({ parking, offline, canWrite, onOpen }: { parking: ParkingSession; offline: boolean; canWrite: boolean; onOpen: () => void }) {
  const { notify } = useMobile();
  const { canChangeRecord } = useGarageAccess();
  const { userId, carId } = useCarScope();
  const client = useQueryClient();
  const mutation = useParkingMutation();
  const now = useParkingClock(!offline);
  const timed = Boolean(parking.expiresAt);
  const seconds = parking.expiresAt ? Math.ceil((Date.parse(parking.expiresAt) - now) / 1000) : Math.floor((now - Date.parse(parking.startedAt)) / 1000);
  const value = Math.max(0, seconds);
  const parts = [Math.floor(value / 60) % 60, value % 60].map(part => String(part).padStart(2, "0"));
  if (value >= 3600) parts.unshift(String(Math.floor(value / 3600)));
  const pending = mutation.isPending;
  const quick = canWrite && !offline && canChangeRecord(parking.createdBy);
  const [confirmFinish, setConfirmFinish] = useState(false);
  function extend() {
    if (pending) return;
    setConfirmFinish(false);
    mutation.mutate(
      { kind: "update", id: parking.id, body: parking.expiresAt ? { extendMinutes: 15 } : { durationMinutes: 15 } },
      {
        onSuccess: () => notify(t("Home.parkingExtended")),
        onError: error => notify(getErrorMessage(error)),
      },
    );
  }
  async function finish(later: boolean) {
    if (pending) return;
    try {
      const saved = await mutation.mutateAsync({ kind: "finish", id: parking.id });
      if (!isActiveUser(client, userId)) return;
      if (later && saved.expenseId === null && saved.endedAt) {
        const reminders = loadDeferredParking(userId, carId).filter(item => item.id !== saved.id);
        const stored = saveDeferredParking(userId, carId, [deferredParking(saved, saved.endedAt), ...reminders]);
        notify(stored ? t("Home.parkingDeferred") : t("Parking.theBrowserCouldNotSaveTheParkingReminder"));
      } else {
        notify(saved.expenseId === null ? t("Parking.parkingEndedWithoutAnExpense") : t("Parking.parkingEnded"));
      }
    } catch (error) {
      notify(getErrorMessage(error));
    }
  }
  return <div className="road-parking grid-cols-1">
    <button className="road-parking-main relative grid min-h-[52px] w-full content-center gap-[5px] text-start" type="button" onClick={onOpen}>
      <span className="road-place"><Glyph name="parking" /> {parking.spotNote || parking.zoneCode || t("Home.parking")}</span>
      <span className={offline ? "road-time home-parking-cached" : "road-time"} data-urgent={!offline && timed && seconds <= 600 ? "" : undefined} aria-live="off">
        {offline ? t("Home.lastKnownLocation") : <>
          {timed ? seconds > 0 ? t("Home.remaining") : t("Home.timeExpired") : t("Home.parked")}{!timed || seconds > 0 ? " " + parts.join(":") : ""}
        </>}
      </span>
      <span className="road-pin" aria-hidden="true" /><Glyph name="chevron-right" className="sm" />
    </button>
    {quick && <div className="road-parking-actions relative flex flex-wrap gap-2" role="group" aria-label={t("Home.parkingQuickActions")}>
      <button className="min-h-tap flex-1 rounded-control whitespace-nowrap" type="button" disabled={pending} aria-busy={pending || undefined} onClick={extend}>{t("Home.extendParking15Min")}</button>
      <button className="min-h-tap flex-1 rounded-control whitespace-nowrap" type="button" disabled={pending} aria-busy={pending || undefined}
        aria-expanded={parking.expenseId === null ? confirmFinish : undefined}
        onClick={() => confirmFinish && parking.expenseId !== null ? void finish(false) : setConfirmFinish(!confirmFinish)}>
        {confirmFinish ? parking.expenseId === null ? t("ParkingSheet.cancel") : t("FamilyAccessSection.confirm") : t("Home.finishParking")}
      </button>
      {confirmFinish && parking.expenseId === null && <>
        <button className="min-h-tap basis-full rounded-control" type="button" disabled={pending} onClick={() => { setConfirmFinish(false); onOpen(); }}>{t("AccountingGapBanner.addExpense")}</button>
        <button className="min-h-tap basis-full rounded-control" type="button" disabled={pending} onClick={() => void finish(true)}>{t("Home.recordLater")}</button>
        <button className="min-h-tap basis-full rounded-control" type="button" disabled={pending} onClick={() => void finish(false)}>{t("Home.finishWithoutExpense")}</button>
      </>}
    </div>}
  </div>;
}
