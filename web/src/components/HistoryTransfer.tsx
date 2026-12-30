import { locale, t } from '../lib/i18n.ts';
import { useState, type ReactNode } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import type { SessionResponse } from "@shared/types";
import { garageCover, HeroImage } from "../ui/HeroImage.tsx";
import { api, ApiError, getErrorMessage } from "../lib/api.ts";
import { HistoryRecordLabel } from "./HistorySelection.tsx";
import { BrandMark, TelegramIcon } from "../ui/Icon.tsx";

import { clearPendingTransfer, storeTransferOIDCResume } from "../lib/history-transfer-location.ts";

export function leaveTransfer(carId?: number) {
  clearPendingTransfer();
  // Reload both the garage list and the session, including a new guest grant.
  window.location.replace(carId ? `/?car=${carId}` : "/");
}

export interface TransferScreenProps {
  token: string;
  verified: boolean;
  session: SessionResponse;
  inMiniApp: boolean;
  isOnline: boolean;
  busy: boolean;
  error: unknown;
  onMiniAppLogin: () => void;
  onDevLogin: () => void;
}

export function TransferScreen({ children }: { children: ReactNode }) {
  return (
    <div className="app-stage flex justify-center">
      <div className="app-viewport relative flex flex-col">
        <div className="app-canvas relative min-h-0 flex flex-col">
          <main className="auth-screen">
            <div className="auth-card auth-garage">
              <div className="auth-cover">
                <HeroImage src={garageCover} width="1536" height="1024" />
                <div className="auth-cover-header relative z-2 flex items-center justify-between gap-2 flex-wrap">
                  <div className="auth-wordmark flex items-center gap-2"><BrandMark />{t("HistoryTransfer.checkIn")}</div>
                </div>
              </div>
              <div className="auth-body grid content-center grid-cols-1">{children}</div>
            </div>
          </main>
        </div>
      </div>
    </div>
  );
}

export function HistoryTransfer({
  token, verified, session, inMiniApp, busy, error, onMiniAppLogin, onDevLogin,
}: TransferScreenProps) {
  const [storageBlocked, setStorageBlocked] = useState(false);
  const valid = /^[a-zA-Z0-9_-]{43}$/.test(token);
  const preview = useQuery({
    queryKey: ["historyTransfer", session.user?.id, verified],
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
      storeTransferOIDCResume(token);
    } catch {
      setStorageBlocked(true);
      return;
    }
    window.location.assign("/api/v1/auth/telegram/login?transfer=1");
  }

  const problem = preview.error ?? accept.error ?? error;
  const unavailable = !valid || (problem instanceof ApiError && problem.status === 404);
  const selection = preview.data?.records;
  const canAccept = verified && !preview.data?.signIn;
  const canLogin = inMiniApp ? session.authModes.telegramMiniApp : session.authModes.telegramOidc;
  return (
    <TransferScreen>
      <div className="auth-brand grid gap-2">
        <h1 className="auth-title">{unavailable ? t("HistoryTransfer.linkUnavailable") : t("HistoryTransfer.historyTransfer")}</h1>
        {unavailable ? (
          <p role="alert" className="auth-subtitle">
            {t("HistoryTransfer.theLinkHasExpiredWasRevokedOrHas")}
          </p>
        ) : preview.data ? (
          <>
            {preview.data.name && <h2 className="auth-subtitle">{preview.data.name}</h2>}
            {verified && session.user?.displayName && <p className="auth-subtitle">{t("HistoryTransfer.recipient")} {session.user.displayName}</p>}
            {selection ? <>
              <p className="auth-subtitle">{t("HistorySelection.acceptCopy")}</p>
              <ul aria-label={t("HistorySelection.preview")}>
                {selection.map((record, index) => <li key={index}><HistoryRecordLabel record={record} /></li>)}
              </ul>
              {preview.data.expiresAt && <p>{t("HistorySelection.expires", {
                date: new Date(preview.data.expiresAt * 1000).toLocaleString(locale),
              })}</p>}
              <p className="auth-subtitle">{t("HistorySelection.exclusions")}</p>
            </> : <>
              {preview.data.name && <p className="auth-subtitle">
                {t("HistoryTransfer.yourGarageWillReceiveMaintenancePartsOdometerReadings")}
              </p>}
              <p className="auth-subtitle">
                {canAccept ? t("HistoryTransfer.afterConfirmationTheCarIsArchivedInThe")
                  : preview.data.signIn ? t("HistorySelection.signIn") : t("HistoryTransfer.signInWithTelegramToAcceptTheTransfer")}
              </p>
            </>}
          </>
        ) : preview.isPending && <p role="status">{t("HistoryTransfer.checkingTheLink")}</p>}
      </div>
      {!unavailable && problem != null && <p className="auth-error" role="alert">{getErrorMessage(problem)}</p>}
      {storageBlocked && <p className="auth-error" role="alert">{t("HistoryTransfer.openTheLinkInABrowserWithSession")}</p>}
      <div className="auth-actions flex flex-col gap-3">
        {!unavailable && (preview.isError ? (
          <button className="auth-primary-btn" onClick={() => void preview.refetch()}>{t("HistoryTransfer.checkAgain")}</button>
        ) : preview.data && (canAccept ? (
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
    </TransferScreen>
  );
}
