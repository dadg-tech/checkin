import { useCallback, useEffect, useRef, useState, type Dispatch, type SetStateAction } from "react";
import { getErrorMessage } from "../../lib/api.ts";
import type { EstimatePurchaseResponse } from "../../lib/api/car-ownership.ts";
import { useCarScope } from "../../lib/car-scope.ts";
import type { createEstimateReview } from "../../lib/estimate-review.ts";
import { t } from "../../lib/i18n.ts";
import { formatKopecks } from "../../lib/money.ts";
import { EstimateAuditReport } from "./EstimateAuditPanel.tsx";

interface PurchaseProps {
  estimateId: number;
  auditIncluded: boolean;
  flow: ReturnType<typeof createEstimateReview>;
  pendingKey: string;
  setPendingId: Dispatch<SetStateAction<number>>;
}

function priceFor(purchase?: EstimatePurchaseResponse) {
  const id = purchase?.priceId;
  const amount = purchase?.priceKopecks;
  if (!id?.trim() || !amount || amount <= 0 || !Number.isSafeInteger(amount)) return null;
  return { priceId: id, priceKopecks: amount, sandbox: purchase?.sandbox === true };
}

function openCheckout(value: string) {
  const url = new URL(value);
  if (url.protocol !== "https:" || url.username || url.password) throw new Error("Invalid checkout address");
  window.location.assign(url.href);
}

export function EstimatePurchase({ estimateId, auditIncluded, flow, pendingKey, setPendingId }: PurchaseProps) {
  const { api, carId } = useCarScope();
  const request = useRef<AbortController | null>(null);
  const [purchase, setPurchase] = useState<EstimatePurchaseResponse>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [consent, setConsent] = useState(false);

  const run = useCallback(async (action: "refresh" | "checkout" | "generate" | "reconcile", current?: EstimatePurchaseResponse) => {
    if (request.current) return;
    const price = priceFor(current);
    if ((action === "checkout" || action === "reconcile") && !price) return;
    const controller = new AbortController();
    request.current = controller;
    setBusy(true);
    setError("");
    try {
      if (action === "checkout") {
        const event = flow.observe(carId, "estimate_checkout_started");
        if (event) api.recordRetentionEvent(event);
        if (current?.status === "pending" && current.checkoutUrl) {
          openCheckout(current.checkoutUrl);
          return;
        }
      }
      const result = action === "refresh"
        ? await api.getEstimatePurchase(estimateId, controller.signal)
        : await api.requestEstimatePurchase(estimateId, action === "generate"
          ? { action: "generate" } : { action: "checkout", ...price! }, controller.signal);
      if (controller.signal.aborted) return;
      setPurchase(result);
      // Store only the estimate number. The server always rechecks ownership and payment.
      const resume = result.status === "pending" || result.status === "succeeded";
      setPendingId(id => resume ? estimateId : id === estimateId ? 0 : id);
      try {
        if (resume) sessionStorage.setItem(pendingKey, String(estimateId));
        else if (sessionStorage.getItem(pendingKey) === String(estimateId)) sessionStorage.removeItem(pendingKey);
      } catch { /* The saved estimate selector also works without browser storage. */ }
      if ((action === "checkout" || action === "reconcile") && (result.status === "succeeded" || result.status === "ready")) {
        const confirmed = flow.observe(carId, "estimate_purchase_confirmed");
        if (confirmed) api.recordRetentionEvent(confirmed);
      }
      if (action === "checkout" && result.status === "pending" && result.checkoutUrl) openCheckout(result.checkoutUrl);
    } catch (err) {
      if (!controller.signal.aborted) setError(getErrorMessage(err));
    } finally {
      if (request.current === controller) {
        request.current = null;
        setBusy(false);
      }
    }
  }, [api, carId, estimateId, flow, pendingKey, setPendingId]);

  useEffect(() => {
    void run("refresh");
    return () => {
      request.current?.abort();
      request.current = null;
    };
  }, [run]);

  useEffect(() => {
    if (purchase?.status === "ready" && purchase.report) {
      const delivered = flow.observe(carId, "estimate_paid_report_shown");
      if (delivered) api.recordRetentionEvent(delivered);
    }
  }, [api, carId, flow, purchase]);

  const status = purchase?.status;
  const price = priceFor(purchase);
  const offer = status === "available" || status === "pending" || status === "canceled";
  if (status === "disabled" || (!purchase && !error) || (offer && status !== "pending" && auditIncluded)) return null;
  const incomplete = (offer && !price) || (status === "ready" && !purchase?.report);
  return <section className="own-card own-stack" aria-label={t("EstimateReview.purchase")}>
    <h3>{t("EstimateReview.purchase")}</h3>
    {purchase?.sandbox === true && <p className="own-note">{t("EstimateReview.sandbox")}</p>}
    {status === "ready" && purchase?.report && <EstimateAuditReport result={purchase.report} />}
    {status === "refunded" && <span role="status">{t("EstimateReview.refunded")}</span>}
    {status === "succeeded" && <>
      <span role="status">{t("EstimateReview.paid")}</span>
      <p className="own-note">{t("EstimateAuditPanel.ai")}{purchase?.provider ? ` (${purchase.provider})` : ""} {t("EstimateAuditPanel.willReceiveTheEstimateTextAndInformationAbout")}</p>
      <label><input type="checkbox" checked={consent} disabled={busy}
        onChange={event => setConsent(event.target.checked)} />{t("EstimateReview.consent")}</label>
      <button type="button" disabled={busy || !consent} onClick={() => void run("generate")}>
        {busy ? t("EstimateAuditPanel.reviewing") : t("EstimateAuditPanel.sendEstimateToAI")}
      </button>
    </>}
    {offer && <>
      <p className="own-note">{t("EstimateReview.offer")}</p>
      {status === "canceled" && <span role="status">{t("BillingSection.canceled")}</span>}
      {status === "pending" && <span role="status">{t("EstimateReview.pending")}</span>}
      {price && <button type="button" disabled={busy} onClick={() => void run("checkout", purchase)}>
        {status === "pending" ? t("EstimateReview.resume") : t("EstimateReview.checkout")} · {formatKopecks(price.priceKopecks, { currency: "RUB" })}
      </button>}
    </>}
    {(error || incomplete) && <span role="alert" className="own-error">{error || t("BillingSection.unavailable")}</span>}
    {(status === "pending" || error || incomplete) && <button type="button" disabled={busy}
      onClick={() => void run(status === "pending" && price ? "reconcile" : "refresh", purchase)}>
      {t("EstimateReview.refresh")}
    </button>}
  </section>;
}
