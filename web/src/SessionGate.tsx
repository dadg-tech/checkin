import { t } from "./lib/i18n.ts";
import { ModuleFeaturesContext } from "./lib/module-features.ts";
import {
  lazy,
  Suspense,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import type { BrowserLoginResult, CarsResponse } from "@shared/types";
import { AuthScreen } from "./components/AuthScreen.tsx";
import { HistoryTransfer, clearPendingTransfer, hasTransferOIDCResume, transferFromLocation } from "./components/HistoryTransfer.tsx";
import { UpdateNotice } from "./components/UpdateNotice.tsx";
import { OfflineBanner } from "./components/OfflineBanner.tsx";
import { SupportLink } from "./components/TelegramLink.tsx";
import {
  api,
  ApiError,
  getErrorMessage,
  isConnectionError,
  setUnauthorizedHandler,
} from "./lib/api.ts";
import { adminSections, useAdminNavigation } from "./lib/admin-navigation.ts";
import { accountReadOnly, carAccessState, GarageAccessProvider } from "./lib/garage-access.tsx";
import {
  browserAccountKey,
  clearBrowserAccount,
  clearLegacyBrowserAccounts,
  loadBrowserAccounts,
  rememberBrowserAccount,
} from "./lib/browser-account.ts";
import { carsKey, createCarScope } from "./lib/car-scope.ts";
import { currentMonthIso } from "./lib/date.ts";
import {
  clearOfflineEnvelope,
  loadOfflineEnvelope,
  offlineSessionAllowsMiniAppUser,
  saveOfflineSessionEnvelope,
  sessionFromOfflineEnvelope,
  type OfflineEnvelope,
} from "./lib/offline-envelope.ts";
import { clearOfflineQueueExceptUser, deleteOfflineQueueDatabase } from "./lib/offline-queue.ts";
import { OfflineQueueProvider } from "./lib/offline-queue-context.tsx";
import { garageScreen } from "./lib/startup.ts";
import { watchDraftExpiry } from "./lib/expense-drafts.ts";
import { initialCar, loadRememberedCar, parseGarageDeepLink, setGarageURL } from "./lib/garage-link.ts";
import { usePwaInstallState } from "./lib/pwa.ts";
import {
  applyAccessRefresh,
  carOptions,
  queryKeys,
  summaryOptions,
  useDevLoginMutation,
  useMiniAppLoginMutation,
  useSessionQuery,
} from "./lib/queries.ts";
import {
  getMiniAppInitData,
  getMiniAppStartParam,
  getMiniAppUserId,
  initTelegramWebApp,
  isTelegramMiniApp,
  subscribeTelegramTheme,
} from "./lib/telegram.ts";
import { applyThemePreference, loadThemePreference, saveThemePreference, type ThemePreference } from "./lib/theme.ts";
import { bindViewportMetrics } from "./lib/viewport.ts";

const AdminPanel = lazy(() => import("./components/AdminPanel.tsx"));
const loadingShell = <div className="loading-shell" role="status">{t("SessionGate.loading")}</div>;

type MiniAppAuthState =
  | { status: "idle" }
  | { status: "authenticating" }
  | { status: "authenticated"; initData: string; userId: number | undefined }
  | { status: "failed"; error: unknown };

export function SessionGate() {
  const queryClient = useQueryClient();
  const [themePref, setThemePref] = useState<ThemePreference>(() => loadThemePreference());
  const [isOnline, setIsOnline] = useState<boolean>(() =>
    typeof navigator === "undefined" ? true : navigator.onLine,
  );
  const [tgReadyTick, setTgReadyTick] = useState(0);
  const [loggedOutManually, setLoggedOutManually] = useState(false);
  const [miniAppAuth, setMiniAppAuth] = useState<MiniAppAuthState>({ status: "idle" });

  const [browserLoginResult, setBrowserLoginResult] = useState<BrowserLoginResult | null>(() => {
    const result = new URLSearchParams(window.location.search).get("auth");
    return result === "closed_beta" || result === "access_required" || result === "access_unavailable" ||
      result === "invalid_login" || result === "dadg_linked" || result === "dadg_taken" ||
      result === "dadg_already_linked" ? result : null;
  });
  const [dadgNotice, setDadgNotice] = useState<"dadg_linked" | "dadg_taken" | "dadg_already_linked" | null>(() => {
    const result = new URLSearchParams(window.location.search).get("auth");
    return result === "dadg_linked" || result === "dadg_taken" || result === "dadg_already_linked" ? result : null;
  });
  useEffect(() => {
    if (!dadgNotice) return;
    const url = new URL(window.location.href);
    if (url.searchParams.get("auth") === dadgNotice) {
      url.searchParams.delete("auth");
      window.history.replaceState(window.history.state, "", url);
    }
  }, [dadgNotice]);
  const attemptedInitData = useRef<string | null>(null);
  const sessionQuery = useSessionQuery();
  const [offlineEnvelope, setOfflineEnvelope] = useState<OfflineEnvelope | null>(() => loadOfflineEnvelope());
  const [refreshingAccess, setRefreshingAccess] = useState(false);
  const [accessNotice, setAccessNotice] = useState<{ userId: number; text: string; unavailable?: boolean }>();
  function refreshAccess() {
    const userId = sessionQuery.data?.user?.id;
    if (refreshingAccess || !userId) return;
    setAccessNotice(undefined);
    setRefreshingAccess(true);
    void api.refreshAccess()
      .then(async (session) => {
        if (!await applyAccessRefresh(queryClient, userId, session)) return;
        if (session.access?.status !== "club_member") {
          setAccessNotice({ userId, text: t("SessionGate.membershipUnconfirmedJoinDADGGarageWithThisTelegram") });
        }
      })
      .catch(error => setAccessNotice({
        userId, text: getErrorMessage(error), unavailable: error instanceof ApiError && error.code === "access_unavailable",
      }))
      .finally(() => setRefreshingAccess(false));
  }
  const [transferToken, setTransferToken] = useState(transferFromLocation);
  const clearTransfer = useCallback((clearLink: boolean) => {
    clearPendingTransfer();
    const url = new URL(window.location.href);
    const fragment = new URLSearchParams(url.hash.slice(1));
    if (clearLink && fragment.has("transfer")) {
      fragment.delete("transfer");
      url.hash = fragment.toString();
    }
    if (url.searchParams.get("transfer") === "1") url.searchParams.delete("transfer");
    if (url.href !== window.location.href) window.history.replaceState(window.history.state, "", url);
    setTransferToken(transferFromLocation());
  }, []);
  useEffect(() => {
    // A second link opened in the same tab may only change the fragment.
    const onHashChange = () => {
      if (transferToken !== transferFromLocation()) window.location.reload();
    };
    window.addEventListener("hashchange", onHashChange);
    return () => window.removeEventListener("hashchange", onHashChange);
  }, [transferToken]);
  const offlineSession = !sessionQuery.data && offlineEnvelope && !loggedOutManually &&
    transferToken === null && (!isOnline || isConnectionError(sessionQuery.error))
    ? sessionFromOfflineEnvelope(offlineEnvelope)
    : undefined;
  const sessionData = sessionQuery.data ?? offlineSession;
  const authenticated = sessionData?.authenticated;
  useEffect(() => {
    const meta = document.querySelector<HTMLMetaElement>('meta[name="robots"]');
    if (!meta) return;
    const path = window.location.pathname.replace(/\/+$/, "") || "/";
    const isHome = path === "/" || path === "/index.html";
    if (!isHome || transferToken !== null || authenticated) {
      meta.content = "noindex, nofollow, noarchive";
    } else if (authenticated === false) {
      meta.content = "index, follow";
    }
  }, [authenticated, transferToken]);
  const miniAppLoginMutation = useMiniAppLoginMutation(Boolean(transferToken));
  const devLoginMutation = useDevLoginMutation();
  const { mutateAsync: miniAppLoginAsync } = miniAppLoginMutation;
  const sessionUser = sessionData?.authenticated ? sessionData.user : null;
  const sessionAccount = sessionUser?.id ?? null;
  const [browserAccount, setBrowserAccount] = useState<number | null | undefined>(undefined);
  const browserAccountReady = browserAccount === sessionAccount;
  useEffect(watchDraftExpiry, []);
  useLayoutEffect(() => {
    if (!sessionData || browserAccountReady) return;
    const previous = browserAccount === undefined
      ? loadBrowserAccounts()
      : browserAccount === null ? [] : [browserAccount];
    if (browserAccount === undefined && previous.length === 0) {
      clearLegacyBrowserAccounts(sessionAccount);
      if (sessionAccount !== null && !hasTransferOIDCResume()) clearTransfer(false);
    }
    const departed = previous.filter(account => account !== sessionAccount);
    for (const account of departed) clearBrowserAccount(account);
    if (departed.length > 0) {
      // A link opened in a new page is independent of an earlier account's saved token.
      clearTransfer(browserAccount !== undefined);
    }
    if (sessionAccount !== null && browserAccount !== null &&
        browserAccount !== undefined && browserAccount !== sessionAccount) {
      clearOfflineEnvelope();
      setOfflineEnvelope(null);
      void deleteOfflineQueueDatabase();
    }
    if (sessionAccount !== null) void clearOfflineQueueExceptUser(sessionAccount);
    rememberBrowserAccount(sessionAccount);
    setBrowserAccount(sessionAccount);
  }, [Boolean(sessionData), sessionAccount, browserAccount, browserAccountReady, clearTransfer]);
  useEffect(() => {
    const onAccountChange = (event: StorageEvent) => {
      if (event.key !== browserAccountKey || event.oldValue === null) return;
      clearTransfer(true);
      void queryClient.invalidateQueries({ queryKey: queryKeys.session });
    };
    window.addEventListener("storage", onAccountChange);
    return () => window.removeEventListener("storage", onAccountChange);
  }, [clearTransfer, queryClient]);
  useEffect(() => {
    const live = sessionQuery.data;
    if (!live) return;
    if (!live.authenticated || !live.user) {
      clearOfflineEnvelope();
      setOfflineEnvelope(null);
      return;
    }
    if (live.cars) {
      saveOfflineSessionEnvelope({ user: live.user, access: live.access, features: live.features, cars: live.cars });
    }
  }, [sessionQuery.data]);
  const inMiniApp = isTelegramMiniApp();
  const miniAppInitData = getMiniAppInitData();
  const usingOfflineSession = offlineSession !== undefined;
  const miniAppUserId = getMiniAppUserId();
  const needsSignedLaunch = inMiniApp && (miniAppInitData !== "" || sessionData?.authModes.telegramMiniApp);
  const verifiedLaunch = miniAppAuth.status === "authenticated" &&
    miniAppAuth.initData === miniAppInitData && miniAppAuth.userId === sessionUser?.id;
  const offlineMiniAppApproved = usingOfflineSession &&
    offlineSessionAllowsMiniAppUser(offlineEnvelope, miniAppUserId);
  const user = !needsSignedLaunch || verifiedLaunch || offlineMiniAppApproved ? sessionUser : null;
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
    enabled: Boolean(user && transferToken === null),
  });
  const notice = user && accessNotice?.userId === user.id ? accessNotice : undefined;
  const checkoutFailed = !inMiniApp && browserLoginResult === "access_unavailable";
  // External checkout is web-only. Mini App users can always verify existing membership.
  const canSubscribe = !inMiniApp && !checkoutFailed && !notice?.unavailable && !refreshingAccess && Boolean(
    sessionData?.access?.subscribe_url ?? sessionData?.tributeUrl ?? sessionData?.access?.tributeUrl,
  );
  const isAdmin = sessionData?.isAdmin === true;
  const admin = useAdminNavigation(user ? isAdmin : undefined, tgReadyTick);
  const startParam = getMiniAppStartParam();
  const installState = usePwaInstallState(inMiniApp);

  // Initialize Telegram Mini App SDK (non-blocking) & unified viewport/keyboard metrics
  useEffect(() => {
    return initTelegramWebApp(() => {
      setTgReadyTick((tick) => tick + 1);
    });
  }, []);

  useEffect(() => {
    return bindViewportMetrics();
  }, []);

  // Apply & sync theme preference (browser OS + Telegram colorScheme)
  useLayoutEffect(() => {
    applyThemePreference(themePref);
    const unsubscribeTgTheme = subscribeTelegramTheme(() => applyThemePreference(themePref));

    if (themePref !== "system" || typeof window.matchMedia !== "function") {
      return unsubscribeTgTheme;
    }

    const mq = window.matchMedia("(prefers-color-scheme: dark)");
    const listener = () => applyThemePreference("system");
    mq.addEventListener("change", listener);
    return () => {
      mq.removeEventListener("change", listener);
      unsubscribeTgTheme();
    };
  }, [themePref, tgReadyTick]);

  // Listen to browser online/offline transitions
  useEffect(() => {
    const onOnline = () => {
      setIsOnline(true);
      void queryClient.invalidateQueries();
    };
    const onOffline = () => setIsOnline(false);

    window.addEventListener("online", onOnline);
    window.addEventListener("offline", onOffline);
    return () => {
      window.removeEventListener("online", onOnline);
      window.removeEventListener("offline", onOffline);
    };
  }, [queryClient]);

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

  useEffect(() => {
    if (browserAccountReady && !user && !loggedOutManually && miniAppInitData &&
        sessionData?.authModes.telegramMiniApp && attemptedInitData.current !== miniAppInitData) {
      void runMiniAppLogin(miniAppInitData);
    }
  }, [browserAccountReady, user, loggedOutManually, miniAppInitData, sessionQuery.data, runMiniAppLogin]);

  useEffect(() => {
    if (!browserLoginResult) return;
    const url = new URL(window.location.href);
    if (url.searchParams.get("auth") === browserLoginResult) {
      url.searchParams.delete("auth");
      window.history.replaceState(window.history.state, "", url);
    }
    if (user && !checkoutFailed) setBrowserLoginResult(null);
  }, [browserLoginResult, user, checkoutFailed]);

  const handleChangeTheme = useCallback((nextPref: ThemePreference) => {
    setThemePref(nextPref);
    saveThemePreference(nextPref);
  }, []);

  const handleRetryConnection = useCallback(() => {
    void queryClient.invalidateQueries();
  }, [queryClient]);

  const handleLoggedOut = useCallback(() => {
    clearTransfer(true);
    setGarageURL(null);
    setLoggedOutManually(true);
    setMiniAppAuth({ status: "idle" });
  }, [clearTransfer]);

  const miniAppError = miniAppAuth.status === "failed" ? miniAppAuth.error : null;
  const hasConnectionIssue = !isOnline || isConnectionError(sessionQuery.error) || isConnectionError(miniAppError);

  // Resolve browser storage for the account before mounting its garage or transfer.
  const sessionWaiting = !sessionData && !isOnline && !sessionQuery.isError ? false : !sessionData && !isConnectionError(sessionQuery.error) && sessionQuery.isPending;
  if (sessionWaiting || (sessionData && !browserAccountReady)) {
    return (
      <div className="app-stage">
        <div className="app-viewport">
          <div className="app-canvas">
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

  // Session fetch failed due to offline/server unavailable
  if (!sessionData) {
    return (
      <div className="app-stage">
        <div className="app-viewport">
          <div className="app-canvas" data-has-offline="true">
            <OfflineBanner
              visible
              isOffline={!isOnline}
              onRetry={handleRetryConnection}
            />
            <main className="auth-screen">
              <div className="auth-card">
                <div className="auth-brand">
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
                  onClick={() => void sessionQuery.refetch()}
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

  const browserLoginError = inMiniApp ? null
    : browserLoginResult === "access_unavailable" ? new ApiError(503, browserLoginResult, "")
    : browserLoginResult === "invalid_login" ? new ApiError(400, browserLoginResult,
      t("SessionGate.telegramSignInFailedSelectSignInAnd"))
    : browserLoginResult === "dadg_taken" ? new ApiError(409, browserLoginResult,
      t("SessionGate.thisDadgIdIsAlreadyLinkedToAnotherAccount"))
    : browserLoginResult === "dadg_already_linked" ? new ApiError(409, browserLoginResult,
      t("SessionGate.thisAccountAlreadyHasAnotherDadgIdLinked"))
    : null;
  const authError = miniAppError ?? devLoginMutation.error ?? browserLoginError;
  function devLogin() {
    devLoginMutation.mutate(undefined, {
      onSuccess: (session) => {
        setLoggedOutManually(false);
        setMiniAppAuth({ status: "authenticated", initData: miniAppInitData, userId: session.user?.id });
      },
    });
  }
  if (transferToken !== null) {
    return (
      <HistoryTransfer
        token={transferToken}
        session={sessionData}
        verified={Boolean(user || (sessionData.transferPending && (!needsSignedLaunch || verifiedLaunch)))}
        inMiniApp={inMiniApp}
        busy={miniAppAuth.status === "authenticating" || devLoginMutation.isPending}
        error={authError}
        onMiniAppLogin={() => void runMiniAppLogin(getMiniAppInitData())}
        onDevLogin={devLogin}
      />
    );
  }

  // Unauthenticated -> clean sign-in screen (or Mini App auto-auth in progress)
  if (!user) {
    return (
      <div className="app-stage">
        <div className="app-viewport">
          <div className="app-canvas" data-has-offline={hasConnectionIssue}>
            <OfflineBanner
              visible={hasConnectionIssue}
              isOffline={!isOnline}
              onRetry={handleRetryConnection}
            />
            <UpdateNotice deferred={hasConnectionIssue || inMiniApp} />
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
          </div>
        </div>
      </div>
    );
  }

  if (admin.section) {
    return (
      <Suspense fallback={<div role="status">{t("SessionGate.loadingBetaManagement")}</div>}>
        <AdminPanel
          key={user.id}
          userId={user.id}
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
  if (!garage.data) return <GarageLoading userId={user.id} startParam={startParam} />;
  const GarageWorkspace = garage.data.default;
  return (
    <ModuleFeaturesContext.Provider value={sessionData.features}>
    <OfflineQueueProvider key={user.id} userId={user.id} isOnline={isOnline} canSync={canSyncOfflineQueue}>
    <GarageAccessProvider value={{
      ...carAccessState(undefined, accountReadOnly(sessionData.access)),
      userId: user.id,
      canSubscribe,
      invitationsEnabled: sessionData.authModes.invitations === true,
      refreshing: refreshingAccess,
      refreshMessage: notice?.text,
      onDismissCheckoutError: checkoutFailed ? () => setBrowserLoginResult(null) : undefined,
      onRefresh: refreshAccess,
    }}>
      {dadgNotice && (
        <div
          className="dadg-notice"
          data-status={dadgNotice === "dadg_linked" ? "success" : "error"}
          role={dadgNotice === "dadg_linked" ? "status" : "alert"}
        >
          <span>
            {dadgNotice === "dadg_linked"
              ? t("SessionGate.dadgIdLinkedSuccess")
              : dadgNotice === "dadg_taken"
                ? t("SessionGate.thisDadgIdIsAlreadyLinkedToAnotherAccount")
                : t("SessionGate.thisAccountAlreadyHasAnotherDadgIdLinked")}
          </span>
          <button
            type="button"
            className="dadg-notice-dismiss"
            onClick={() => setDadgNotice(null)}
            aria-label={t("SessionGate.dismiss")}
          >
            ×
          </button>
        </div>
      )}
      <GarageWorkspace
        aiInsightsAvailable={sessionData.aiInsightsAvailable}
        key={user.id}
        user={user}
        access={sessionData?.access}
        botUsername={sessionData.botUsername}
        onOpenAdmin={isAdmin ? () => admin.navigate(adminSections[0]) : undefined}
        profileRef={admin.profileRef}
        invitationsEnabled={sessionData.authModes.invitations === true}
        dadgIdEnabled={sessionData.authModes.dadgId === true}
        dadgLinked={sessionData.dadgLinked === true}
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
  );
}

// Mounted only after the same identity, consent and transfer checks as the
// workspace. Reuse its scoped query while the screen code is in flight.
function GarageLoading({ userId, startParam }: { userId: number; startParam: string | null }) {
  const client = useQueryClient();
  useEffect(() => {
    const list = client.getQueryData<CarsResponse>(carsKey(userId));
    if (!list) return;
    const link = parseGarageDeepLink(window.location.search, startParam);
    const { selected } = initialCar(list.cars, link, loadRememberedCar(userId));
    if (!selected) return;
    const scope = createCarScope(userId, selected.id);
    void client.prefetchQuery(carOptions(scope));
    if (!link?.tab) void client.prefetchQuery(summaryOptions(scope, currentMonthIso()));
  }, [client, userId, startParam]);
  return loadingShell;
}
