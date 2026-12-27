import type { Dispatch, RefObject, SetStateAction } from "react";
import { lazy, Suspense, useEffect, useState, type FormEvent } from "react";
import type { UseQueryResult } from "@tanstack/react-query";
import type { CarResponse, OdometerListResponse } from "@shared/types";
import { getErrorMessage, isRetryableWriteError } from "../../../lib/api.ts";
import { useCarScope } from "../../../lib/car-scope.ts";
import { formatDateRu, todayIso } from "../../../lib/date.ts";
import { generateIdempotencyKey } from "../../../lib/draft.ts";
import { locale, t } from "../../../lib/i18n.ts";
import { formatOdometerKm, parseOdometerKm } from "../../../lib/money.ts";
import { useOfflineQueue } from "../../../lib/offline-queue-context.tsx";
import { useCreateOdometerMutation, useLatestMileageCapture } from "../../../lib/queries.ts";
import { regional } from "../../../lib/regional.ts";
import type { CarSheetFocus } from "../useCarDetails.ts";
import { Icon } from "../../../components/Icons.tsx";
import { ReadingInput } from "../../../components/ReadingInput.tsx";

const DashboardMileageScan = lazy(() => import("../../../components/DashboardMileageScan.tsx").then(m => ({ default: m.DashboardMileageScan })));

interface CarOdometerSectionProps {
  open: boolean;
  focusSection: CarSheetFocus;
  car: CarResponse;
  odometerQuery: UseQueryResult<OdometerListResponse>;
  readOnly: boolean;
  inputRef: RefObject<HTMLInputElement | null>;
  createOdometer: ReturnType<typeof useCreateOdometerMutation>;
  odometerBusy: boolean;
  setOdometerBusy: Dispatch<SetStateAction<boolean>>;
  onNotify: (message: string) => void;
}

