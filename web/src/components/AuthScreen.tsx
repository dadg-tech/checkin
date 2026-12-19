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
          <div className="auth-wordmark"><BrandMark />Чек-ин</div>
        </div>
        <div className="auth-body">
          <div className="auth-brand">
            <h1 className="auth-title">Личный гараж</h1>
            <p className="auth-subtitle" role="status">
              {isMiniAppLoggingIn
                ? "Проверяем данные Telegram…"
                : "Добавляй чеки и смотри, сколько уходит на машину каждый месяц."}
            </p>
          </div>

          {accessRequired ? (
            <AccessRequiredNotice canSubscribe={canSubscribe} onCheck={canUseOidc ? handleTelegramOidcLogin : undefined} />
          ) : closedBeta ? (
            <div className="auth-notice" role="alert">
              <strong>Закрытая бета</strong>
              Для доступа откройте ссылку-приглашение в Telegram.
            </div>
          ) : error ? (
            <div className="auth-error" role="alert">
              {getErrorMessage(error)}
            </div>
          ) : !isMiniApp && !canUseOidc && !authModes.devBypass ? (
            <div className="auth-notice" role="status">Способ входа ещё не настроен на сервере.</div>
          ) : null}

          {isMiniApp && !closedBeta && !authModes.telegramMiniApp ? (
            <div className="auth-notice" role="status">
              Вход через Telegram Mini App сейчас недоступен.
            </div>
          ) : isMiniApp && !closedBeta && !hasMiniAppInitData ? (
            <div className="auth-notice" role="status">
              Не удалось получить данные запуска Telegram. Закройте и откройте приложение из Telegram снова.
            </div>
          ) : null}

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
                  {isMiniAppLoggingIn ? "Входим через Telegram…" : accessRequired ? "Проверить доступ" : "Войти через Telegram"}
                </button>
              ) : null}

              {showOidcLogin && (
                <button type="button" className="auth-primary-btn" onClick={handleTelegramOidcLogin} disabled={isDevLoggingIn}>
                  <TelegramIcon />
                  Войти через Telegram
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
                  {isDevLoggingIn ? "Входим…" : "Локальный вход (dev)"}
                </button>
              ) : null}
            </div>
          ) : null}
          {!isMiniAppLoggingIn && communityUrl && <TelegramLink className="support-link" href={communityUrl}>Канал DriveIn</TelegramLink>}
          <SupportLink source="login" />
        </div>
      </div>
    </main>
  );
}
