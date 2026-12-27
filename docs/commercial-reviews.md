# Saved estimate reviews

Review offers use the connected DADG Pay catalog. There is no development-mode or loopback restriction. Apply DADG Pay migration 004 first. It supplies the default review price `checkin.review.rub.v1` (₽199) and annual Pro (₽1,990). The optional `DADG_PAY_REVIEW_PRICE_ID` override must identify a one-time RUB price on a separate Check-in plan without premium access. Configure the existing DADG ID binding and assistant. A missing integration leaves the original local checks and saved estimates available. Never point a test garage at a live merchant.

Owners can return through `/?car=42&action=estimate&estimateId=7`. The application only restores an estimate belonging to the specified accessible car. A purchased report uses its own paid generation allowance. Provider rate and capacity limits still apply. Each generation holds a database lease for up to two minutes. On failure, retry generation on the same order.

## Reproduce locally

1. In `server`, run `go test -count=1 ./internal/httpapi ./internal/store -run 'Test(ReviewOrder|DADGPay|MonthlyNorm|ProductAnalytics|RetentionEvent)'`. The review fixture runs a real migrated garage against local Pay and AI doubles. It tests catalog eligibility, a pending checkout, another attempt with the original key, a paid report and recovery after restart without AI.
2. In `web`, run `npm run build` and `npx playwright test e2e/estimate.spec.ts e2e/estimate-purchase.spec.ts`. The purchase test intercepts review responses. It exercises the interface, consent, failure recovery and telemetry separately from the HTTP tests.
3. For manual integration use development auth, a loopback IP for the Pay internal origin, Pay sandbox mode with the fake provider, and the seeded one-time RUB catalog price. Keep that ID distinct from the subscription price. Configure the existing DADG ID and Pay integration and a test assistant. Use a linked, writable non-Club owner in a browser. Test with a sandbox catalog and the fake payment provider. Check-in labels sandbox offers using Pay’s sandbox-only renewal capability. Review orders never request renewal.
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

## Reconciliation

The API worker checks up to 50 due payment IDs per minute. It reads the app-scoped order and verifies the payment ID, price ID, RUB amount and currency. Pending orders are rechecked after two minutes and completed orders daily. Orders interrupted before an ID is stored can be recovered by repeating checkout from the saved estimate with the original key.

The order reader accepts cumulative successful refunds in `refunded_amount` (minor units). A full refund prevents generation and hides the report. Partial refunds reduce net sales. Older Pay releases omit this field, so Check-in cannot automatically detect those refunds. Confirm the Pay deployment exposes it before relying on net figures.

The admin order summary excludes sandbox and unpriced legacy records. It reports orders by creation date and their latest state, across channels. It does not attribute cash flow to settlement dates. The browser funnel is separate.
