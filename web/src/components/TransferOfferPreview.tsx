import { useState } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import type { TransferOfferPreview as Offer } from "@shared/types";
import { api, ApiError, getErrorMessage } from "../lib/api.ts";
import { storeTransferOIDCResume } from "../lib/history-transfer-location.ts";
import { locale, t } from "../lib/i18n.ts";
import { formatOdometerKm } from "../lib/money.ts";
import { transferExpiry, transferScopeFields, transferScopeLabels } from "../lib/ownership-transfer.ts";
import { leaveTransfer, TransferScreen, type TransferScreenProps } from "./HistoryTransfer.tsx";
import { TelegramIcon } from "./Icons.tsx";
import { LocalLogin } from "./LocalLogin.tsx";

function OfferSummary({ offer }: { offer: Offer }) {
  const included = transferScopeFields.filter(field => offer.scope[field]);
  const { car, transparencyIndex: evidence } = offer;
  return (
    <>
      <h2 className="auth-subtitle">{car.name}</h2>
      <p className="auth-subtitle">
        {[car.spec, formatOdometerKm(car.odometerKm), car.maskedVin && `VIN ${car.maskedVin}`].filter(Boolean).join(" · ")}
      </p>
      {included.length > 0 ? (
        <>
          <h3 className="auth-subtitle">{t("OwnershipTransfer.included")}</h3>
          <ul aria-label={t("OwnershipTransfer.included")}>
            {included.map(field => <li key={field}>{t(transferScopeLabels[field])}</li>)}
          </ul>
        </>
      ) : <p>{t("OwnershipTransfer.carOnly")}</p>}
      {offer.totalAmountKopecks !== undefined && (
        <p>{t("OwnershipTransfer.serviceTotal", {
          amount: (offer.totalAmountKopecks / 100).toLocaleString(locale, { minimumFractionDigits: 2, maximumFractionDigits: 2 }),
        })}</p>
      )}
      <p>{t("OwnershipTransfer.evidence", {
        score: evidence.score, total: evidence.total, timely: evidence.timely, verified: evidence.verified,
      })}</p>
      <p><time dateTime={offer.expiresAt}>{transferExpiry(offer.expiresAt)}</time></p>
    </>
  );
}

function OfferSignIn({
  token, session, isOnline, inMiniApp, busy, error, onMiniAppLogin, onDevLogin,
}: TransferScreenProps) {
  const [storageBlocked, setStorageBlocked] = useState(false);
  const modes = session.authModes;
  const canTelegram = inMiniApp ? modes.telegramMiniApp : modes.telegramOidc;
  const canDadg = !inMiniApp && modes.dadgId;
  const canSignIn = canTelegram || canDadg || modes.localKey || modes.devBypass;

  function login(provider: "telegram" | "dadg") {
    try {
      storeTransferOIDCResume(token, "ownership");
    } catch {
      setStorageBlocked(true);
      return;
    }
    window.location.assign(`/api/v1/auth/${provider}/login?transfer=1`);
  }

  return (
    <>
      <p className="auth-subtitle">{t(session.transferPending ? "OwnershipTransfer.accountRequired" : "OwnershipTransfer.signIn")}</p>
      {error != null && <p className="auth-error" role="alert">{getErrorMessage(error)}</p>}
      {storageBlocked && <p className="auth-error" role="alert">{t("HistoryTransfer.openTheLinkInABrowserWithSession")}</p>}
      {canTelegram && (
        <button type="button" className="auth-primary-btn" disabled={busy || !isOnline}
          onClick={inMiniApp ? onMiniAppLogin : () => login("telegram")}>
          <TelegramIcon />{t(busy ? "HistoryTransfer.signingIn" : "HistoryTransfer.signInWithTelegram")}
        </button>
      )}
      {canDadg && (
        <button type="button" className="auth-secondary-btn" disabled={busy || !isOnline}
          onClick={() => login("dadg")}>{t("AuthScreen.signInWithDadgId")}</button>
      )}
      {modes.localKey && isOnline && <LocalLogin />}
      {modes.devBypass && (
        <button type="button" className="auth-secondary-btn" disabled={busy || !isOnline}
          onClick={onDevLogin}>{t("HistoryTransfer.localSignInDev")}</button>
      )}
      {!canSignIn && <p role="alert">{t("OwnershipTransfer.signInUnavailable")}</p>}
    </>
  );
}

