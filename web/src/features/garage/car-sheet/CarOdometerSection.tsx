import type { Dispatch, RefObject, SetStateAction } from "react";
import { lazy, Suspense, useEffect, useLayoutEffect, useState, type FormEvent } from "react";
import type { UseQueryResult } from "@tanstack/react-query";
import type { CarResponse, Expense, OdometerListResponse, OdometerReading, ServiceLog } from "@shared/types";
import { getErrorMessage, isRetryableWriteError } from "../../../lib/api.ts";
import { useCarScope } from "../../../lib/car-scope.ts";
import { formatDateRu, todayIso } from "../../../lib/date.ts";
import { useGarageAccess } from "../../../lib/garage-access.tsx";
import { generateIdempotencyKey } from "../../../lib/draft.ts";
import { locale, t } from "../../../lib/i18n.ts";
import { formatOdometerKm, parseOdometerKm } from "../../../lib/money.ts";
import { useOfflineQueue } from "../../../lib/offline-queue-context.tsx";
import { useCreateOdometerMutation, useExpenseHistoryQuery, useLatestMileageCapture, useServiceLogsQuery } from "../../../lib/queries.ts";
import { regional } from "../../../lib/regional.ts";
import type { CarSheetFocus } from "../useCarDetails.ts";
import { Icon } from "../../../ui/Icon.tsx";
import { ReadingInput } from "../../../components/ReadingInput.tsx";

const DashboardMileageScan = lazy(() => import("../../../components/DashboardMileageScan.tsx").then(m => ({ default: m.DashboardMileageScan })));

export interface ReadingLinks {
  openExpense: (expense: Expense) => void;
  openService: (log: ServiceLog) => void;
}

function ReadingHistory({ readings, currentYear, links }: {
  readings: OdometerReading[];
  currentYear: number;
  links?: ReadingLinks;
}) {
  const { canChangeExpense, canChangeRecord } = useGarageAccess();
  const { data: service } = useServiceLogsQuery(false);
  const { data: expenses } = useExpenseHistoryQuery(false);
  const groups = new Map<string, OdometerReading[]>();
  for (const reading of readings) {
    const key = reading.recordedDate + "/" + reading.odometerKm;
    const group = groups.get(key);
    if (group) group.push(reading);
    else if (groups.size < 5) groups.set(key, [reading]);
  }

  function source(reading: OdometerReading, expanded = false) {
    const expense = reading.source === "expense" && expenses?.items.find(item => item.id === reading.expenseId);
    const label = reading.captureSource === "home_assistant" ? "Home Assistant"
      : expense && expense.category === "fuel" ? t("ExpenseSheet.fillUp")
        : { expense: t("CarSheet.fromExpense"), service: t("CarSheet.fromService"), manual: t("CarSheet.manual") }[reading.source];
    const content = <>{label}{reading.observedAt && <> · <time dateTime={reading.observedAt}>{new Date(reading.observedAt).toLocaleTimeString(locale)}</time></>}</>;
    if (!expanded || !links) return content;
    const log = reading.source === "service" && service?.items.find(item => item.id === reading.serviceLogId);
    const open = expense && canChangeExpense(expense) ? () => links.openExpense(expense)
      : log && canChangeRecord(log.createdBy) ? () => links.openService(log) : undefined;
    return open ? <button type="button" className="odo-source-link" onClick={open}>
      {content}<Icon name="chevron-right" size={14} />
    </button> : content;
  }

  return Array.from(groups, ([key, group]) => {
    const first = group[0]!;
    const distance = <strong className="tnum">{formatOdometerKm(first.odometerKm)}</strong>;
    const date = formatDateRu(first.recordedDate, currentYear);
    if (group.length === 1) return <div key={key} className="odo-history-row flex items-center justify-between gap-2.5 relative">
      {distance}
      <span className="odo-history-meta">{date} · {source(first)}</span>
    </div>;
    return <details key={key} className="odo-history-row flex items-center justify-between gap-2.5 relative">
      <summary>
        {distance}
        <span className="odo-history-meta">{date} · {t("CarOdometerSection.records")} {group.length}</span>
        <Icon name="chevron-down" size={16} />
      </summary>
      <ul>{group.map(reading => <li key={reading.id}>{source(reading, true)}</li>)}</ul>
    </details>;
  });
}

