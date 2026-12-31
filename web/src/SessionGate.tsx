import { t } from "./lib/i18n.ts";
import { ModuleFeaturesContext } from "./lib/module-features.ts";
import {
  lazy,
  Suspense,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { LazyPanel } from "./components/ChunkBoundary.tsx";
import { UpdateNotice } from "./components/UpdateNotice.tsx";
import { OfflineBanner } from "./components/OfflineBanner.tsx";
import {
  api,
  ApiError,
  getErrorMessage,
  isConnectionError,
  setUnauthorizedHandler,
} from "./lib/api.ts";
import { adminSections, useAdminNavigation } from "./lib/admin-navigation.ts";
import { accountReadOnly, carAccessState, GarageAccessProvider } from "./lib/garage-access.tsx";
import { carsKey } from "./lib/car-scope.ts";
import { offlineSessionAllowsMiniAppUser } from "./lib/offline-envelope.ts";
import { OfflineQueueProvider } from "./lib/offline-queue-context.tsx";
import { garageScreen } from "./lib/startup.ts";
import { setGarageURL } from "./lib/garage-link.ts";
import {
  applyAccessRefresh,
  queryKeys,
  useDevLoginMutation,
  useMiniAppLoginMutation,
  useSessionQuery,
} from "./lib/queries.ts";
import { getMiniAppInitData, getMiniAppUserId } from "./lib/telegram.ts";
import { useAppEnvironment, useThemeEffect } from "./app/useAppEnvironment.ts";
import { useAuthParams } from "./app/useAuthParams.ts";
import { useBrowserAccountSync } from "./app/useBrowserAccountSync.ts";
import { useRobotsMeta, useTransferLink } from "./app/useTransferLink.ts";
import {
  DadgNoticeBanner,
  GarageBootstrap,
  SessionLoadingView,
  SessionOfflineView,
} from "./app/SessionGateViews.tsx";

const loadHistoryTransfer = () =>
  import("./components/HistoryTransfer.tsx").then(m => ({ default: m.HistoryTransfer }));
const loadTransferOffer = () =>
  import("./components/TransferOfferPreview.tsx").then(m => ({ default: m.TransferOfferPreview }));
const AuthScreen = lazy(() => import("./components/AuthScreen.tsx").then(m => ({ default: m.AuthScreen })));
const AdminPanel = lazy(() => import("./components/AdminPanel.tsx"));
const demoKey = "checkin:demo-user";

type MiniAppAuthState =
  | { status: "idle" }
  | { status: "authenticating" }
  | { status: "authenticated"; initData: string; userId: number | undefined }
  | { status: "failed"; error: unknown };

export function SessionGate() {
  const queryClient = useQueryClient();
  const { transfer, clearTransfer } = useTransferLink();
  const {
    themePref,
    handleChangeTheme,
    isOnline,
    tgReadyTick,
    inMiniApp,
    startParam,
    installState,
  } = useAppEnvironment();
  const [loggedOutManually, setLoggedOutManually] = useState(false);
  const [demoUserId, setDemoUserId] = useState(() => {
    try { return Number(sessionStorage.getItem(demoKey)) || undefined; }
    catch { return undefined; }
  });
  useEffect(() => {
    try {
      if (demoUserId) sessionStorage.setItem(demoKey, String(demoUserId));
      else sessionStorage.removeItem(demoKey);
    } catch { /* Keep the demo label in memory when storage is disabled. */ }
  }, [demoUserId]);
  const [miniAppAuth, setMiniAppAuth] = useState<MiniAppAuthState>({ status: "idle" });
  const [refreshingAccess, setRefreshingAccess] = useState(false);
  const [accessNotice, setAccessNotice] = useState<{ userId: number; text: string; unavailable?: boolean }>();
  const attemptedInitData = useRef<string | null>(null);
  const sessionQuery = useSessionQuery();
  const {
    offlineEnvelope,
    offlineSession,
    sessionData,
    browserAccountReady,
  } = useBrowserAccountSync({
    sessionQuery,
    loggedOutManually,
    transfer,
    isOnline,
    clearTransfer,
  });
  useThemeEffect(themePref, tgReadyTick);

  const authenticated = sessionData?.authenticated;
  useRobotsMeta(authenticated, transfer);

  const refreshAccess = useCallback(() => {
    const userId = sessionQuery.data?.user?.id;
    if (refreshingAccess || !userId) return;
    setAccessNotice(undefined);
    setRefreshingAccess(true);
    void api.refreshAccess()
      .then(async (session) => {
        if (!await applyAccessRefresh(queryClient, userId, session)) return;
        setAccessNotice({ userId, text: accountReadOnly(session.access)
          ? t("R5Account.accessUnconfirmed") : t("R5Account.accessChecked") });
      })
      .catch(error => setAccessNotice({
        userId, text: getErrorMessage(error), unavailable: error instanceof ApiError && error.code === "access_unavailable",
      }))
      .finally(() => setRefreshingAccess(false));
  }, [sessionQuery.data?.user?.id, refreshingAccess, queryClient]);

  const miniAppLoginMutation = useMiniAppLoginMutation(transfer?.kind === "history");
  const devLoginMutation = useDevLoginMutation();
  const { mutateAsync: miniAppLoginAsync } = miniAppLoginMutation;
  const sessionUser = sessionData?.authenticated ? sessionData.user : null;
  const miniAppInitData = getMiniAppInitData();
  const usingOfflineSession = offlineSession !== undefined;
  const miniAppUserId = getMiniAppUserId();
  const needsSignedLaunch = inMiniApp && (miniAppInitData !== "" || sessionData?.authModes.telegramMiniApp);
  const verifiedLaunch = miniAppAuth.status === "authenticated" &&
    miniAppAuth.initData === miniAppInitData && miniAppAuth.userId === sessionUser?.id;
  const offlineMiniAppApproved = usingOfflineSession &&
    offlineSessionAllowsMiniAppUser(offlineEnvelope, miniAppUserId);
  const user = !needsSignedLaunch || verifiedLaunch || offlineMiniAppApproved ? sessionUser : null;
  const {
    browserLoginResult,
    setBrowserLoginResult,
    dadgNotice,
    setDadgNotice,
    browserLoginError,
    checkoutFailed,
  } = useAuthParams(inMiniApp, user);

  const canSyncOfflineQueue = Boolean(
    isOnline &&
    !usingOfflineSession &&
    user &&
    sessionQuery.data?.authenticated &&
    sessionQuery.data.user?.id === user.id &&
    (!needsSignedLaunch || verifiedLaunch),
  );
  const garage = useQuery({
    ...garageScreen,
    enabled: Boolean(user && transfer === null),
  });
  const notice = user && accessNotice?.userId === user.id ? accessNotice : undefined;
  // External checkout is web-only. Mini App users can always verify existing membership.
  const canSubscribe = !inMiniApp && !checkoutFailed && !notice?.unavailable && !refreshingAccess && Boolean(
    sessionData?.access?.subscribe_url ?? sessionData?.tributeUrl ?? sessionData?.access?.tributeUrl,
  );
  const isAdmin = sessionData?.isAdmin === true;
  const admin = useAdminNavigation(user ? isAdmin : undefined, tgReadyTick);

  useEffect(() => {
    setUnauthorizedHandler(() => {
      void queryClient.invalidateQueries({ queryKey: queryKeys.session });
      if (sessionUser) void queryClient.invalidateQueries({ queryKey: carsKey(sessionUser.id) });
    });
    return () => setUnauthorizedHandler(null);
  }, [queryClient, sessionUser]);

  const runMiniAppLogin = useCallback(
    async (initData: string) => {
      attemptedInitData.current = initData;
      setLoggedOutManually(false);
      setMiniAppAuth({ status: "authenticating" });
      try {
        const session = await miniAppLoginAsync(initData);
        setMiniAppAuth({ status: "authenticated", initData, userId: session.user?.id });
      } catch (err) {
        setMiniAppAuth({ status: "failed", error: err });
      }
    },
    [miniAppLoginAsync],
  );

  const telegramMiniAppAuth = sessionData?.authModes.telegramMiniApp;
  const autoLogin = Boolean(browserAccountReady && !user && !loggedOutManually &&
    miniAppInitData && telegramMiniAppAuth);
  useLayoutEffect(() => {
    if (autoLogin && attemptedInitData.current !== miniAppInitData) {
      void runMiniAppLogin(miniAppInitData);
    }
  }, [autoLogin, miniAppInitData, runMiniAppLogin]);

  // Avoid downloading the login form and its cover during a fast signed launch.
  // Slow launches still expose the usual status and alternative login methods.
  const [showLogin, setShowLogin] = useState(false);
  const checkingLaunch = autoLogin && (miniAppAuth.status === "idle" || miniAppAuth.status === "authenticating");
  useEffect(() => {
    if (!checkingLaunch || showLogin) return;
    const timer = window.setTimeout(() => setShowLogin(true), 200);
    return () => window.clearTimeout(timer);
  }, [checkingLaunch, showLogin]);

  const dismissCheckoutError = useCallback(() => setBrowserLoginResult(null), [setBrowserLoginResult]);
  const accountIsReadOnly = accountReadOnly(sessionData?.access);
  const invitationsEnabled = sessionData?.authModes.invitations === true;
  const activeUserId = user?.id ?? 0;
  const refreshMessage = notice?.text;
  const onDismissCheckoutError = checkoutFailed ? dismissCheckoutError : undefined;
  const accessValue = useMemo(() => ({
    ...carAccessState(undefined, accountIsReadOnly),
    userId: activeUserId,
    canSubscribe,
    invitationsEnabled,
    refreshing: refreshingAccess,
    refreshMessage,
    onDismissCheckoutError,
    onRefresh: refreshAccess,
  }), [accountIsReadOnly, activeUserId, canSubscribe, invitationsEnabled, refreshingAccess, refreshMessage, onDismissCheckoutError, refreshAccess]);

  const handleRetryConnection = useCallback(() => {
    void queryClient.invalidateQueries();
  }, [queryClient]);

  const handleLoggedOut = useCallback(() => {
    clearTransfer(true);
    setGarageURL(null);
    setDemoUserId(undefined);
    setLoggedOutManually(true);
    setMiniAppAuth({ status: "idle" });
  }, [clearTransfer]);

  const miniAppError = miniAppAuth.status === "failed" ? miniAppAuth.error : null;
  const hasConnectionIssue = !isOnline || isConnectionError(sessionQuery.error) || isConnectionError(miniAppError);

  // Resolve browser storage for the account before mounting its garage or transfer.
  const sessionWaiting = !sessionData && !isOnline && !sessionQuery.isError ? false : !sessionData && !isConnectionError(sessionQuery.error) && sessionQuery.isPending;
  if (sessionWaiting || (sessionData && !browserAccountReady)) {
    return <SessionLoadingView />;
  }

  // Session fetch failed due to offline/server unavailable
  if (!sessionData) {
    return (
      <SessionOfflineView
        isOnline={isOnline}
        retrying={sessionQuery.isFetching}
        onRetry={() => void sessionQuery.refetch()}
      />
    );
  }

  const authError = miniAppError ?? devLoginMutation.error ?? browserLoginError;
  function devLogin(demo = false) {
    devLoginMutation.mutate(undefined, {
      onSuccess: (session) => {
        setDemoUserId(demo ? session.user?.id : undefined);
        setLoggedOutManually(false);
        setMiniAppAuth({ status: "authenticated", initData: miniAppInitData, userId: session.user?.id });
      },
    });
  }
  if (transfer !== null) {
    const ownership = transfer.kind === "ownership";
    return (
      <LazyPanel
        load={ownership ? loadTransferOffer : loadHistoryTransfer}
        loading={<SessionLoadingView />}
        errorMessage={ownership ? t("OwnershipTransfer.loadError") : t("HistoryTransfer.couldNotLoadHistoryTransfer")}
        closeLabel={user ? t("HistoryTransfer.goToGarage") : t("HistoryTransfer.close")}
        onClose={() => clearTransfer(true)}
        componentProps={{
          token: transfer.token,
          session: sessionData,
          verified: Boolean(user || (!ownership && sessionData.transferPending && (!needsSignedLaunch || verifiedLaunch))),
          isOnline,
          inMiniApp,
          busy: miniAppAuth.status === "authenticating" || devLoginMutation.isPending,
          error: authError,
          onMiniAppLogin: () => void runMiniAppLogin(getMiniAppInitData()),
          onDevLogin: () => devLogin(),
        }}
      />
    );
  }

  // Unauthenticated -> clean sign-in screen (or Mini App auto-auth in progress)
  if (!user) {
    if (checkingLaunch && !showLogin && !hasConnectionIssue) return <SessionLoadingView />;
    return (
      <div className="app-stage flex justify-center">
        <div className="app-viewport relative flex flex-col">
          <div className="app-canvas relative min-h-0 flex flex-col" data-has-offline={hasConnectionIssue}>
            <OfflineBanner
              visible={hasConnectionIssue}
              isOffline={!isOnline}
              onRetry={handleRetryConnection}
            />
            <UpdateNotice deferred={hasConnectionIssue || inMiniApp} />
            <Suspense fallback={<SessionLoadingView />}>
              <AuthScreen
                authModes={sessionData.authModes}
                isMiniApp={inMiniApp}
                hasMiniAppInitData={miniAppInitData !== ""}
                isMiniAppLoggingIn={miniAppAuth.status === "authenticating"}
                isDevLoggingIn={devLoginMutation.isPending}
                closedBeta={browserLoginResult === "closed_beta" || (miniAppError instanceof ApiError && miniAppError.code === "closed_beta")}
                accessRequired={inMiniApp ? miniAppError instanceof ApiError && miniAppError.code === "access_required" : browserLoginResult === "access_required"}
                canSubscribe={canSubscribe}
                error={authError}
                onMiniAppLogin={() => {
                  const latestInitData = getMiniAppInitData();
                  if (latestInitData) {
                    void runMiniAppLogin(latestInitData);
                  }
                }}
                onDevLogin={devLogin}
              />
            </Suspense>
          </div>
        </div>
      </div>
    );
  }

  if (admin.denied) {
    return <main className="app-stage auth-screen">
      <div className="auth-card">
        <h1 className="auth-title">{t("SessionGate.adminOnly")}</h1>
        <button type="button" className="auth-primary-btn" onClick={admin.exit}>{t("SessionGate.backToGarage")}</button>
      </div>
    </main>;
  }

  if (admin.section) {
    return (
      <Suspense fallback={<div role="status">{t("SessionGate.loadingBetaManagement")}</div>}>
        <AdminPanel
          key={user.id}
          userId={user.id}
          authModes={sessionData.authModes}
          dadgLinked={sessionData.dadgLinked === true}
          inMiniApp={inMiniApp}
          isOnline={isOnline}
          invitationsEnabled={sessionData.authModes.invitations === true}
          section={admin.section}
          onNavigate={admin.navigate}
          onExit={admin.exit}
        />
      </Suspense>
    );
  }

  if (garage.isError) throw garage.error;
  const GarageWorkspace = garage.data?.default;
  if (!GarageWorkspace) return <GarageBootstrap key={user.id} userId={user.id} startParam={startParam} />;
  return (
    <GarageBootstrap key={user.id} userId={user.id} startParam={startParam}>
    <ModuleFeaturesContext.Provider value={sessionData.features}>
    <OfflineQueueProvider key={user.id} userId={user.id} isOnline={isOnline} canSync={canSyncOfflineQueue}>
    <GarageAccessProvider value={accessValue}>
      {dadgNotice && (
        <DadgNoticeBanner notice={dadgNotice} onDismiss={() => setDadgNotice(null)} />
      )}
      <GarageWorkspace
        aiInsightsAvailable={sessionData.aiInsightsAvailable}
        demoGarage={demoUserId === user.id && sessionData.authModes.devBypass}
        key={user.id}
        user={user}
        access={sessionData?.access}
        botUsername={sessionData.botUsername}
        onOpenAdmin={isAdmin ? () => admin.navigate(adminSections[0]) : undefined}
        profileRef={admin.profileRef}
        invitationsEnabled={sessionData.authModes.invitations === true}
        dadgIdEnabled={sessionData.authModes.dadgId === true}
        dadgLinked={sessionData.dadgLinked === true}
        billingEnabled={sessionData.billingEnabled === true}
        inMiniApp={inMiniApp}
        startParam={startParam}
        installState={installState}
        tgReadyTick={tgReadyTick}
        isOnline={isOnline}
        themePref={themePref}
        onChangeTheme={handleChangeTheme}
        onRetryConnection={handleRetryConnection}
        onLoggedOut={handleLoggedOut}
      />
    </GarageAccessProvider>
    </OfflineQueueProvider>
    </ModuleFeaturesContext.Provider>
    </GarageBootstrap>
  );
}
