# Partner pilots

## 4.2 Benzuber fuel checkout

**Decision on [issue #57](https://github.com/dadg-tech/checkin/issues/57)**. Hold payment implementation until Benzuber confirms partner eligibility, sandbox access, pilot station coverage and commercial terms. Revisit the decision after an end-to-end sandbox run in mobile browsers and Telegram Mini Apps.

The server ships a gated sandbox adapter only (`FUEL_CHECKOUT_SANDBOX=true`; disabled routes return `503 fuel_checkout_disabled`, see [api-contract.md](../shared/api-contract.md#sandbox-fuel-checkout-disabled-by-default)). Reconciliation is idempotent per `(provider, external_order_id)` and logs one fuel expense for a completed or partial fill-up; no live vendor endpoint is called until eligibility and commercial terms are confirmed.

### Public evidence

| Topic | What the provider documents | Evidence |
| --- | --- | --- |
| WebView checkout | Benzuber supplies station selection, checkout and order tracking UI. The partner initializes the session at `/order/init/`, can poll order status, and can receive creation, completion and cancellation callbacks. Benzuber sends the order to the station after the partner confirms the payment hold. | [WebView API](https://dev.benzuber.ru/partner-app/webview/), [payment hold confirmation](https://dev.benzuber.ru/partner-app/webview/#accept) |
| WebView fiscal receipts | When the contract assigns receipt issuance to Benzuber, the `POST /receipt` callback sends the order ID and an OFD receipt URL. | [Receipt callback](https://dev.benzuber.ru/partner-app/webview/#order-receipt) |
| Acquiring API | The partner integrates user authorization, card binding and order processing. The card binding flow opens a bank-hosted form. `GET /order/{orderid}/cancel/` attempts cancellation, and order status includes a `Receipt` link. | [Acquiring API](https://dev.benzuber.ru/partner-app/api-benzuber-acquiring/) |
| Coverage | Benzuber lists Tatarstan in its public coverage and documents a partner-scoped `/stations/` endpoint. The Kazan stations available to Check-in still need confirmation against the pilot account. | [Benzuber coverage](https://benzuber.ru/toplivnaya-karta-2-0/), [partner station list](https://dev.benzuber.ru/partner-app/api-benzuber-acquiring/#stations) |

Confirm the partner-specific `apikey`, base URL, test stations, onboarding eligibility, acquiring fees, settlement and support terms. Confirm who issues the fiscal receipt and handles post-settlement refunds, reversals and partial fills. The documented cancellation attempt covers an existing order and does not establish the refund process or liability.

Evaluate WebView first for its provider-supplied checkout UI. Sandbox testing needs to cover successful and interrupted checkout, banking redirects, duplicate callbacks, partial fills, cancellation, refunds and receipt delivery. A proposed Telegram fallback opens checkout in the external browser and lets Check-in recover the result using an opaque order reference and server-side polling. Mobile browser and Telegram returns remain untested. A future approved pilot should log the final liters and settled amount once per provider order and keep manual fill-up entry available.

### Illustrative monthly costs

At 1,000 fill-ups of 2,500 RUB each, monthly payment volume would be 2.5 million RUB. These scenarios use assumed rates.

| Driver | Assumption | Monthly cost |
| --- | --- | ---: |
| Net payment cost | 0.5%, 1.5% or 2.5% of payment volume | 12,500 / 37,500 / 62,500 RUB |
| Payment hold integration | WebView still needs partner-side hold orchestration, reconciliation of captures and releases, and recovery for interrupted checkout | Engineering and operating effort unpriced. [Payment hold confirmation](https://dev.benzuber.ru/partner-app/webview/#accept) |
| Support | 10 tickets × 10 minutes × 1,500 RUB/hour | 2,500 RUB |
| Reconciliation and monitoring | Existing server and database capacity | 0 RUB incremental infrastructure assumed |

At 1.5%, these assumptions give 40,000 RUB/month in payment and support costs. Actual settlement terms, refund handling, reconciliation labor and any revenue share will determine the pilot economics.

## 4.3 Kazan workshop handoff

[Питстоп BMW (Ателье БМВ)](https://pitstop-bmw.ru/) is a Kazan BMW specialist that advertises mechanical and electrical repair, parts and business services. Its public site provides no booking, estimate or invoice API documentation. A bilateral pilot would need agreement on the handoff channel, staff effort, revisions, invoice format, consent handling and support. A proposed zero-commission pilot keeps workshop quotes and Check-in prices intact. Its economics depend on staff time per handoff and any incremental Check-in subscription conversion. The manual visit and expense workflows stay available.

The local adapter in [workshop-handoff.ts](../integrations/partners/workshop-handoff.ts) takes a consent-scoped request through estimate, explicit approval, invoice and owner confirmation. VIN and plate require an opt-in. Private notes and historical prices are excluded. The adapter ties each step to the vehicle, workshop and consent, checks timestamps and integer kopeck amounts, and requires the owner's explicit acceptance of new, repriced or replaced invoice lines.

The pilot uses one private SQLite confirmation file per Check-in instance, shared across adapter restarts. It records the first confirmation before sending it. Identical confirmation retries reuse that record, a changed business payload under the same key conflicts, and a second key for the same car, workshop and invoice reference is rejected. Go replays a saved response for the same operation and applicable scope. The adapter's ledger handles business-payload comparison and derives a stable HTTP idempotency key from the order identity. A definitive pre-write rejection releases the reservation after all concurrent attempts have returned definitive rejections. A successful submission, an uncertain outcome or an unfinished attempt keeps the reservation. Retry an uncertain submission with the identical payload. A legacy reservation can replay after rechecking consent and matching the original invoice and approval details. Approvals missing their line snapshot require explicit reapproval from the original estimate. If the original approval or payload cannot be verified, reconcile the existing history before retrying. Preserve the ledger for the lifetime of the pilot.

The adapter sends the signed-in owner's session cookie and numeric vehicle ID to `POST /api/v1/cars/{carId}/service-logs`. Check-in creates the repair and its linked service expense together. The local pilot caller supplies the owner role and session. A production workflow needs server-side role and consent resolution, a protected ledger lifecycle and a workshop agreement.

### Local verification

From the repository root, build the Go binary into a disposable directory and run the tests:

```sh
pilot_dir=$(mktemp -d)
(cd server && go build -o "$pilot_dir/checkin" ./cmd/server)
CHECKIN_TEST_SERVER="$pilot_dir/checkin" node --test integrations/partners/workshop-handoff{,.integration}.test.ts
web/node_modules/.bin/tsc -p integrations/partners/tsconfig.json
rm -f "$pilot_dir/checkin"
rmdir "$pilot_dir"
```

The [integration test](../integrations/partners/workshop-handoff.integration.test.ts) starts Go on loopback with a fresh SQLite garage and obtains real sessions through the local development login. It verifies a 401 without the session, a 404 with a different owner, and a 400 for invalid invoices. The repriced and replaced lines require explicit acceptance. Revoked consent blocks submission. After a definitive 400, a fresh adapter corrects the invoice using the same key and creates a service log on HTTP 201. A fresh Node process reopens the adapter ledger and gets the same response body on HTTP 200. Changed invoice or approval data and a different key for the same order are rejected. Authenticated readback returns exactly one repair and one linked service expense, both for 1,315,000 kopecks.
