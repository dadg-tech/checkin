import { t } from '../lib/i18n.ts';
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
                <div className="auth-cover-header">
                  <div className="auth-wordmark"><BrandMark />{t("HistoryTransfer.checkIn")}</div>
                </div>
              </div>
              <div className="auth-body">
                <div className="auth-brand">
                  <h1 className="auth-title">{unavailable ? t("HistoryTransfer.linkUnavailable") : t("HistoryTransfer.historyTransfer")}</h1>
                  {unavailable ? (
                    <p role="alert" className="auth-subtitle">
                      {t("HistoryTransfer.theLinkHasExpiredWasRevokedOrHas")}
                    </p>
                  ) : preview.data ? (
                    <>
                      <h2 className="auth-subtitle">{preview.data.name}</h2>
                      {verified && session.user?.displayName && <p className="auth-subtitle">{t("HistoryTransfer.recipient")} {session.user.displayName}</p>}
                      <p className="auth-subtitle">
                        {t("HistoryTransfer.yourGarageWillReceiveMaintenancePartsOdometerReadings")}
                      </p>
                      <p className="auth-subtitle">
                        {verified
                          ? t("HistoryTransfer.afterConfirmationTheCarIsArchivedInThe")
                          : t("HistoryTransfer.signInWithTelegramToAcceptTheTransfer")}
                      </p>
                    </>
                  ) : preview.isPending && <p role="status">{t("HistoryTransfer.checkingTheLink")}</p>}
                </div>
                {!unavailable && problem != null && <p className="auth-error" role="alert">{getErrorMessage(problem)}</p>}
                {storageBlocked && <p className="auth-error" role="alert">{t("HistoryTransfer.openTheLinkInABrowserWithSession")}</p>}
                <div className="auth-actions">
                  {!unavailable && (preview.isError ? (
                    <button className="auth-primary-btn" onClick={() => void preview.refetch()}>{t("HistoryTransfer.checkAgain")}</button>
                  ) : preview.data && (verified ? (
                    <button className="auth-primary-btn" disabled={accept.isPending || accept.isSuccess}
                      onClick={() => accept.mutate()}>
                      {accept.isPending ? t("HistoryTransfer.acceptingHistory") : t("HistoryTransfer.acceptHistory")}
                    </button>
                  ) : (
                    <>
                      {canLogin && (
                        <button className="auth-primary-btn" disabled={busy} onClick={inMiniApp ? onMiniAppLogin : login}>
                          <TelegramIcon />{busy ? t("HistoryTransfer.signingIn") : t("HistoryTransfer.signInWithTelegram")}
                        </button>
                      )}
                      {session.authModes.devBypass && (
                        <button className="auth-secondary-btn" disabled={busy} onClick={onDevLogin}>{t("HistoryTransfer.localSignInDev")}</button>
                      )}
                      {!canLogin && !session.authModes.devBypass && <p role="alert">{t("HistoryTransfer.telegramSignInIsCurrentlyUnavailable")}</p>}
                    </>
                  )))}
                  <button className="auth-secondary-btn" disabled={accept.isPending} onClick={() => leaveTransfer()}>
                    {session.authenticated ? t("HistoryTransfer.goToGarage") : t("HistoryTransfer.close")}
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
