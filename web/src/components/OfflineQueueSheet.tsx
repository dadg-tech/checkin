import { useId, useState } from "react";
import { t } from "../lib/i18n.ts";
import type { OfflineOperation } from "../lib/offline-queue-model.ts";
import { operationAmountKopecks, operationKindLabel } from "../lib/offline-queue-model.ts";
import { useOfflineQueue } from "../lib/offline-queue-context.tsx";
import { rejectedExpense } from "../lib/offline-queue.ts";
import { useCarScope } from "../lib/car-scope.ts";
import { getCategoryMeta } from "../lib/categories.ts";
import { formatDateRu, todayIso } from "../lib/date.ts";
import { formatKopecks, formatLiters, formatOdometerKm } from "../lib/money.ts";
import { Sheet } from "../ui/Sheet.tsx";
import { AlertDialog } from "../ui/AlertDialog.tsx";

function operationDetails(operation: OfflineOperation): string {
  const { payload } = operation;
  if (payload.kind === "fuel" || payload.kind === "expense") {
    const amount = operationAmountKopecks(operation);
    const category = getCategoryMeta(payload.body.category).label;
    const comment = payload.body.comment?.trim();
    return [
      category,
      amount !== null ? formatKopecks(amount, { currency: payload.body.ledgerCurrency ?? "RUB" }) : null,
      payload.kind === "fuel" && payload.body.liters ? formatLiters(payload.body.liters) : null,
      comment || null,
    ].filter(Boolean).join(" · ");
  }
  if (payload.kind === "odometer") {
    return formatOdometerKm(payload.body.odometerKm);
  }
  if (payload.kind === "savedPlaces") {
    return payload.places.map(place => place.name).join(" · ").slice(0, 160);
  }
  const odometer = payload.odometerKm !== null ? ` · ${formatOdometerKm(payload.odometerKm)}` : "";
  return `${payload.note}${odometer}`;
}

function operationStatus(operation: OfflineOperation, active: boolean) {
  if (active) return { status: "syncing", label: t("OfflineQueueSheet.sending") };
  switch (operation.state.status) {
    case "pending":
      return { status: "pending", label: t("OfflineQueueSheet.pending") };
    case "failed":
      return { status: "failed", label: t("OfflineQueueSheet.notSent") };
    case "synced":
      return { status: "synced", label: t("OfflineQueueSheet.savedToServer") };
  }
}

