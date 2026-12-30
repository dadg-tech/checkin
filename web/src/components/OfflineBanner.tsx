import { t } from "../lib/i18n.ts";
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
    <div className="offline-banner flex items-center justify-between gap-2.5 shrink-0" role="status" aria-live="polite">
      <div className="offline-banner-main flex items-center gap-2 min-w-0">
        <span className="offline-dot" aria-hidden="true" />
        <span>
          {isOffline
            ? t("OfflineBanner.offlineRecordsWillAppearWhenYouReconnect")
            : t("OfflineBanner.serverUnavailableCheckYourConnectionAndTapRefresh")}
        </span>
      </div>
      <button type="button" className="offline-retry-btn min-h-tap shrink-0" onClick={onRetry}>
        {t("OfflineBanner.refresh")}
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
    message = t("OfflineBanner.sending");
  } else if (failed > 0) {
    status = "failed";
    const reason = failedOperation?.state.status === "failed" ? failedOperation.state.message : undefined;
    message = `${t("OfflineBanner.notSent")} · ${failed}${reason ? ` · ${reason}` : ""}`;
  } else if (pending > 0) {
    status = "pending";
    message = isOnline
      ? t("OfflineBanner.pendingPending", { pending: pending })
      : t("OfflineBanner.pendingPendingSyncResumesWhenYouReconnect", { pending: pending });
  } else if (syncedRecently) {
    status = "synced";
    message = t("OfflineBanner.savedToServer");
  } else if (!isOnline) {
    message = t("OfflineBanner.offlineSaveFillUpsExpensesMileageAndSymptoms");
  } else {
    message = t("OfflineBanner.serverUnavailableSaveRecordsOnThisDeviceFor");
  }

  return (
    <div className="offline-banner flex items-center justify-between gap-2.5 shrink-0" data-status={status} role="status" aria-live="polite">
      <div className="offline-banner-main flex items-center gap-2 min-w-0">
        <span className="offline-dot" aria-hidden="true" />
        <span>{message}</span>
      </div>
      {hasWork ? (
        <button type="button" className="offline-retry-btn min-h-tap shrink-0" onClick={onOpenQueue}>
          {t("OfflineBanner.queue")}
        </button>
      ) : (
        <button type="button" className="offline-retry-btn min-h-tap shrink-0" onClick={onRetry}>
          {t("OfflineBanner.refresh")}
        </button>
      )}
    </div>
  );
}
