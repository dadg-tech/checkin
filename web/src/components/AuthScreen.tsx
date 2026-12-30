import { allowLoginGoal } from "../lib/login-goals.ts";
import { t } from "../lib/i18n.ts";
import { LanguageSwitch } from "./LanguageSwitch.tsx";
import { LoginGoals } from "./LoginGoals.tsx";
import { LocalLogin } from "./LocalLogin.tsx";
import { useAppInfo } from "../lib/app-info.ts";
import { garageCover, HeroImage } from "../ui/HeroImage.tsx";
import type { SessionResponse } from "@shared/types";
import { getErrorMessage } from "../lib/api.ts";
import { currentAdminSection } from "../lib/admin-navigation.ts";
import { BrandMark, Icon, TelegramIcon } from "../ui/Icon.tsx";
import { AccessRequiredNotice } from "./AccessRequiredNotice.tsx";
import { SupportLink, TelegramLink } from "./TelegramLink.tsx";

interface AuthScreenProps {
  authModes: SessionResponse["authModes"];
  isMiniApp: boolean;
  hasMiniAppInitData: boolean;
  isMiniAppLoggingIn: boolean;
  isDevLoggingIn: boolean;
  closedBeta: boolean;
  accessRequired: boolean;
  canSubscribe: boolean;
  error: unknown;
  onMiniAppLogin: () => void;
  onDevLogin: (demo: boolean) => void;
}

