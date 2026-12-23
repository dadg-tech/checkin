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
    <div className="skeleton-stack" aria-hidden="true">
      <div className="skeleton-card skeleton-hero" />
      <div className="skeleton-row-pair">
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
    <div className="app-stage">
      <div className="app-viewport">
        <div className="app-canvas" data-has-offline={connectionIssue}>
          <OfflineBanner visible={connectionIssue} isOffline={!isOnline} onRetry={onRetryConnection} />
          <AccessBanner />
          <main className="app-scroll">
            <div className="app-scroll-inner garage-empty">
              <h1 className="chrome-title">{t("App.checkIn")}</h1>
              {showLinkError ? <p role="status">{t("App.thisCarIsUnavailableInYourGarage")}</p> : null}
              {!carsQuery.data && carsQuery.isError ? (
                <div className="empty-state">
                  <div className="empty-state-title">{t("App.couldNotLoadCars")}</div>
                  <div className="empty-state-sub">{getErrorMessage(carsQuery.error)}</div>
                  <button type="button" className="empty-cta" onClick={() => void carsQuery.refetch()}>
                    {t("App.retry")}
                  </button>
                </div>
              ) : null}
              {carsQuery.isLoading ? loadingShell : renderProfile()}
            </div>
          </main>
        </div>
      </div>
    </div>
    </GarageAccessProvider>
  );
}
