# Saved estimate review pilot

Use synthetic estimates and disposable development accounts. This branch does not enable public sales.

## Reproduce locally

1. In `server`, run `go test -count=1 ./internal/httpapi ./internal/store -run 'Test(ReviewOrder|DADGPay|MonthlyNorm|ProductAnalytics|RetentionEvent)'`. The review fixture runs a real migrated garage against local Pay and AI doubles. It tests catalog eligibility, a pending checkout, another attempt with the original key, a paid report and recovery after restart without AI.
2. In `web`, run `npm run build` and `npx playwright test e2e/estimate.spec.ts e2e/estimate-purchase.spec.ts`. The purchase test intercepts review responses. It exercises the interface, consent, failure recovery and telemetry separately from the HTTP tests.
3. For manual integration use development auth, a loopback IP for the Pay internal origin, Pay sandbox mode with the fake provider, and a dedicated RUB catalog price set through `DADG_PAY_REVIEW_PRICE_ID`. Keep that ID distinct from the subscription price. Configure the existing DADG ID and Pay integration and a test assistant. Use a linked, writable non-Club owner in a browser. The current Pay catalog must advertise both checkout and sandbox-only renewal support. Review orders never request renewal.
4. Open `/?action=estimate`, check and save the quote, then select test checkout. Reopen the saved quote after interruption. Check payment status before generating. Confirm AI processing separately. Editing the document requires saving another estimate for a new report.

## Interpret results

The admin estimate panel groups observations by account, car, surface and hashed draft within the selected date range. Use one filter throughout. The cumulative stages require all earlier observations in the same group, regardless of delivery order.

| Event | Meaning |
| --- | --- |
| estimate_started | A nonempty draft, including reopening a quote |
| estimate_reviewed | A check of that draft |
| estimate_report_shown | Recognized rows rendered |
| estimate_save_confirmed | The browser received a successful save |
| estimate_checkout_started | A test checkout action |
| estimate_purchase_confirmed | Checkout or reconciliation returned a paid state |
| estimate_paid_report_shown | The browser displayed a report, including recovery |

Use reports shown divided by started drafts for preview completion. Treat zero denominators as unknown. Purchase observations are independent counts. Reopening a saved estimate can create another draft. Never infer revenue from client events. For local fulfillment counts query the disposable development database.

```sql
SELECT status, COUNT(*) AS orders, COUNT(report_json) AS delivered
FROM review_orders GROUP BY status;
```

## Before public rollout

The current dev pilot requires a saved estimate, verified binding and local sandbox. It has no live refund feed, background settlement worker or cross-process generation lock. The standard assistant quota still applies. The catalog capability check relies on the current Pay sandbox contract. Production requires explicit merchant-mode verification, price locking, refund and quota handling, and fulfillment reconciliation. Keep existing subscriptions separate. Removing the dedicated price disables the pilot, including report retrieval, without deleting the orders.