export function AuthScreen({
  authModes,
  isMiniApp,
  hasMiniAppInitData,
  isMiniAppLoggingIn,
  isDevLoggingIn,
  closedBeta,
  accessRequired,
  canSubscribe,
  error,
  onMiniAppLogin,
  onDevLogin,
}: AuthScreenProps) {
  const communityUrl = useAppInfo()?.communityUrl;
  const publicLogin = !isMiniApp && !accessRequired && !closedBeta && !currentAdminSection();
  const showGoals = publicLogin && allowLoginGoal(new URLSearchParams(window.location.search));
  const demo = publicLogin && authModes.devBypass && !authModes.telegramOidc && !authModes.dadgId && !authModes.localKey;

  function handleTelegramOidcLogin() {
    const section = currentAdminSection();
    const params = new URLSearchParams(section ? `admin=${section.id}` : window.location.search);
    if (!params.has("return_to")) params.set("return_to", window.location.pathname);
    window.location.href = `/api/v1/auth/telegram/login?${params.toString()}`;
  }

  function handleDadgLogin() {
    const params = new URLSearchParams(window.location.search);
    params.delete("auth");
    params.set("return_to", window.location.pathname);
    window.location.href = `/api/v1/auth/dadg/login?${params.toString()}`;
  }

  const canUseMiniApp = isMiniApp && authModes.telegramMiniApp && hasMiniAppInitData;
  const canUseOidc = !isMiniApp && authModes.telegramOidc;
  const showOidcLogin = canUseOidc && !accessRequired;
  const canUseDadg = !isMiniApp && authModes.dadgId === true;
  const showDadgLogin = canUseDadg && !accessRequired && !closedBeta;

  return (
    <main className="auth-screen">
      <div className="auth-card auth-garage">
        <div className="auth-cover">
          <HeroImage src={garageCover} width="1536" height="1024" />
          <div className="auth-cover-header relative z-2 flex items-center justify-between gap-2 flex-wrap">
            <div className="auth-wordmark flex items-center gap-2"><BrandMark />{t("AuthScreen.checkIn")}</div>
            <LanguageSwitch compact
              className="auth-language inline-flex min-h-tap cursor-pointer appearance-none items-center justify-center gap-2 rounded-control border border-solid border-(--showroom-line) px-3 py-2 tracking-[.025em] text-(--n-0) active:opacity-80 [&_svg]:flex-none [&_svg]:text-(--sky)" />
          </div>
        </div>
        <div className="auth-body grid content-center grid-cols-1">
          <div className="auth-brand grid gap-2">
            <h1 className="auth-title">{demo ? t("AuthScreen.exploreTheGarage") : t("AuthScreen.myGarage")}</h1>
            <p className="auth-subtitle" role="status">
              {isMiniAppLoggingIn
                ? t("AuthScreen.checkingTelegramData")
                : demo
                  ? t("AuthScreen.tryAddingAnExpenseOrSchedulingServiceWith")
                  : t("AuthScreen.addReceiptsAndTrackHowMuchYouSpend")}
            </p>
          </div>

          {accessRequired ? (
            <AccessRequiredNotice canSubscribe={canSubscribe} onCheck={canUseOidc ? handleTelegramOidcLogin : undefined} />
          ) : closedBeta ? (
            <div className="auth-notice" role="alert">
              <strong>{t("AuthScreen.closedBeta")}</strong>
              {t("AuthScreen.openYourTelegramInvitationToGetAccess")}
            </div>
          ) : error ? (
            <div className="auth-error" role="alert">
              {getErrorMessage(error)}
            </div>
          ) : !isMiniApp && !canUseOidc && !canUseDadg && !authModes.devBypass && !authModes.localKey ? (
            <div className="auth-notice" role="status">{t("AuthScreen.signInIsNotConfiguredOnThisServer")}</div>
          ) : null}

          {isMiniApp && !closedBeta && !authModes.telegramMiniApp ? (
            <div className="auth-notice" role="status">
              {t("AuthScreen.telegramMiniAppSignInIsUnavailable")}
            </div>
          ) : isMiniApp && !closedBeta && !hasMiniAppInitData ? (
            <div className="auth-notice" role="status">
              {t("AuthScreen.couldNotReadLaunchDataReopenTheApp")}
            </div>
          ) : null}

          {authModes.localKey && <LocalLogin />}
          {canUseMiniApp || showOidcLogin || showDadgLogin || authModes.devBypass ? (
            <div className="auth-actions flex flex-col gap-3">
              {canUseMiniApp ? (
                <button
                  type="button"
                  className="auth-primary-btn"
                  onClick={onMiniAppLogin}
                  disabled={isMiniAppLoggingIn || isDevLoggingIn}
                  aria-busy={isMiniAppLoggingIn}
                >
                  <TelegramIcon />
                  {isMiniAppLoggingIn ? t("AuthScreen.signingInWithTelegram") : accessRequired ? t("AuthScreen.checkAccess") : t("AuthScreen.signInWithTelegram")}
                </button>
              ) : null}

              {showOidcLogin && (
                <button type="button" className="auth-primary-btn" onClick={handleTelegramOidcLogin} disabled={isDevLoggingIn}>
                  <TelegramIcon />
                  {t("AuthScreen.signInWithTelegram")}
                </button>
              )}

              {showDadgLogin && (
                <button
                  type="button"
                  className={canUseMiniApp || showOidcLogin ? "auth-secondary-btn" : "auth-primary-btn"}
                  onClick={handleDadgLogin}
                  disabled={isDevLoggingIn}
                >
                  {t("AuthScreen.signInWithDadgId")}
                  <Icon name="forward" size={19} />
                </button>
              )}

              {authModes.devBypass ? (
                <button
                  type="button"
                  className={
                    canUseMiniApp || showOidcLogin || showDadgLogin ? "auth-secondary-btn" : "auth-primary-btn"
                  }
                  onClick={() => onDevLogin(demo)}
                  disabled={isDevLoggingIn || isMiniAppLoggingIn}
                >
                  {isDevLoggingIn ? t("AuthScreen.signingIn") : demo ? t("AuthScreen.openDemoGarage") : t("AuthScreen.localSignInDev")}
                  <Icon name="forward" size={19} />
                </button>
              ) : null}
            </div>
          ) : null}
          <div className="auth-links flex flex-wrap justify-center gap-x-2 [border-top:1px_solid_var(--line)] pt-2 empty:hidden">
            {showGoals && <LoginGoals />}
            {!isMiniAppLoggingIn && communityUrl && <TelegramLink className="support-link" href={communityUrl}>{t("AuthScreen.checkInChannel")}</TelegramLink>}
            <SupportLink source="login" />
          </div>
        </div>
      </div>
    </main>
  );
}
