import { useEffect, useState } from "react";
import { t } from "../lib/i18n.ts";
import { useOfflineQueue } from "../lib/offline-queue-context.tsx";
import { Icon } from "../ui/Icon.tsx";
import { OfflineStatus } from "./OfflineBanner.tsx";

function queueStatus({ activeSeqs, syncing, counts, operations }: ReturnType<typeof useOfflineQueue>, online: boolean, recent: boolean) {
  const { failed, pending } = counts;
  if (syncing || activeSeqs.size) return { status: "syncing", message: t("OfflineBanner.sending") } as const;
  if (failed) {
    let reason: string | undefined;
    for (const { state } of operations) if (state.status === "failed") reason = state.message;
    return { status: "failed", message: `${t("OfflineBanner.notSent")} · ${failed}${reason ? ` · ${reason}` : ""}` } as const;
  }
  if (pending) return {
    status: "pending",
    message: t(online ? "OfflineBanner.pendingPending" : "OfflineBanner.pendingOffline", { pending }),
  } as const;
  return recent ? { status: "synced", message: t("OfflineBanner.savedToServer") } as const : null;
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
  const queue = useOfflineQueue();
  const { operations, lastSyncedAt } = queue;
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
  const status = queueStatus(queue, isOnline, latestSyncedAt > 0 && now - latestSyncedAt < 20_000);
  if (status) return <OfflineStatus {...status} action={t("OfflineBanner.queue")} onClick={onOpenQueue} />;
  if (isOnline && !connectionIssue) return null;
  return (
    <div className="offline-banner shrink-0" data-status="offline" role="status">
      <details>
        <summary className="offline-banner-main flex items-center gap-2 min-h-tap">
          <span className="offline-dot" aria-hidden="true" />
          <span className="flex-1 min-w-0 wrap-anywhere">{isOnline ? t("OfflineBanner.unreachable") : t("OfflineBanner.offline")}</span>
          <Icon name="chevron-down" size={16} />
        </summary>
        <p className="m-0">{isOnline
          ? t("OfflineBanner.serverUnavailableSaveRecordsOnThisDeviceFor")
          : t("OfflineBanner.offlineSaveFillUpsExpensesMileageAndSymptoms")}</p>
        <button type="button" className="offline-retry-btn min-h-tap" onClick={onRetry}>
          {t("OfflineBanner.refresh")}
        </button>
      </details>
    </div>
  );
}