export function OfflineQueueSheet({ open, onClose, repairAction }: {
  open: boolean;
  onClose: () => void;
  repairAction: (operation: OfflineOperation) => (() => void) | null;
}) {
  const { carId } = useCarScope();
  const { operations, counts, syncing, activeSeqs, isOnline, syncNow, retryOperation, removeOperation } = useOfflineQueue();
  const [confirmId, setConfirmId] = useState<string>();
  const [deleteError, setDeleteError] = useState(false);
  const listId = useId();
  const referenceYear = Number(todayIso().slice(0, 4));
  const ordered = [...operations].sort((a, b) => a.seq - b.seq);
  const confirmOperation = operations.find(operation => operation.id === confirmId);
  const close = () => {
    setConfirmId(undefined);
    setDeleteError(false);
    onClose();
  };

  return (
    <Sheet
      open={open}
      title={t("OfflineQueueSheet.syncQueue")}
      formLayout
      focusOnOpen
      onClose={close}
      leftAction={<button type="button" className="sheet-nav-btn left" onClick={close}>{t("OfflineQueueSheet.close")}</button>}
      rightAction={isOnline && counts.pending > 0 ? (
        <button type="button" className="sheet-nav-btn right" disabled={syncing} onClick={() => void syncNow(true)}>
          {t("OfflineQueueSheet.sendAll")}
        </button>
      ) : undefined}
    >
      <div className="offline-queue-sheet flex flex-col gap-3">
        {deleteError && <p className="sheet-error-box" role="alert">{t("OfflineQueueSheet.couldNotDelete")}</p>}
        <p className="sheet-section-note" role="status">
          {operations.length === 0
            ? t("OfflineQueueSheet.theQueueIsEmptyEntriesSavedOfflineWill")
            : t(`На устройстве: ${counts.pending + counts.failed} · на сервере: ${counts.synced}${isOnline ? "" : " · нет сети"}`, `On device: ${counts.pending + counts.failed} · on server: ${counts.synced}${isOnline ? "" : " · offline"}`)}
        </p>
        {ordered.length > 0 ? (
          <ul className="offline-queue-list flex flex-col gap-2">
            {ordered.map((operation) => {
              const id = `${listId}-${operation.seq}`;
              const summary = `${id}-kind ${id}-meta ${id}-details`;
              const active = activeSeqs.has(operation.seq);
              const state = operationStatus(operation, active);
              const repair = repairAction(operation);
              const reason = operation.state.status === "failed"
                ? operation.state.message
                : operation.state.status === "pending" && operation.state.lastError
                  ? t("OfflineQueueSheet.lastAttemptLastError", { lastError: t("R5Capture.unreachable") })
                  : undefined;
              return (
                <li key={operation.seq} className="offline-queue-row flex flex-col gap-1" data-status={state.status}>
                  <div className="offline-queue-row-head flex items-center justify-between gap-2">
                    <strong id={id + "-kind"} className="offline-queue-kind">{operationKindLabel(operation)}</strong>
                    <span className="offline-queue-status" data-status={state.status}>{state.label}</span>
                  </div>
                  <span id={id + "-meta"} className="offline-queue-meta">
                    {operation.carName} · {formatDateRu(operation.date, referenceYear)}
                  </span>
                  <span id={id + "-details"} className="offline-queue-details">{operationDetails(operation)}</span>
                  {reason ? <span className="offline-queue-reason" role="note">{reason}</span> : null}
                  {operation.carId !== carId && rejectedExpense(operation) && <span className="offline-queue-meta">{t("R5Capture.switchCar")}</span>}
                  {operation.state.status === "failed" || operation.state.status === "pending" ? (
                    <div className="offline-queue-actions flex flex-wrap gap-2">
                      {repair && <button type="button" className="offline-queue-action" disabled={active}
                        id={id + "-repair"} aria-labelledby={`${id}-repair ${summary}`}
                        onClick={repair}>
                        {t("R5Capture.repair")}
                      </button>}
                      {operation.state.status === "failed" && (
                        <button
                          type="button"
                          className="offline-queue-action"
                          id={id + "-retry"} aria-labelledby={`${id}-retry ${summary}`}
                          disabled={!isOnline || active}
                          onClick={() => void retryOperation(operation.seq, operation.id)}
                        >
                          {t("OfflineQueueSheet.retry")}
                        </button>
                      )}
                      <button
                        type="button"
                        className="offline-queue-action danger"
                        id={id + "-delete"} aria-labelledby={`${id}-delete ${summary}`}
                        disabled={active}
                        onClick={() => { setDeleteError(false); setConfirmId(operation.id); }}
                      >
                        {t("OfflineQueueSheet.delete")}
                      </button>
                    </div>
                  ) : null}
                </li>
              );
            })}
          </ul>
        ) : null}
      </div>
      {open && confirmOperation && <AlertDialog
        title={t("OfflineQueueSheet.confirmDelete", {
          entry: `${confirmOperation.carName} · ${operationDetails(confirmOperation).slice(0, 120) || operationKindLabel(confirmOperation)}`,
        })}
        cancelLabel={t("OfflineQueueSheet.keepEntry")}
        confirmLabel={t("OfflineQueueSheet.delete")}
        onCancel={() => setConfirmId(undefined)}
        onConfirm={() => {
          setConfirmId(undefined);
          void removeOperation(confirmOperation.seq, confirmOperation.id)
            .then(removed => { if (!removed) setDeleteError(true); }, () => setDeleteError(true));
        }}
      />}
    </Sheet>
  );
}