export function CarOdometerSection({
  open,
  focusSection,
  car,
  odometerQuery,
  readOnly,
  inputRef,
  createOdometer,
  odometerBusy,
  setOdometerBusy,
  onNotify,
}: CarOdometerSectionProps) {
  const { carId } = useCarScope();
  const queue = useOfflineQueue();
  const { data: lastCapture } = useLatestMileageCapture(open && queue.isOnline);
  const [draftMileage, setDraftMileage] = useState<string | null>(null);
  const odometerInput = draftMileage ?? (car.odometerKm > 0 ? String(car.odometerKm) : "");
  const [odometerError, setOdometerError] = useState<string | null>(null);
  const odometerSaving = createOdometer.isPending || odometerBusy;

  useEffect(() => {
    if (!open) setDraftMileage(null);
  }, [open]);

  useEffect(() => {
    if (!open) return;
    setOdometerError(null);
  }, [open, focusSection]);

  const parsedOdo = parseOdometerKm(odometerInput);
  const invalidOdometer = odometerInput.trim() !== "" && parsedOdo === null;
  const readings = odometerQuery.data?.items;
  const currentYear = Number(todayIso().slice(0, 4));

  async function handleOdometerSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (readOnly || odometerSaving || parsedOdo === null) return;
    setOdometerBusy(true);
    setOdometerError(null);
    const id = generateIdempotencyKey();
    const body = { odometerKm: parsedOdo, recordedDate: todayIso() };
    const offlineNow = !queue.isOnline || (typeof navigator !== "undefined" && navigator.onLine === false);
    try {
      if (offlineNow) {
        try {
          await queue.enqueueOdometer({ id, carId, carName: car.name, body });
          onNotify(t("CarSheet.mileageSavedOnThisDeviceFormatOdometerKm", { formatOdometerKm: formatOdometerKm(parsedOdo) }));
        } catch (err) {
          setOdometerError(getErrorMessage(err));
        }
        return;
      }
      try {
        await createOdometer.mutateAsync({ body, idempotencyKey: id });
        setDraftMileage(null);
        onNotify(t("CarSheet.mileageUpdatedFormatOdometerKm", { formatOdometerKm: formatOdometerKm(parsedOdo) }));
      } catch (err) {
        if (isRetryableWriteError(err)) {
          try {
            await queue.enqueueOdometer({ id, carId, carName: car.name, body, afterFailure: err });
            onNotify(t("CarSheet.mileageSavedOnThisDeviceFormatOdometerKm", { formatOdometerKm: formatOdometerKm(parsedOdo) }));
            return;
          } catch (queueError) {
            setOdometerError(getErrorMessage(queueError));
            return;
          }
        }
        setOdometerError(getErrorMessage(err));
      }
    } finally {
      setOdometerBusy(false);
    }
  }

  return (
    <div>
      <h3 className="form-group-label car-odometer-heading">
        <span><Icon name="gauge" size={17} /> {regional.distance === "mi" ? t("CarSheet.mileageMi") : t("CarSheet.mileageKm")}</span>
        {car.odometerUpdatedAt ? (
          <span>{t("CarSheet.lastReading")} {formatDateRu(car.odometerUpdatedAt, currentYear)}</span>
        ) : null}
      </h3>
      <div className="form-group">
        <form className="odo-inline-row" onSubmit={handleOdometerSubmit}>
          <label htmlFor="car-odo-input" className="sr-only">
            {regional.distance === "mi" ? t("CarSheet.currentMileageMi") : t("CarSheet.currentMileageInKilometers")}
          </label>
          <ReadingInput unit={regional.distance}
            ref={inputRef}
            id="car-odo-input"
            type="text"
            inputMode="numeric"
            enterKeyHint="done"
            placeholder={readOnly ? "—" : regional.distance === "mi" ? "52 320" : "84 200"}
            disabled={readOnly}
            readOnly={odometerSaving}
            aria-invalid={invalidOdometer || undefined}
            aria-describedby={invalidOdometer || odometerError ? "car-odo-error" : undefined}
            value={odometerInput}
            onReading={(reading) => {
              setDraftMileage(reading);
              setOdometerError(null);
            }}
          />
          {!readOnly && (
            <button type="submit" className="odo-save-btn" disabled={parsedOdo === null || odometerSaving}>
              {odometerSaving ? t("CarSheet.saving") : t("CarSheet.update")}
            </button>
          )}
        </form>

        {open && !readOnly && <Suspense fallback={null}>
          <DashboardMileageScan key={carId} minimum={car.odometerKm} disabled={odometerSaving}
            onConfirm={km => {
              setDraftMileage(String(km));
              setOdometerError(null);
            }} />
        </Suspense>}
        {lastCapture?.odometerKm != null && <p className="maintenance-note">
          {t("CarOdometerSection.lastHomeAssistantReading")} · {formatOdometerKm(lastCapture.odometerKm)} ·{" "}
          <time dateTime={lastCapture.observedAt}>{new Date(lastCapture.observedAt).toLocaleString(locale)}</time>
        </p>}
        {(invalidOdometer || odometerError) && (
          <p className="car-field-error" role="alert" id="car-odo-error">
            {odometerError ?? (regional.distance === "mi"
              ? t("draft.checkTheOdometerReadingInMiles")
              : t("CarSheet.enterAWholeNumberFrom1To9"))}
          </p>
        )}
        {odometerQuery.isError && (
          <div className="sheet-error-box" role="alert">
            {t("CarSheet.couldNotLoadMileageHistory")}
            <button type="button" className="sheet-retry-btn" disabled={odometerQuery.isFetching}
              onClick={() => void odometerQuery.refetch()}>{t("CarSheet.retry")}</button>
          </div>
        )}
        {queue.operations.filter((operation) => operation.carId === carId &&
          operation.payload.kind === "odometer" && operation.state.status !== "synced").map((operation) => (
          <p key={operation.seq} className="maintenance-note" role="status">
            {operation.payload.kind === "odometer"
              ? `${formatOdometerKm(operation.payload.body.odometerKm)} · ${
                operation.state.status === "failed" ? t("CarSheet.unsent") : t("CarSheet.pending")
              }`
              : null}
          </p>
        ))}

        {!odometerQuery.isError && (!readings || !readings.length) && (
          <p className="pwa-hint-cell" role="status">
            {t(readings ? "CarSheet.noMileageReadings"
              : queue.isOnline ? "CarSheet.loadingMileageHistory" : "CarSheet.mileageHistoryOffline")}
          </p>
        )}
        {readings?.slice(0, 5).map((reading) => (
          <div key={reading.id} className="odo-history-row">
            <span className="tnum" style={{ fontWeight: 600 }}>
              {formatOdometerKm(reading.odometerKm)}
            </span>
            <span className="odo-history-meta">
              {formatDateRu(reading.recordedDate, currentYear)} ·{" "}
              {reading.captureSource === "home_assistant" ? "Home Assistant"
                : { expense: t("CarSheet.fromExpense"), service: t("CarSheet.fromService"), manual: t("CarSheet.manual") }[reading.source]}
              {reading.observedAt && <> · <time dateTime={reading.observedAt}>{new Date(reading.observedAt).toLocaleTimeString(locale)}</time></>}
            </span>
          </div>
        ))}
      </div>
    </div>
  );
}
