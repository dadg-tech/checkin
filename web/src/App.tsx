import { Suspense, lazy, useLayoutEffect, useMemo, useRef, useState } from "react";
import { LazyPanel } from "./components/ChunkBoundary.tsx";
import { usePageEscape } from "./ui/usePageEscape.ts";
import { CarWorkspace, type WorkspaceSessionProps } from "./app/CarWorkspace.tsx";
import { GarageEmptyState, loadingShell } from "./app/GarageEmptyState.tsx";
import type { ProfileSection } from "./components/UserProfile.tsx";
import { useSessionDrafts } from "./features/expenses/useExpenseForms.ts";
import { useGarageSelection } from "./features/garage/useGarageSelection.ts";
import { isConnectionError } from "./lib/api.ts";
import { t } from "./lib/i18n.ts";
import { CarScopeContext } from "./lib/car-scope.ts";
import { GarageAccessProvider, accountReadOnly, carAccessState, useGarageAccess } from "./lib/garage-access.tsx";
import { setWorkspaceCurrency } from "./lib/money.ts";
import type { TabId } from "./lib/tab-memory.ts";
import "./styles/garage.css";

const loadGaragePanel = () =>
  import("./components/GaragePanel.tsx").then((m) => ({ default: m.GaragePanel }));
const UserProfile = lazy(() => import("./components/UserProfile.tsx").then(m => ({ default: m.UserProfile })));
const GaragePortfolioView = lazy(() =>
  import("./components/GaragePortfolioView.tsx").then((m) => ({ default: m.GaragePortfolioView })),
);

interface GarageWorkspaceProps extends WorkspaceSessionProps {
  aiInsightsAvailable?: boolean;
  onOpenAdmin?: () => void;
  invitationsEnabled: boolean;
  dadgIdEnabled: boolean;
  dadgLinked: boolean;
  billingEnabled: boolean;
  startParam: string | null;
  onLoggedOut: () => void;
}

