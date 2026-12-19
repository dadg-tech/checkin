import type { OfflineOperation } from "../lib/offline-queue-model.ts";
import { operationAmountKopecks, operationKindLabel } from "../lib/offline-queue-model.ts";
import { useOfflineQueue } from "../lib/offline-queue-context.tsx";
import { getCategoryMeta } from "../lib/categories.ts";
import { formatDateRu, todayIso } from "../lib/date.ts";
import { formatKopecks, formatOdometerKm } from "../lib/money.ts";
import { DraggableSheet } from "./DraggableSheet.tsx";

function operationDetails(operation: OfflineOperation): string {
  const { payload } = operation;
  if (payload.kind === "fuel" || payload.kind === "expense") {
    const amount = operationAmountKopecks(operation);
    const category = getCategoryMeta(payload.body.category).label;
    const comment = payload.body.comment?.trim();
    return [
      category,
      amount !== null ? formatKopecks(amount) : null,
      payload.kind === "fuel" && payload.body.liters ? `${payload.body.liters} л` : null,
      comment || null,
    ].filter(Boolean).join(" · ");
  }
  if (payload.kind === "odometer") {
    return formatOdometerKm(payload.body.odometerKm);
  }
  const odometer = payload.odometerKm !== null ? ` · ${formatOdometerKm(payload.odometerKm)}` : "";
  return `${payload.note}${odometer}`;
}

function operationStatus(operation: OfflineOperation, active: boolean) {
  if (active) return { status: "syncing", label: "Отправляется…" };
  switch (operation.state.status) {
    case "pending":
      return { status: "pending", label: "Ждёт отправки" };
    case "failed":
      return { status: "failed", label: "Не отправлено" };
    case "synced":
      return { status: "synced", label: "Сохранено на сервере" };
  }
}

export function OfflineQueueSheet({ open, onClose }: { open: boolean; onClose: () => void }) {
  const { operations, counts, syncing, activeSeqs, isOnline, syncNow, retryOperation, removeOperation } = useOfflineQueue();
  const referenceYear = Number(todayIso().slice(0, 4));
  const ordered = [...operations].sort((a, b) => a.seq - b.seq);

  return (
    <DraggableSheet
      open={open}
      title="Очередь отправки"
      formLayout
      focusOnOpen
      onClose={onClose}
      leftAction={<button type="button" className="sheet-nav-btn left" onClick={onClose}>Закрыть</button>}
      rightAction={isOnline && counts.pending > 0 ? (
        <button type="button" className="sheet-nav-btn right" disabled={syncing} onClick={() => void syncNow(true)}>
          Отправить все
        </button>
      ) : undefined}
    >
      <div className="offline-queue-sheet">
        <p className="sheet-section-note" role="status">
          {operations.length === 0
            ? "Очередь пуста. Записи, сохранённые без интернета, появятся здесь."
            : `На устройстве: ${counts.pending + counts.failed} · на сервере: ${counts.synced}${isOnline ? "" : " · нет сети"}`}
        </p>
        {ordered.length > 0 ? (
          <ul className="offline-queue-list">
            {ordered.map((operation) => {
              const active = activeSeqs.has(operation.seq);
              const state = operationStatus(operation, active);
              const reason = operation.state.status === "failed"
                ? operation.state.message
                : operation.state.status === "pending" && operation.state.lastError
                  ? `Последняя попытка: ${operation.state.lastError}`
                  : undefined;
              return (
                <li key={operation.seq} className="offline-queue-row" data-status={state.status}>
                  <div className="offline-queue-row-head">
                    <strong className="offline-queue-kind">{operationKindLabel(operation)}</strong>
                    <span className="offline-queue-status" data-status={state.status}>{state.label}</span>
                  </div>
                  <span className="offline-queue-meta">
                    {operation.carName} · {formatDateRu(operation.date, referenceYear)}
                  </span>
                  <span className="offline-queue-details">{operationDetails(operation)}</span>
                  {reason ? <span className="offline-queue-reason" role="note">{reason}</span> : null}
                  {operation.state.status === "failed" || operation.state.status === "pending" ? (
                    <div className="offline-queue-actions">
                      {operation.state.status === "failed" ? (
                        <button
                          type="button"
                          className="offline-queue-action"
                          disabled={!isOnline || active}
                          onClick={() => void retryOperation(operation.seq)}
                        >
                          Повторить
                        </button>
                      ) : (
                        <button
                          type="button"
                          className="offline-queue-action"
                          disabled={!isOnline || active}
                          onClick={() => void syncNow(true)}
                        >
                          Отправить сейчас
                        </button>
                      )}
                      <button
                        type="button"
                        className="offline-queue-action danger"
                        disabled={active}
                        onClick={() => void removeOperation(operation.seq)}
                      >
                        Удалить
                      </button>
                    </div>
                  ) : null}
                </li>
              );
            })}
          </ul>
        ) : null}
      </div>
    </DraggableSheet>
  );
}
