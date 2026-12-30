import type { ComponentProps, ReactNode } from "react";
import { t } from "../lib/i18n.ts";
import { AccessBanner } from "../components/AccessBanner.tsx";
import { OfflineBanner } from "../components/OfflineBanner.tsx";
import { GarageAccessProvider } from "../lib/garage-access.tsx";
import { getErrorMessage } from "../lib/api.ts";
import type { useGarageSelection } from "../features/garage/useGarageSelection.ts";

export const loadingShell = (
  <div className="loading-shell" role="status" aria-busy="true">
    <span className="sr-only">{t("App.loading")}</span>
    <div className="skeleton-stack flex flex-col gap-3" aria-hidden="true">
      <div className="skeleton-card skeleton-hero" />
      <div className="skeleton-row-pair grid grid-cols-2 gap-3">
        <div className="skeleton-card" />
        <div className="skeleton-card" />
      </div>
      <div className="skeleton-card skeleton-list" />
    </div>
  </div>
);

interface GarageEmptyStateProps {
  accessValue: ComponentProps<typeof GarageAccessProvider>["value"];
  connectionIssue: boolean;
  isOnline: boolean;
  onRetryConnection: () => void;
  showLinkError: boolean;
  carsQuery: ReturnType<typeof useGarageSelection>["carsQuery"];
  renderProfile: () => ReactNode;
}

export function GarageEmptyState({
  accessValue,
  connectionIssue,
  isOnline,
  onRetryConnection,
  showLinkError,
  carsQuery,
  renderProfile,
}: GarageEmptyStateProps) {
  return (
    <GarageAccessProvider value={accessValue}>
      <div className="app-stage flex justify-center">
        <div className="app-viewport relative flex flex-col">
          <div className="app-canvas relative min-h-0 flex flex-col" data-has-offline={connectionIssue}>
            <OfflineBanner visible={connectionIssue} isOffline={!isOnline} onRetry={onRetryConnection} />
            <AccessBanner />
            <main className="app-scroll">
              <div className="app-scroll-inner garage-empty">
                <h1 className="chrome-title">{t("App.garage")}</h1>
                {showLinkError && <p className="garage-notice" role="status">{t("App.thisCarIsUnavailableInYourGarage")}</p>}
                {!carsQuery.data && (!isOnline || carsQuery.isError) ? (
                  <section className="empty-state" aria-labelledby="garage-unavailable">
                    <h2 className="empty-state-title" id="garage-unavailable">
                      {t(isOnline ? "App.couldNotLoadCars" : "App.garageUnavailableOffline")}
                    </h2>
                    <p className="empty-state-sub" role="status">
                      {isOnline ? getErrorMessage(carsQuery.error) : t("App.yourRecordsWillBeAvailableWhenYouReconnect")}
                    </p>
                    {isOnline && (
                      <button type="button" className="empty-cta" disabled={carsQuery.isFetching} onClick={() => void carsQuery.refetch()}>
                        {t("App.retry")}
                      </button>
                    )}
                  </section>
                ) : null}
                {isOnline && carsQuery.isLoading ? loadingShell : renderProfile()}
              </div>
            </main>
          </div>
        </div>
      </div>
    </GarageAccessProvider>
  );
}