export function TransferOfferPreview(props: TransferScreenProps) {
  const { token, verified, session, isOnline } = props;
  const [confirming, setConfirming] = useState(false);
  const valid = /^[a-zA-Z0-9_-]{43}$/.test(token);
  const preview = useQuery({
    queryKey: ["ownershipTransferPreview", session.user?.id],
    queryFn: ({ signal }) => api.previewTransferOffer(token, signal),
    enabled: valid && isOnline,
    gcTime: 0,
    staleTime: Infinity,
    retry: false,
    networkMode: "always",
  });
  const accept = useMutation({
    mutationFn: () => api.acceptTransferOffer(token),
    networkMode: "always",
    onSuccess: ({ car }) => leaveTransfer(car.id),
  });
  const failure = accept.error instanceof ApiError ? accept.error : null;
  const closed = !valid || preview.error instanceof ApiError && preview.error.status === 404
    || failure?.status === 404 || failure?.code === "transfer_offer_unavailable";
  const cannotAccept = failure?.code === "own_transfer" || failure?.code === "READ_ONLY";
  const acceptError = failure?.code === "own_transfer" ? t("OwnershipTransfer.ownOffer")
    : failure?.code === "car_limit_reached" ? t("OwnershipTransfer.carLimit")
    : failure?.code === "READ_ONLY" ? t("OwnershipTransfer.acceptReadOnly")
    : accept.error && getErrorMessage(accept.error);
  const pending = accept.isPending || accept.isSuccess;
  return (
    <TransferScreen>
      <div className="auth-brand">
        <h1 className="auth-title">{t(closed ? "HistoryTransfer.linkUnavailable" : "OwnershipTransfer.title")}</h1>
        {closed ? <p role="alert">{t("OwnershipTransfer.unavailable")}</p>
          : preview.data ? <OfferSummary offer={preview.data} />
          : isOnline && preview.isPending && <p role="status">{t("HistoryTransfer.checkingTheLink")}</p>}
      </div>
      {!closed && (
        <div className="auth-actions">
          {!isOnline && <p role="status">{t("OwnershipTransfer.offline")}</p>}
          {preview.isError && (
            <>
              <p className="auth-error" role="alert">{t("OwnershipTransfer.previewError")}</p>
              <button type="button" className="auth-primary-btn" disabled={!isOnline || preview.isFetching}
                onClick={() => void preview.refetch()}>{t("TokenControls.retry")}</button>
            </>
          )}
          {preview.data && verified && !preview.isError && (
            <>
              {acceptError && <p className="auth-error" role="alert">{acceptError}</p>}
              {confirming && !cannotAccept && <p className="auth-subtitle">{t("OwnershipTransfer.acceptPrompt")}</p>}
              {!cannotAccept && (
                <button type="button" className="auth-primary-btn" disabled={!isOnline || pending}
                  onClick={() => confirming ? accept.mutate() : setConfirming(true)}>
                  {t(pending ? "OwnershipTransfer.accepting" : confirming ? "OwnershipTransfer.confirmAccept" : "OwnershipTransfer.accept")}
                </button>
              )}
              {confirming && !cannotAccept && (
                <button type="button" className="auth-secondary-btn" disabled={pending}
                  onClick={() => { setConfirming(false); accept.reset(); }}>{t("TokenControls.cancel")}</button>
              )}
            </>
          )}
          {preview.data && !verified && <OfferSignIn {...props} />}
        </div>
      )}
      <button type="button" className="auth-secondary-btn" disabled={pending} onClick={() => leaveTransfer()}>
        {t(verified ? "HistoryTransfer.goToGarage" : "HistoryTransfer.close")}
      </button>
    </TransferScreen>
  );
}