interface CarOdometerSectionProps {
  open: boolean;
  focusSection: CarSheetFocus;
  readingLinks?: ReadingLinks;
  car: CarResponse;
  odometerQuery: UseQueryResult<OdometerListResponse>;
  readOnly: boolean;
  inputRef: RefObject<HTMLInputElement | null>;
  createOdometer: ReturnType<typeof useCreateOdometerMutation>;
  odometerBusy: boolean;
  setOdometerBusy: Dispatch<SetStateAction<boolean>>;
  onDirtyChange: (dirty: boolean) => void;
  onNotify: (message: string) => void;
}

export function CarOdometerSection({
  open,
  focusSection,
  readingLinks,
  car,
  odometerQuery,
  readOnly,
  inputRef,
  createOdometer,
  odometerBusy,
  setOdometerBusy,
  onDirtyChange,
  onNotify,
}: CarOdometerSectionProps) {
  const { carId } = useCarScope();
  const queue = useOfflineQueue();
  const { data: lastCapture } = useLatestMileageCapture(open && queue.isOnline);
  const [draftMileage, setDraftMileage] = useState<string | null>(null);
  const [queuedMileage, setQueuedMileage] = useState<number | null>(null);
  const odometerInput = draftMileage ?? (car.odometerKm > 0 ? String(car.odometerKm) : "");
  const [odometerError, setOdometerError] = useState<string | null>(null);
  const odometerSaving = createOdometer.isPending || odometerBusy;

  useEffect(() => {
    if (!open) { setDraftMileage(null); setQueuedMileage(null); }
  }, [open]);

  useEffect(() => {
    if (!open) return;
    setOdometerError(null);
  }, [open, focusSection]);

  const parsedOdo = parseOdometerKm(odometerInput);
  const invalidOdometer = odometerInput.trim() !== "" && parsedOdo === null;
  const dirty = draftMileage !== null && (invalidOdometer || parsedOdo !== (queuedMileage ?? (car.odometerKm || null)));
  useLayoutEffect(() => {
    onDirtyChange(open && dirty);
    return () => onDirtyChange(false);
  }, [open, dirty, onDirtyChange]);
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
          setQueuedMileage(parsedOdo);
          onNotify(t("CarSheet.mileageSavedOnThisDeviceFormatOdometerKm", { formatOdometerKm: formatOdometerKm(parsedOdo) }));
        } catch (err) {
          setOdometerError(getErrorMessage(err));
        }
        return;
      }
      try {
        await createOdometer.mutateAsync({ body, idempotencyKey: id });
        setDraftMileage(null);
        setQueuedMileage(null);
        onNotify(t("CarSheet.mileageUpdatedFormatOdometerKm", { formatOdometerKm: formatOdometerKm(parsedOdo) }));
      } catch (err) {
        if (isRetryableWriteError(err)) {
          try {
            await queue.enqueueOdometer({ id, carId, carName: car.name, body, afterFailure: err });
            setQueuedMileage(parsedOdo);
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
        <form className="odo-inline-row flex items-center gap-2" onSubmit={handleOdometerSubmit}>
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
            <button type="submit" className="odo-save-btn min-h-tap shrink-0" disabled={parsedOdo === null || odometerSaving}>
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
            <button type="button" className="sheet-retry-btn min-h-tap shrink-0" disabled={odometerQuery.isFetching}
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
        {readings?.length ? <ReadingHistory readings={readings} currentYear={currentYear}
          links={!readOnly && !odometerSaving && (draftMileage === null || parsedOdo === car.odometerKm) ? readingLinks : undefined} /> : null}
      </div>
    </div>
  );
}