export default function GarageWorkspace({ startParam, onOpenAdmin, invitationsEnabled, onLoggedOut, ...props }: GarageWorkspaceProps) {
  const inheritedAccess = useGarageAccess();
  const { user, isOnline, onRetryConnection } = props;
  const {
    carsQuery, cars, activeCars, selectedCar, scope, selectCar, focusAfterSelection, carDirection, launchLink, showLinkError,
  } = useGarageSelection({ user, access: props.access, startParam, tgReadyTick: props.tgReadyTick });
  const [tab, setTab] = useState<TabId | null>(null);
  const [portfolioOpen, setPortfolioOpen] = useState(false);
  const portfolioOrigin = useRef<"rail" | "garage" | null>(null);
  useLayoutEffect(() => {
    if (portfolioOpen || !portfolioOrigin.current) return;
    const frame = requestAnimationFrame(() => {
      const opener = portfolioOrigin.current === "rail" ? ".rail-portfolio"
        : '.garage-portfolio-btn, [data-action="garage-list"], .rail-vehicle, #garage-content h1 button[aria-haspopup="dialog"]';
      portfolioOrigin.current = null;
      if (document.activeElement === document.body || document.activeElement?.id === "garage-content") {
        (document.querySelector<HTMLElement>(opener) ?? document.getElementById("garage-content"))?.focus({ preventScroll: true });
      }
    });
    return () => cancelAnimationFrame(frame);
  }, [portfolioOpen]);
  usePageEscape(portfolioOpen ? () => setPortfolioOpen(false) : undefined);
  const sessionDrafts = useSessionDrafts();
  const currency = scope?.currency ?? "RUB";
  const selectedId = scope?.carId;
  const [display, setDisplay] = useState<{ carId?: number; currency: string }>({ currency: "RUB" });
  useLayoutEffect(() => {
    setWorkspaceCurrency(currency);
    setDisplay({ carId: selectedId, currency });
    return () => setWorkspaceCurrency("RUB");
  }, [currency, selectedId]);
  const personalReadOnly = accountReadOnly(props.access);
  const carAccess = carAccessState(selectedCar, personalReadOnly);
  const accessValue = useMemo(() => ({
    canSubscribe: inheritedAccess.canSubscribe,
    invitationsEnabled: inheritedAccess.invitationsEnabled,
    onRefresh: inheritedAccess.onRefresh,
    refreshing: inheritedAccess.refreshing,
    refreshMessage: inheritedAccess.refreshMessage,
    onDismissCheckoutError: inheritedAccess.onDismissCheckoutError,
    readOnly: carAccess.readOnly,
    fuelOnly: carAccess.fuelOnly,
    manageCar: carAccess.manageCar,
    editor: carAccess.editor,
    canWriteSavedPlaces: carAccess.canWriteSavedPlaces,
    userId: user.id,
  }), [
    inheritedAccess.canSubscribe,
    inheritedAccess.invitationsEnabled,
    inheritedAccess.onRefresh,
    inheritedAccess.refreshing,
    inheritedAccess.refreshMessage,
    inheritedAccess.onDismissCheckoutError,
    carAccess.readOnly,
    carAccess.fuelOnly,
    carAccess.manageCar,
    carAccess.editor,
    carAccess.canWriteSavedPlaces,
    user.id,
  ]);
  const activeCar = selectedCar && selectedCar.archivedAt === null ? selectedCar : null;
  const renderProfile = (onClose?: () => void, section?: ProfileSection) => (
    <Suspense fallback={loadingShell}>
      <UserProfile
        section={section}
        user={user}
        aiInsightsAvailable={props.aiInsightsAvailable}
        access={props.access}
        onOpenAdmin={onOpenAdmin}
        adminButtonRef={onClose ? undefined : props.profileRef}
        onClose={onClose}
        isOnline={isOnline}
        invitationsEnabled={invitationsEnabled}
        dadgIdEnabled={props.dadgIdEnabled}
        dadgLinked={props.dadgLinked}
        billingEnabled={props.billingEnabled}
        activeCar={activeCar}
        cars={cars}
        onSelectCar={(id) => {
          onClose?.();
          setTab("overview");
          selectCar(id);
        }}
        onLoggedOut={onLoggedOut}
      >
        {carsQuery.data ? (
          <LazyPanel
            load={loadGaragePanel}
            loading={loadingShell}
            errorMessage={t("App.couldNotLoadGarage")}
            onClose={onClose}
            componentProps={{
              user,
              cars,
              selectedCarId: selectedCar?.id ?? null,
              readOnly: personalReadOnly,
              onSelectCar: selectCar,
              onOpenPortfolio: () => {
                onClose?.();
                portfolioOrigin.current = "garage";
                setPortfolioOpen(true);
              },
            }}
          />
        ) : null}
      </UserProfile>
    </Suspense>
  );

  if (portfolioOpen) {
    return (
      <GarageAccessProvider value={accessValue}>
        <Suspense fallback={loadingShell}>
          <GaragePortfolioView
            userId={user.id}
            cars={cars}
            onBack={() => setPortfolioOpen(false)}
            onSelectCar={(carId) => {
              portfolioOrigin.current = null;
              selectCar(carId);
              setPortfolioOpen(false);
            }}
          />
        </Suspense>
      </GarageAccessProvider>
    );
  }

  if (!scope || !selectedCar) {
    const connectionIssue = !isOnline || isConnectionError(carsQuery.error);
    return (
      <GarageEmptyState
        accessValue={accessValue}
        connectionIssue={connectionIssue}
        isOnline={isOnline}
        onRetryConnection={onRetryConnection}
        showLinkError={showLinkError}
        carsQuery={carsQuery}
        renderProfile={renderProfile}
      />
    );
  }

  // Mount a different car only after its currency is available to memoized summaries.
  // Keep the setup sheet mounted when onboarding assigns the current car's currency.
  if (selectedId !== display.carId && currency !== display.currency) return null;
  return (
    <GarageAccessProvider value={accessValue}>
      <CarScopeContext.Provider value={scope}>
        <CarWorkspace
          key={selectedCar.id}
          sessionDrafts={sessionDrafts}
          canInvite={invitationsEnabled && !personalReadOnly && (props.access?.source === "owner" || props.access?.source === "channel")}
          {...props}
          cars={cars}
          selectedCar={selectedCar}
          renderProfile={renderProfile}
          activeCars={activeCars}
          launchLink={launchLink}
          showLinkError={showLinkError}
          focusAfterSelection={focusAfterSelection}
          carDirection={carDirection}
          onSelectCar={selectCar}
          onOpenPortfolio={() => { portfolioOrigin.current = "rail"; setPortfolioOpen(true); }}
          tab={tab ?? launchLink?.tab ?? "overview"}
          setTab={setTab}
        />
      </CarScopeContext.Provider>
    </GarageAccessProvider>
  );
}
