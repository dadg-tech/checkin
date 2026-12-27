import { useCallback, useEffect, useRef, useState } from "react";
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
}

export function EstimatePurchase({ estimateId, auditIncluded, flow }: PurchaseProps) {
  const { api, carId } = useCarScope();
  const request = useRef<AbortController | null>(null);
  const [purchase, setPurchase] = useState<EstimatePurchaseResponse>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [consent, setConsent] = useState(false);

  const run = useCallback(async (action: "refresh" | "checkout" | "generate" | "reconcile") => {
    if (request.current) return;
    const controller = new AbortController();
    request.current = controller;
    setBusy(true);
    setError("");
    try {
      if (action === "checkout") {
        const event = flow.observe(carId, "estimate_checkout_started");
        if (event) api.recordRetentionEvent(event);
      }
      const result = action === "refresh"
        ? await api.getEstimatePurchase(estimateId, controller.signal)
        : await api.requestEstimatePurchase(estimateId, action === "reconcile" ? "checkout" : action, controller.signal);
      if (controller.signal.aborted) return;
      setPurchase(result);
      if ((action === "checkout" || action === "reconcile") && (result.status === "succeeded" || result.status === "ready")) {
        const confirmed = flow.observe(carId, "estimate_purchase_confirmed");
        if (confirmed) api.recordRetentionEvent(confirmed);
      }
      if (action === "checkout" && result.status === "pending" && result.checkoutUrl) {
        const url = new URL(result.checkoutUrl);
        if (url.protocol !== "https:" || url.username || url.password) {
          setError(t("BillingSection.unavailable"));
          return;
        }
        window.location.assign(url.href);
      }
    } catch (err) {
      if (!controller.signal.aborted) setError(getErrorMessage(err));
    } finally {
      if (request.current === controller) {
        request.current = null;
        setBusy(false);
      }
    }
  }, [api, carId, estimateId, flow]);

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

  if (!purchase || purchase.status === "disabled") return null;
  if (purchase.status === "ready" && !purchase.report) return <span role="alert">{t("BillingSection.unavailable")}</span>;
  const { status, provider, report, priceKopecks } = purchase;
  const price = priceKopecks && priceKopecks > 0 && Number.isSafeInteger(priceKopecks)
    ? formatKopecks(priceKopecks, { currency: "RUB" }) : null;
  if (auditIncluded && (status === "available" || status === "canceled")) return null;
  return <section className="own-card own-stack" aria-label={t("EstimateReview.purchase")}>
    <h3>{t("EstimateReview.purchase")}</h3>
    {status === "ready" && report ? <EstimateAuditReport result={report} /> :
      status === "succeeded" ? <>
        <span role="status">{t("EstimateReview.paid")}</span>
        <p className="own-note">{t("EstimateAuditPanel.ai")}{provider ? ` (${provider})` : ""} {t("EstimateAuditPanel.willReceiveTheEstimateTextAndInformationAbout")}</p>
        <label><input type="checkbox" checked={consent} disabled={busy}
          onChange={event => setConsent(event.target.checked)} />{t("EstimateReview.consent")}</label>
        <button type="button" disabled={busy || !consent} onClick={() => void run("generate")}>
          {busy ? t("EstimateAuditPanel.reviewing") : t("EstimateAuditPanel.sendEstimateToAI")}
        </button>
      </> : <>
        <p className="own-note">{t("EstimateReview.offer")}</p>
        {status === "canceled" && <span role="status">{t("BillingSection.canceled")}</span>}
        {status === "pending" && <span role="status">{t("EstimateReview.pending")}</span>}
        {price ? <button type="button" disabled={busy} onClick={() => void run("checkout")}>
          {t("EstimateReview.checkout")} · {price}
        </button> : <span role="alert">{t("BillingSection.unavailable")}</span>}
      </>}
    {error && <span role="alert" className="own-error">{error}</span>}
    {(status === "pending" || error) && <button type="button" disabled={busy} onClick={() => void run(status === "pending" ? "reconcile" : "refresh")}>
      {t("EstimateReview.refresh")}
    </button>}
  </section>;
}
