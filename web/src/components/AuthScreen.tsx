import { allowLoginGoal } from "../lib/login-goals.ts";
import { t } from "../lib/i18n.ts";
import { LanguageSwitch } from "./LanguageSwitch.tsx";
import { LoginGoals } from "./LoginGoals.tsx";
import { LocalLogin } from "./LocalLogin.tsx";
import { useAppInfo } from "../lib/app-info.ts";
import garageCover from "../assets/garage.webp";
import type { SessionResponse } from "@shared/types";
import { getErrorMessage } from "../lib/api.ts";
import { currentAdminSection } from "../lib/admin-navigation.ts";
import { BrandMark, Icon, TelegramIcon } from "./Icons.tsx";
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
  onDevLogin: () => void;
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
  const showGoals = !isMiniApp && !accessRequired && !closedBeta && !currentAdminSection() &&
    allowLoginGoal(new URLSearchParams(window.location.search));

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
          <img src={garageCover} alt="" />
          <div className="auth-cover-header">
            <div className="auth-wordmark"><BrandMark />{t("AuthScreen.checkIn")}</div>
            <LanguageSwitch className="auth-language" compact />
          </div>
        </div>
        <div className="auth-body">
          <div className="auth-brand">
            <h1 className="auth-title">{t("AuthScreen.myGarage")}</h1>
            <p className="auth-subtitle" role="status">
              {isMiniAppLoggingIn
                ? t("AuthScreen.checkingTelegramData")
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
            <div className="auth-actions">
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
                  onClick={onDevLogin}
                  disabled={isDevLoggingIn || isMiniAppLoggingIn}
                >
                  {isDevLoggingIn ? t("AuthScreen.signingIn") : t("AuthScreen.localSignInDev")}
                  <Icon name="forward" size={19} />
                </button>
              ) : null}
            </div>
          ) : null}
          <div className="auth-links">
            {showGoals && <LoginGoals />}
            {!isMiniAppLoggingIn && communityUrl && <TelegramLink className="support-link" href={communityUrl}>{t("AuthScreen.checkInChannel")}</TelegramLink>}
            <SupportLink source="login" />
          </div>
        </div>
      </div>
    </main>
  );
}
