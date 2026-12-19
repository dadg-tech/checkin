import { useState } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import type { SessionResponse } from "@shared/types";
import garageCover from "../assets/garage.webp";
import { api, ApiError, getErrorMessage } from "../lib/api.ts";
import { BrandMark, TelegramIcon } from "./Icons.tsx";

const transferKey = "checkin:pending-transfer";
const oidcResumePrefix = "oidc:";

function storedTransfer(): string | null {
  if (new URLSearchParams(window.location.search).get("transfer") !== "1") return null;
  try {
    return sessionStorage.getItem(transferKey) ?? "";
  } catch {
    return "";
  }
}

export function hasTransferOIDCResume(): boolean {
  return storedTransfer()?.startsWith(oidcResumePrefix) === true;
}

// Only the originating tab can resume the one-time link after OIDC.
export function transferFromLocation(): string | null {
  const fragment = new URLSearchParams(window.location.hash.slice(1)).get("transfer");
  if (fragment !== null) return fragment;
  const saved = storedTransfer();
  return saved?.startsWith(oidcResumePrefix) ? saved.slice(oidcResumePrefix.length) : saved;
}

export function clearPendingTransfer() {
  try {
    sessionStorage.removeItem(transferKey);
  } catch {
    // Storage can be disabled in an embedded browser.
  }
}

function leaveTransfer(carId?: number) {
  clearPendingTransfer();
  // Reload both the garage list and the session, including a new guest grant.
  window.location.replace(carId ? `/?car=${carId}` : "/");
}

interface HistoryTransferProps {
  token: string;
  verified: boolean;
  session: SessionResponse;
  inMiniApp: boolean;
  busy: boolean;
  error: unknown;
  onMiniAppLogin: () => void;
  onDevLogin: () => void;
}

export function HistoryTransfer({
  token, verified, session, inMiniApp, busy, error, onMiniAppLogin, onDevLogin,
}: HistoryTransferProps) {
  const [storageBlocked, setStorageBlocked] = useState(false);
  const valid = /^[a-zA-Z0-9_-]{43}$/.test(token);
  const preview = useQuery({
    queryKey: ["historyTransfer"],
    queryFn: ({ signal }) => api.previewHistoryTransfer({ token }, signal),
    gcTime: 0,
    retry: false,
    enabled: valid,
    networkMode: "always",
  });
  const accept = useMutation({
    mutationFn: () => api.acceptHistoryTransfer({ token }),
    networkMode: "always",
    onSuccess: ({ car }) => leaveTransfer(car.id),
  });

  function login() {
    try {
      sessionStorage.setItem(transferKey, oidcResumePrefix + token);
    } catch {
      setStorageBlocked(true);
      return;
    }
    window.location.assign("/api/v1/auth/telegram/login?transfer=1");
  }

  const problem = preview.error ?? accept.error ?? error;
  const unavailable = !valid || (problem instanceof ApiError && problem.status === 404);
  const canLogin = inMiniApp ? session.authModes.telegramMiniApp : session.authModes.telegramOidc;
  return (
    <div className="app-stage">
      <div className="app-viewport">
        <div className="app-canvas">
          <main className="auth-screen">
            <div className="auth-card auth-garage">
              <div className="auth-cover">
                <img src={garageCover} alt="" />
                <div className="auth-wordmark"><BrandMark />Чек-ин</div>
              </div>
              <div className="auth-body">
                <div className="auth-brand">
                  <h1 className="auth-title">{unavailable ? "Ссылка недоступна" : "Передача истории"}</h1>
                  {unavailable ? (
                    <p role="alert" className="auth-subtitle">
                      Срок действия истёк, ссылку отозвали или историю уже приняли. Проверьте гараж или обратитесь к продавцу.
                    </p>
                  ) : preview.data ? (
                    <>
                      <h2 className="auth-subtitle">{preview.data.name}</h2>
                      {verified && session.user?.displayName && <p className="auth-subtitle">Получатель — {session.user.displayName}</p>}
                      <p className="auth-subtitle">
                        В вашем гараже появятся работы, детали, замеры пробега, план ТО и шины. Цены, личные заметки и файлы останутся у продавца.
                      </p>
                      <p className="auth-subtitle">
                        {verified
                          ? "После подтверждения машина перейдёт в архив продавца. Ссылку можно использовать только один раз."
                          : "Войдите через Telegram, чтобы подтвердить приём. Новым владельцам доступен гостевой вход."}
                      </p>
                    </>
                  ) : preview.isPending && <p role="status">Проверяем ссылку…</p>}
                </div>
                {!unavailable && problem != null && <p className="auth-error" role="alert">{getErrorMessage(problem)}</p>}
                {storageBlocked && <p className="auth-error" role="alert">Откройте ссылку в браузере с доступным хранилищем вкладки.</p>}
                <div className="auth-actions">
                  {!unavailable && (preview.isError ? (
                    <button className="auth-primary-btn" onClick={() => void preview.refetch()}>Проверить снова</button>
                  ) : preview.data && (verified ? (
                    <button className="auth-primary-btn" disabled={accept.isPending || accept.isSuccess}
                      onClick={() => accept.mutate()}>
                      {accept.isPending ? "Принимаем историю…" : "Принять историю"}
                    </button>
                  ) : (
                    <>
                      {canLogin && (
                        <button className="auth-primary-btn" disabled={busy} onClick={inMiniApp ? onMiniAppLogin : login}>
                          <TelegramIcon />{busy ? "Входим…" : "Войти через Telegram"}
                        </button>
                      )}
                      {session.authModes.devBypass && (
                        <button className="auth-secondary-btn" disabled={busy} onClick={onDevLogin}>Локальный вход (dev)</button>
                      )}
                      {!canLogin && !session.authModes.devBypass && <p role="alert">Вход через Telegram сейчас недоступен.</p>}
                    </>
                  )))}
                  <button className="auth-secondary-btn" disabled={accept.isPending} onClick={() => leaveTransfer()}>
                    {session.authenticated ? "Перейти в гараж" : "Закрыть"}
                  </button>
                </div>
              </div>
            </div>
          </main>
        </div>
      </div>
    </div>
  );
}
