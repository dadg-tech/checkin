import { t } from "../lib/i18n.ts";

interface OfflineBannerProps {
  visible: boolean;
  isOffline: boolean;
  onRetry: () => void;
}

export function OfflineBanner({ visible, isOffline, onRetry }: OfflineBannerProps) {
  if (!visible) return null;
  const message = isOffline
    ? t("OfflineBanner.offlineRecordsWillAppearWhenYouReconnect")
    : t("OfflineBanner.serverUnavailableCheckYourConnectionAndTapRefresh");
  return <OfflineStatus message={message} action={t("OfflineBanner.refresh")} onClick={onRetry} />;
}

export function OfflineStatus({ message, action, onClick, status }: {
  message: string;
  action: string;
  onClick: () => void;
  status?: "syncing" | "failed" | "pending" | "synced";
}) {
  return (
    <div className="offline-banner flex items-center justify-between gap-2.5 shrink-0" data-status={status} role="status" aria-live="polite">
      <div className="offline-banner-main flex items-center gap-2 min-w-0">
        <span className="offline-dot" aria-hidden="true" />
        <span>{message}</span>
      </div>
      <button type="button" className="offline-retry-btn min-h-tap shrink-0" onClick={onClick}>
        {action}
      </button>
    </div>
  );
}
