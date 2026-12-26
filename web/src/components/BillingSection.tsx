import { useQueryClient } from "@tanstack/react-query";
import { queryKeys } from "../lib/queries/keys.ts";
import { useEffect, useRef, useState } from "react";
import type { BillingAction, BillingResponse } from "@shared/types";
import { api, ApiError } from "../lib/api.ts";
import { generateIdempotencyKey } from "../lib/draft.ts";
import { t } from "../lib/i18n.ts";
import { isTelegramMiniApp } from "../lib/telegram.ts";

export function BillingSection({ isOnline }: { isOnline: boolean }) {
  const queryClient = useQueryClient();
  const [status, setStatus] = useState<BillingResponse>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const keys = useRef<Partial<Record<BillingAction, string>>>({});
  const web = !isTelegramMiniApp();
  const expiresAt = status?.premiumUntil;

  useEffect(() => {
    if (!isOnline) return;
    const controller = new AbortController();
    void api.billingStatus(controller.signal).then(
      (data) => setStatus((current) => current ?? data),
      () => undefined,
    );
    return () => controller.abort();
  }, [isOnline]);

  useEffect(() => {
    if (!expiresAt) return;
    const clear = () => {
      setStatus((current) => current?.premiumUntil === expiresAt ? { ...current, premiumUntil: undefined } : current);
      void queryClient.invalidateQueries({ queryKey: queryKeys.session });
    };
    const timeout = window.setTimeout(clear, Math.max(0, Date.parse(expiresAt) - Date.now()));
    return () => window.clearTimeout(timeout);
  }, [expiresAt, queryClient]);

  async function perform(action: BillingAction) {
    setBusy(true);
    setError("");
    try {
      const key = action === "refresh" ? undefined : (keys.current[action] ??= generateIdempotencyKey());
      const data = await api.billing(action, key);
      setStatus(data);
      void queryClient.invalidateQueries({ queryKey: queryKeys.session });
      if (web && data.checkoutUrl) window.location.assign(data.checkoutUrl);
    } catch (err) {
      if (err instanceof ApiError && err.code === "billing_checkout_canceled") {
        delete keys.current.checkout;
        setError(t("BillingSection.canceled"));
      } else {
        setError(t("BillingSection.unavailable"));
      }
    } finally {
      setBusy(false);
    }
  }

  const disabled = busy || !isOnline;
  return (
    <section className="form-group" aria-label="DADG Pay">
      <div className="form-cell" role="status">
        {expiresAt && Date.parse(expiresAt) > Date.now() ? t("BillingSection.premium") : t("BillingSection.title")}
      </div>
      {status?.linked === false && <div className="form-cell">{t("BillingSection.linkRequired")}</div>}
      <button className="disclosure-btn" type="button" disabled={disabled} onClick={() => void perform("refresh")}>
        {t("BillingSection.refresh")}
      </button>
      {web && status?.connectUrl && (
        <a className="disclosure-btn" href={status.connectUrl} referrerPolicy="no-referrer">{t("BillingSection.connect")}</a>
      )}
      {web && status?.canStartTrial && (
        <button className="disclosure-btn" type="button" disabled={disabled} onClick={() => void perform("trial")}>
          {t("BillingSection.trial")}
        </button>
      )}
      {web && status?.canCheckout && (
        <button className="disclosure-btn" type="button" disabled={disabled} onClick={() => void perform("checkout")}>
          {t("BillingSection.checkout")}
        </button>
      )}
      {status?.checkoutPending && <div className="form-cell" role="status">{t("BillingSection.pending")}</div>}
      {error && <div className="sheet-error-box" role="alert">{error}</div>}
    </section>
  );
}
