# User webhooks

Set `WEBHOOK_SECRET_KEY` to a stable base64-encoded 32-byte key. Generate it once with `openssl rand -base64 32` and keep it private. With the repository Compose file, put the value in the root `.env` and recreate the app. If you run the API and worker separately, configure the same key on both and restart them. Changing the key prevents decryption of existing signing secrets.

Open **Settings → Connections → MCP and API · Webhooks → Webhooks**. Enter a public HTTPS URL, choose from the five standard events (`expense.created`, `expense.updated`, `expense.deleted`, `service.completed`, and `odometer.updated`), and optionally select a car. Copy the signing secret before leaving the panel. If you lose it, delete the webhook and create a new one.

The fuel checkout sandbox pilot is disabled by default. Enable it with `FUEL_CHECKOUT_SANDBOX=true` and configure subscriptions to `fuel_checkout.*` events through the HTTP API (`POST /api/v1/webhooks`).

## Verify deliveries

Use the full `whsec_` value as the HMAC key. Verify the original request bytes before parsing JSON. This Go example takes the value of `X-Checkin-Signature` as `header`.

```go
import (
    "crypto/hmac"
    "crypto/sha256"
    "encoding/hex"
    "strings"
)

func validSignature(secret string, body []byte, header string) bool {
    raw, ok := strings.CutPrefix(header, "sha256=")
    signature, err := hex.DecodeString(raw)
    if !ok || err != nil || secret == "" {
        return false
    }
    mac := hmac.New(sha256.New, []byte(secret))
    mac.Write(body)
    return hmac.Equal(signature, mac.Sum(nil))
}
```

Use the signed body's `event` and `data` fields to process the change. Deduplicate retries by `X-Checkin-Delivery` and return a 2xx response after accepting the event. Check **Recent deliveries** for errors. A failed delivery gets up to five attempts.

`fuel_checkout.completed`, `fuel_checkout.partial`, `fuel_checkout.cancelled` and `fuel_checkout.failed` deliveries carry `FuelCheckoutOrder` fields in `data`. Unlike journal events, these payloads include `stationName` and `fuelGrade`. They are emitted only when an order reaches a terminal state; `completed` and `partial` orders also carry `linkedExpenseId`, while `cancelled` and `failed` orders carry zero amounts and no linked expense.

Each import, multi-item receipt or bulk undo sends at most the first 25 record changes to each matching webhook, plus a single current odometer change. If the last of them has `batchLimitReached: true`, more records may have changed. Use a journal export to catch up.

Refunds arrive as positive amounts with `refundOfExpenseId`. Subtract them when you total spending.

See the [event payloads and delivery contract](../shared/api-contract.md#user-webhooks).
