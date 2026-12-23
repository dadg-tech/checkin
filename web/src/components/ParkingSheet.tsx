import { t } from "../lib/i18n.ts";
import { useCallback, useEffect, useId, useState } from "react";
import type { ParkingSession } from "@shared/types";
import { ApiError, getErrorMessage } from "../lib/api.ts";
import { useGarageAccess } from "../lib/garage-access.tsx";
import { useParkingMutation, useParkingQuery } from "../lib/queries.ts";
import { syncTelegramBackButton } from "../lib/telegram.ts";
import { DraggableSheet } from "./DraggableSheet.tsx";
import { ActiveParkingView } from "../features/parking/ActiveParkingView.tsx";
import { ParkingExpenseForm } from "../features/parking/ParkingExpenseForm.tsx";
import { StartParkingForm } from "../features/parking/StartParkingForm.tsx";
import type { Car } from "../features/parking/ParkingControls.tsx";
import "./ParkingSheet.css";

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
        <ActiveParkingView key={active.id} active={active} car={car} canEdit={canEdit} mutation={mutation}
          onShowPhoto={url => setPhoto({ id: active.id, url })} />
      </div>}
      {!photoOpen && finishedPendingExpense?.carId === car.id && canStart && canChangeRecord(finishedPendingExpense.createdBy) &&
        <section className="parking-card">
          <h3>{t("ParkingSheet.parkingEndedRecordTheExpense")}</h3>
          <ParkingExpenseForm key={finishedPendingExpense.id} active={finishedPendingExpense} mutation={mutation}
            onSaved={() => setFinishedPendingExpense(null)} />
          <button type="button" disabled={mutation.isPending} onClick={() => setFinishedPendingExpense(null)}>{t("ParkingSheet.hide")}</button>
        </section>}
      {parking.data && !active && (canStart && !forbidden
        ? <StartParkingForm mutation={mutation} formId={formId} />
        : <p>{t("ParkingSheet.noActiveParking")}</p>)}
    </div>
  </DraggableSheet>;
}
