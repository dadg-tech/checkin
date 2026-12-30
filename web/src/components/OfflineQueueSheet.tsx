import { t } from "../lib/i18n.ts";
import type { OfflineOperation } from "../lib/offline-queue-model.ts";
import { operationAmountKopecks, operationKindLabel } from "../lib/offline-queue-model.ts";
import { useOfflineQueue } from "../lib/offline-queue-context.tsx";
import { getCategoryMeta } from "../lib/categories.ts";
import { formatDateRu, todayIso } from "../lib/date.ts";
import { formatKopecks, formatLiters, formatOdometerKm } from "../lib/money.ts";
import { Sheet } from "../ui/Sheet.tsx";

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

export function OfflineQueueSheet({ open, onClose }: { open: boolean; onClose: () => void }) {
  const { operations, counts, syncing, activeSeqs, isOnline, syncNow, retryOperation, removeOperation } = useOfflineQueue();
  const referenceYear = Number(todayIso().slice(0, 4));
  const ordered = [...operations].sort((a, b) => a.seq - b.seq);

  return (
    <Sheet
      open={open}
      title={t("OfflineQueueSheet.syncQueue")}
      formLayout
      focusOnOpen
      onClose={onClose}
      leftAction={<button type="button" className="sheet-nav-btn left" onClick={onClose}>{t("OfflineQueueSheet.close")}</button>}
      rightAction={isOnline && counts.pending > 0 ? (
        <button type="button" className="sheet-nav-btn right" disabled={syncing} onClick={() => void syncNow(true)}>
          {t("OfflineQueueSheet.sendAll")}
        </button>
      ) : undefined}
    >
      <div className="offline-queue-sheet flex flex-col gap-3">
        <p className="sheet-section-note" role="status">
          {operations.length === 0
            ? t("OfflineQueueSheet.theQueueIsEmptyEntriesSavedOfflineWill")
            : t(`На устройстве: ${counts.pending + counts.failed} · на сервере: ${counts.synced}${isOnline ? "" : " · нет сети"}`, `On device: ${counts.pending + counts.failed} · on server: ${counts.synced}${isOnline ? "" : " · offline"}`)}
        </p>
        {ordered.length > 0 ? (
          <ul className="offline-queue-list flex flex-col gap-2">
            {ordered.map((operation) => {
              const active = activeSeqs.has(operation.seq);
              const state = operationStatus(operation, active);
              const reason = operation.state.status === "failed"
                ? operation.state.message
                : operation.state.status === "pending" && operation.state.lastError
                  ? t("OfflineQueueSheet.lastAttemptLastError", { lastError: operation.state.lastError })
                  : undefined;
              return (
                <li key={operation.seq} className="offline-queue-row flex flex-col gap-1" data-status={state.status}>
                  <div className="offline-queue-row-head flex items-center justify-between gap-2">
                    <strong className="offline-queue-kind">{operationKindLabel(operation)}</strong>
                    <span className="offline-queue-status" data-status={state.status}>{state.label}</span>
                  </div>
                  <span className="offline-queue-meta">
                    {operation.carName} · {formatDateRu(operation.date, referenceYear)}
                  </span>
                  <span className="offline-queue-details">{operationDetails(operation)}</span>
                  {reason ? <span className="offline-queue-reason" role="note">{reason}</span> : null}
                  {operation.state.status === "failed" || operation.state.status === "pending" ? (
                    <div className="offline-queue-actions flex flex-wrap gap-2">
                      {operation.state.status === "failed" ? (
                        <button
                          type="button"
                          className="offline-queue-action"
                          disabled={!isOnline || active}
                          onClick={() => void retryOperation(operation.seq)}
                        >
                          {t("OfflineQueueSheet.retry")}
                        </button>
                      ) : (
                        <button
                          type="button"
                          className="offline-queue-action"
                          disabled={!isOnline || active}
                          onClick={() => void syncNow(true)}
                        >
                          {t("OfflineQueueSheet.sendNow")}
                        </button>
                      )}
                      <button
                        type="button"
                        className="offline-queue-action danger"
                        disabled={active}
                        onClick={() => void removeOperation(operation.seq)}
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
    </Sheet>
  );
}
