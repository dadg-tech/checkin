import { useEffect, useState } from "react";
import { useOfflineQueue } from "../lib/offline-queue-context.tsx";

interface OfflineBannerProps {
  visible: boolean;
  isOffline: boolean;
  onRetry: () => void;
}

export function OfflineBanner({ visible, isOffline, onRetry }: OfflineBannerProps) {
  if (!visible) {
    return null;
  }

  return (
    <div className="offline-banner" role="status" aria-live="polite">
      <div className="offline-banner-main">
        <span className="offline-dot" aria-hidden="true" />
        <span>
          {isOffline
            ? "Нет интернета. Записи появятся, как только вернётся сеть."
            : "Нет связи с сервером. Проверьте интернет и нажмите «Обновить»."}
        </span>
      </div>
      <button type="button" className="offline-retry-btn" onClick={onRetry}>
        Обновить
      </button>
    </div>
  );
}

export function OfflineQueueBanner({
  isOnline,
  connectionIssue,
  onOpenQueue,
  onRetry,
}: {
  isOnline: boolean;
  connectionIssue: boolean;
  onOpenQueue: () => void;
  onRetry: () => void;
}) {
  const { operations, counts, syncing, activeSeqs, lastSyncedAt } = useOfflineQueue();
  const failedOperation = [...operations].reverse().find((operation) => operation.state.status === "failed");
  const pending = counts.pending;
  const failed = counts.failed;
  const latestSyncedAt = operations.reduce(
    (latest, operation) => operation.state.status === "synced"
      ? Math.max(latest, operation.state.syncedAt)
      : latest,
    lastSyncedAt ?? 0,
  );
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (latestSyncedAt <= 0) return;
    const remaining = Math.max(0, 20_000 - (Date.now() - latestSyncedAt));
    const timer = window.setTimeout(() => setNow(Date.now()), remaining + 50);
    return () => window.clearTimeout(timer);
  }, [latestSyncedAt]);
  const syncedRecently = pending === 0 && failed === 0 && !syncing && latestSyncedAt > 0 &&
    now - latestSyncedAt < 20_000;
  const hasWork = pending > 0 || failed > 0 || syncing || syncedRecently || activeSeqs.size > 0;
  const visible = hasWork || !isOnline || connectionIssue;
  if (!visible) return null;

  let status: "syncing" | "failed" | "pending" | "synced" | "offline" = "offline";
  let message: string;
  if (syncing || activeSeqs.size > 0) {
    status = "syncing";
    message = "Отправляется…";
  } else if (failed > 0) {
    status = "failed";
    const reason = failedOperation?.state.status === "failed" ? failedOperation.state.message : undefined;
    message = `Не отправлено · ${failed}${reason ? ` · ${reason}` : ""}`;
  } else if (pending > 0) {
    status = "pending";
    message = isOnline
      ? `Ждёт отправки · ${pending}`
      : `Ждёт отправки · ${pending}. Отправим, когда появится связь.`;
  } else if (syncedRecently) {
    status = "synced";
    message = "Сохранено на сервере";
  } else if (!isOnline) {
    message = "Нет интернета. Заправку, расход, пробег и симптом можно сохранить на устройстве — отправим, когда появится связь.";
  } else {
    message = "Нет связи с сервером. Записи можно сохранить на устройстве — отправим, когда сервер ответит.";
  }

  return (
    <div className="offline-banner" data-status={status} role="status" aria-live="polite">
      <div className="offline-banner-main">
        <span className="offline-dot" aria-hidden="true" />
        <span>{message}</span>
      </div>
      {hasWork ? (
        <button type="button" className="offline-retry-btn" onClick={onOpenQueue}>
          Очередь
        </button>
      ) : (
        <button type="button" className="offline-retry-btn" onClick={onRetry}>
          Обновить
        </button>
      )}
    </div>
  );
}
