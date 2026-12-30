import { useQueryClient } from "@tanstack/react-query";
import { queryKeys } from "../lib/queries/keys.ts";
import { useEffect, useRef, useState } from "react";
import type { BillingAction, BillingOffer, BillingResponse } from "@shared/types";
import { api, ApiError } from "../lib/api.ts";
import { checkoutKey, finishCheckout } from "../lib/billing-checkout.ts";
import { generateIdempotencyKey } from "../lib/draft.ts";
import { locale, t } from "../lib/i18n.ts";
import { billingDuration } from "../lib/billing-offer.ts";
import { formatKopecks } from "../lib/money.ts";
import { isTelegramMiniApp } from "../lib/telegram.ts";

export function BillingSection({ isOnline }: { isOnline: boolean }) {
  const queryClient = useQueryClient();
  const [status, setStatus] = useState<BillingResponse>();
  const [lastCheckedAt, setLastCheckedAt] = useState<number>();
  const [statusFailed, setStatusFailed] = useState(false);
  const [checkingStatus, setCheckingStatus] = useState(false);
  const [retry, setRetry] = useState(0);
  const lastRetry = useRef(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const trialKey = useRef<string | undefined>(undefined);
  const web = !isTelegramMiniApp();
  const expiresAt = status?.premiumUntil;

  useEffect(() => {
    if (busy) return;
    const controller = new AbortController();
    const retryRequested = retry !== lastRetry.current;
    lastRetry.current = retry;
    const remaining = expiresAt ? Date.parse(expiresAt) - Date.now() : 0;
    if (!isOnline && !expiresAt) return;
    let timer: number;
    const reload = async () => {
      setCheckingStatus(true);
      try {
        const data = await api.billingStatus(controller.signal);
        if (controller.signal.aborted) return;
        setLastCheckedAt(Date.now());
        setStatusFailed(false);
        setStatus((current) => ({
          ...(data.linked && current?.checkoutScope === data.checkoutScope ? current : undefined),
          ...data,
          premiumUntil: data.premiumUntil,
          entitlements: data.entitlements,
          checkoutScope: data.checkoutScope,
          canCheckout: data.canCheckout,
        }));
        if (expiresAt !== data.premiumUntil) void queryClient.invalidateQueries({ queryKey: queryKeys.session });
      } catch {
        if (controller.signal.aborted) return;
        setStatusFailed(true);
        if (expiresAt && Date.parse(expiresAt) <= Date.now()) {
          setStatus((current) => current ? { ...current, premiumUntil: undefined, entitlements: undefined } : current);
          void queryClient.invalidateQueries({ queryKey: queryKeys.session });
        }
      } finally {
        if (!controller.signal.aborted) setCheckingStatus(false);
      }
      timer = window.setTimeout(() => void reload(), 30_000);
    };
    const maxTimeoutMs = 2_147_483_647;
    const expireOffline = () => {
      if (controller.signal.aborted || !expiresAt) return;
      const left = Date.parse(expiresAt) - Date.now();
      if (left > 0) {
        timer = window.setTimeout(expireOffline, Math.min(left, maxTimeoutMs));
        return;
      }
      if (Date.parse(expiresAt) <= Date.now()) {
        setStatus((current) => current ? { ...current, premiumUntil: undefined, entitlements: undefined } : current);
      }
    };
    timer = window.setTimeout(
      () => {
        if (isOnline) void reload();
        else expireOffline();
      },
      isOnline ? (retryRequested ? 0 : Math.max(0, Math.min(remaining, 30_000))) : Math.min(Math.max(0, remaining), maxTimeoutMs),
    );
    return () => {
      controller.abort();
      window.clearTimeout(timer);
    };
  }, [isOnline, busy, expiresAt, queryClient, retry]);

  async function perform(action: BillingAction, offer?: BillingOffer) {
    setCheckingStatus(false);
    setBusy(true);
    setError("");
    const scope = offer?.checkoutScope;
    const duration = action === "trial" ? status?.trialDuration : offer?.duration;
    let key: string | undefined;
    try {
      if (action === "checkout") {
        if (!scope) throw new Error("Missing checkout scope");
        key = checkoutKey(window.localStorage, scope, generateIdempotencyKey);
      } else if (action === "trial") {
        key = trialKey.current ??= generateIdempotencyKey();
      }
      const data = await api.billing(action, key, scope, duration, offer?.priceKopecks);
      if (data.checkoutSettled && scope && key) finishCheckout(window.localStorage, scope, key);
      setStatus(data);
      setStatusFailed(false);
      setLastCheckedAt(Date.now());
      void queryClient.invalidateQueries({ queryKey: queryKeys.session });
      if (web && data.checkoutUrl) window.location.assign(data.checkoutUrl);
    } catch (err) {
      if (err instanceof ApiError && err.code === "billing_checkout_canceled") {
        if (scope && key) finishCheckout(window.localStorage, scope, key);
        setError(t("BillingSection.canceled"));
      } else if (err instanceof ApiError && err.code === "billing_checkout_scope_changed") {
        setStatus(undefined);
        setError(t("BillingSection.changed"));
      } else {
        setError(t("BillingSection.unavailable"));
      }
    } finally {
      setBusy(false);
    }
  }

  const disabled = busy || !isOnline;
  const statusUnavailable = statusFailed || !isOnline;
  const active = expiresAt && Date.parse(expiresAt) > Date.now();
  const benefits = status?.entitlements;
  return (
    <section className="form-group" aria-label="DADG Pay">
      <div className="form-cell" role="status">
        {!status && !statusUnavailable ? t("R5Account.billingChecking")
          : !status ? t("R5Account.billingUnknown")
          : active && expiresAt ? t("BillingSection.premiumUntil", {
          date: new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeStyle: "short" }).format(new Date(expiresAt)),
        }) : t("BillingSection.title")}
      </div>
      {statusUnavailable && <div className="sheet-error-box">
        <span role="status">{!isOnline ? t("More.offline") : t("R5Account.billingUnavailable")}
          {lastCheckedAt !== undefined && <> {t("R5Account.billingLastChecked", {
            date: new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeStyle: "short" }).format(lastCheckedAt),
          })}</>}
        </span>
        <button type="button" className="sheet-retry-btn min-h-tap shrink-0"
          disabled={disabled || checkingStatus} onClick={() => setRetry(value => value + 1)}>{t("App.retry")}</button>
      </div>}
      <div className="pwa-hint-cell">
        {active ? (
          <>
            {benefits?.maxCars ? t("BillingSection.cars", { count: benefits.maxCars }) : null}
            {benefits?.reportInsights && <> {t("BillingSection.insights")}</>}
          </>
        ) : t("BillingSection.benefits")}
        {" "}{t("BillingSection.expiration")}
      </div>
      {status?.linked === false && <div className="form-cell">{t("BillingSection.linkRequired")}</div>}
      {status && !statusUnavailable && <button className="disclosure-btn" type="button" disabled={disabled} onClick={() => void perform("refresh")}>
        {web && status.linked ? t("BillingSection.offers") : t("BillingSection.refresh")}
      </button>}
      {web && !statusUnavailable && status?.connectUrl && (
        <a className="disclosure-btn" href={status.connectUrl} referrerPolicy="no-referrer">{t("BillingSection.connect")}</a>
      )}
      {web && status?.canStartTrial && status.trialDuration && (
        <button className="disclosure-btn" type="button" disabled={disabled || statusUnavailable} onClick={() => void perform("trial")}>
          {t("BillingSection.trial", { duration: billingDuration(status.trialDuration) })}
        </button>
      )}
      {web && status?.canCheckout && status.offers?.map((offer) => (
        <button className="disclosure-btn" type="button" key={offer.checkoutScope} disabled={disabled || statusUnavailable} onClick={() => void perform("checkout", offer)}>
          {t("BillingSection.checkout", {
            duration: billingDuration(offer.duration),
            price: formatKopecks(offer.priceKopecks, { currency: "RUB" }),
          })}
        </button>
      ))}
      {web && status?.canCheckout && !!status.offers?.length && (
        <div className="pwa-hint-cell">{t("BillingSection.noRenewal")}</div>
      )}
      {web && !statusUnavailable && status?.manageUrl && (
        <a className="disclosure-btn" href={status.manageUrl} referrerPolicy="no-referrer">{t("BillingSection.manage")}</a>
      )}
      {status?.checkoutPending && <div className="form-cell" role="status">{t("BillingSection.pending")}</div>}
      {error && <div className="sheet-error-box" role="alert">{error}</div>}
    </section>
  );
}
