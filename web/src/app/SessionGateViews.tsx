import { BrandMark, Icon } from "../ui/Icon.tsx";
import { type ReactNode, useLayoutEffect, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import type { CarsResponse } from "@shared/types";
import { OfflineBanner } from "../components/OfflineBanner.tsx";
import { SupportLink } from "../components/TelegramLink.tsx";
import { t } from "../lib/i18n.ts";
import { carsKey, createCarScope } from "../lib/car-scope.ts";
import { currentMonthIso } from "../lib/date.ts";
import { initialCar, loadRememberedCar, parseGarageDeepLink } from "../lib/garage-link.ts";
import { carOptions, summaryOptions } from "../lib/queries.ts";
import type { DadgNotice } from "./useAuthParams.ts";

const loadingShell = <div className="loading-shell" role="status">{t("SessionGate.loading")}</div>;

export function SessionLoadingView() {
  return (
    <div className="app-stage flex justify-center">
      <div className="app-viewport relative flex flex-col">
        <div className="app-canvas relative min-h-0 flex flex-col">
          <main className="app-scroll">
            <div className="app-scroll-inner" style={{ paddingTop: "32px" }}>
              {loadingShell}
            </div>
          </main>
        </div>
      </div>
    </div>
  );
}

interface SessionOfflineViewProps {
  isOnline: boolean;
  onRetryConnection: () => void;
  onRetry: () => void;
}

export function SessionOfflineView({ isOnline, onRetryConnection, onRetry }: SessionOfflineViewProps) {
  return (
    <div className="app-stage flex justify-center">
      <div className="app-viewport relative flex flex-col">
        <div className="app-canvas relative min-h-0 flex flex-col" data-has-offline="true">
          <OfflineBanner
            visible
            isOffline={!isOnline}
            onRetry={onRetryConnection}
          />
          <main className="auth-screen">
            <div className="auth-card">
              <div className="auth-brand grid gap-2">
                <BrandMark />
                <h1 className="auth-title">{t("SessionGate.checkIn")}</h1>
                <p className="auth-subtitle">
                  {!isOnline
                    ? t("SessionGate.youAreOfflineYourRecordsWillBeAvailable")
                    : t("SessionGate.couldNotReachTheGarageCheckYourConnection")}
                </p>
              </div>
              <button
                type="button"
                className="auth-primary-btn"
                onClick={onRetry}
              >
                {t("SessionGate.retry")}
              </button>
              <SupportLink source="login" />
            </div>
          </main>
        </div>
      </div>
    </div>
  );
}

interface DadgNoticeBannerProps {
  notice: DadgNotice;
  onDismiss: () => void;
}

export function DadgNoticeBanner({ notice, onDismiss }: DadgNoticeBannerProps) {
  return (
    <div
      className="dadg-notice flex items-center gap-3"
      data-status={notice === "dadg_linked" ? "success" : "error"}
      role={notice === "dadg_linked" ? "status" : "alert"}
    >
      <span>
        {notice === "dadg_linked"
          ? t("SessionGate.dadgIdLinkedSuccess")
          : notice === "dadg_taken"
            ? t("SessionGate.thisDadgIdIsAlreadyLinkedToAnotherAccount")
            : t("SessionGate.thisAccountAlreadyHasAnotherDadgIdLinked")}
      </span>
      <button
        type="button"
        className="dadg-notice-dismiss grid place-items-center min-h-tap shrink-0"
        onClick={onDismiss}
        aria-label={t("SessionGate.dismiss")}
      >
        <Icon name="close" size={18} />
      </button>
    </div>
  );
}

// Mount only after identity, consent and transfer checks. Start the scoped
// requests before rendering the workspace, even if its module is already warm.
export function GarageBootstrap({ userId, startParam, children }: {
  userId: number;
  startParam: string | null;
  children?: ReactNode;
}) {
  const client = useQueryClient();
  const [started, setStarted] = useState(false);
  useLayoutEffect(() => {
    if (started) return;
    setStarted(true);
    const list = client.getQueryData<CarsResponse>(carsKey(userId));
    if (!list) return;
    const link = parseGarageDeepLink(window.location.search, startParam);
    const { selected } = initialCar(list.cars, link, loadRememberedCar(userId));
    if (!selected) return;
    const scope = createCarScope(userId, selected.id);
    void client.prefetchQuery(carOptions(scope));
    if (!link?.tab) void client.prefetchQuery(summaryOptions(scope, currentMonthIso()));
  }, [client, userId, startParam, started]);
  return started && children ? children : loadingShell;
}
