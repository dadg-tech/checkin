import { t } from "../lib/i18n.ts";
import { LanguageSwitch } from "./LanguageSwitch.tsx";
import { LocalLogin } from "./LocalLogin.tsx";
import { useAppInfo } from "../lib/app-info.ts";
import garageCover from "../assets/garage.webp";
import type { SessionResponse } from "@shared/types";
import { getErrorMessage } from "../lib/api.ts";
import { currentAdminSection } from "../lib/admin-navigation.ts";
import { BrandMark, TelegramIcon } from "./Icons.tsx";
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

  function handleTelegramOidcLogin() {
    const section = currentAdminSection();
    const query = section ? `?admin=${section.id}` : window.location.search;
    window.location.href = `/api/v1/auth/telegram/login${query}`;
  }

  const canUseMiniApp = isMiniApp && authModes.telegramMiniApp && hasMiniAppInitData;
  const canUseOidc = !isMiniApp && authModes.telegramOidc;
  const showOidcLogin = canUseOidc && !accessRequired;

  return (
    <main className="auth-screen">
      <div className="auth-card auth-garage">
        <div className="auth-cover">
          <img src={garageCover} alt="" />
          <div className="auth-wordmark"><BrandMark />{t("Чек-ин", "Check-in")}</div>
        </div>
        <div className="auth-body">
          <div className="auth-brand">
            <h1 className="auth-title">{t("Личный гараж", "My garage")}</h1>
            <p className="auth-subtitle" role="status">
              {isMiniAppLoggingIn
                ? t("Проверяем данные Telegram…", "Checking Telegram data…")
                : t("Добавляй чеки и смотри, сколько уходит на машину каждый месяц.", "Add receipts and track how much you spend on your car each month.")}
            </p>
          </div>

          {accessRequired ? (
            <AccessRequiredNotice canSubscribe={canSubscribe} onCheck={canUseOidc ? handleTelegramOidcLogin : undefined} />
          ) : closedBeta ? (
            <div className="auth-notice" role="alert">
              <strong>{t("Закрытая бета", "Closed beta")}</strong>
              {t("Для доступа откройте ссылку-приглашение в Telegram.", "Open your Telegram invitation to get access.")}
            </div>
          ) : error ? (
            <div className="auth-error" role="alert">
              {getErrorMessage(error)}
            </div>
          ) : !isMiniApp && !canUseOidc && !authModes.devBypass && !authModes.localKey ? (
            <div className="auth-notice" role="status">{t("Способ входа ещё не настроен на сервере.", "Sign-in is not configured on this server.")}</div>
          ) : null}

          {isMiniApp && !closedBeta && !authModes.telegramMiniApp ? (
            <div className="auth-notice" role="status">
              {t("Вход через Telegram Mini App сейчас недоступен.", "Telegram Mini App sign-in is unavailable.")}
            </div>
          ) : isMiniApp && !closedBeta && !hasMiniAppInitData ? (
            <div className="auth-notice" role="status">
              {t("Не удалось получить данные запуска Telegram. Закройте и откройте приложение из Telegram снова.", "Could not read launch data. Reopen the app from Telegram.")}
            </div>
          ) : null}

          {authModes.localKey && <LocalLogin />}
          {canUseMiniApp || showOidcLogin || authModes.devBypass ? (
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
                  {isMiniAppLoggingIn ? t("Входим через Telegram…", "Signing in with Telegram…") : accessRequired ? t("Проверить доступ", "Check access") : t("Войти через Telegram", "Sign in with Telegram")}
                </button>
              ) : null}

              {showOidcLogin && (
                <button type="button" className="auth-primary-btn" onClick={handleTelegramOidcLogin} disabled={isDevLoggingIn}>
                  <TelegramIcon />
                  {t("Войти через Telegram", "Sign in with Telegram")}
                </button>
              )}

              {authModes.devBypass ? (
                <button
                  type="button"
                  className={
                    canUseMiniApp || showOidcLogin ? "auth-secondary-btn" : "auth-primary-btn"
                  }
                  onClick={onDevLogin}
                  disabled={isDevLoggingIn || isMiniAppLoggingIn}
                >
                  {isDevLoggingIn ? t("Входим…", "Signing in…") : t("Локальный вход (dev)", "Local sign-in (dev)")}
                </button>
              ) : null}
            </div>
          ) : null}
          {!isMiniAppLoggingIn && communityUrl && <TelegramLink className="support-link" href={communityUrl}>{t("Канал Чек-ин", "Check-in channel")}</TelegramLink>}
          <SupportLink source="login" />
          <LanguageSwitch className="support-link" />
        </div>
      </div>
    </main>
  );
}
