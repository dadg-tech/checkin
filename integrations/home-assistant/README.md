# Home Assistant fill-ups

Use [the fuel package](checkin-fuel.yaml) to record a confirmed purchase from a Home Assistant script or automation. For automatic mileage updates, install the [odometer automation](../README.md#send-odometer-from-home-assistant) separately. Each uses its own car-specific token.

## Set up one car

1. Select the car in Check-in. Open **Profile → Shortcuts and webhooks** over HTTPS. Choose **iOS Shortcut** (the fill-up permission), name the connection “Home Assistant fuel” and create a fill-up key. Expand **For your own app** and copy the URL and access key. This works without an iPhone.
2. In Home Assistant’s `secrets.yaml`, replace both example values. Keep the `Bearer ` prefix and use the final HTTPS URL without redirects. Keep this file private.

   ```yaml
   checkin_fuel_url: "https://garage.example/api/v1/hooks/fuel"
   checkin_fuel_auth: "Bearer <fuel token>"
   ```

3. Copy `checkin-fuel.yaml` next to `configuration.yaml` and merge this entry into the existing [packages configuration](https://www.home-assistant.io/docs/configuration/packages/). If you already use a packages directory, put the file there instead.

   ```yaml
   homeassistant:
     packages:
       checkin_fuel: !include checkin-fuel.yaml
   ```

4. Check configuration and restart Home Assistant. In **Developer Tools → Actions**, run the script with an actual purchase or use a test car. This action writes to the journal.

   ```yaml
   action: script.checkin_log_fill_up
   data:
     receipt_id: "station-8-purchase-42"
     currency: "EUR"
     amount_minor: "3799"
     odometer_km: "45000"
     liters: "23.875"
     tank: partial
     day: "2026-02-28"
   ```

## Connect an automation

Call the same script after a purchase is confirmed. Use a unique, stable ID per purchase. The [REST command](https://www.home-assistant.io/integrations/rest_command/) hashes it for the idempotency header. The script never sends the receipt ID in the body. Avoid triggering on fuel-level changes alone.

- Send the car’s ledger currency and an integer amount in minor units. The example books EUR 37.99. For a foreign receipt, use the Check-in expense form to preserve the original amount and historical rate.
- Send liters with up to three decimal places, whole kilometers at or above the last recorded reading, `full` or `partial`, and the purchase date as YYYY-MM-DD.
- Check the journal after your first submission. Retrying with identical data and ID returns the same entry. An HTTP 409 indicates conflicting data for that ID. Check the existing entry before changing it.
- HTTP 400 can indicate a currency mismatch, a future date or a decreasing odometer. For 401 or 403, check the token, car access and HTTPS configuration. Tokens expire after 90 days. Replace the secret, reload the configuration and revoke the old key in Check-in.
- Restrict access to the script and automation traces. They can contain purchase details. The [hook contract](../../shared/api-contract.md#automation-tokens-and-hooks) describes permissions and request limits.

## Verify locally

Run `uv run integrations/home-assistant/test_fuel.py` from the repository root. The test uses Home Assistant Core, a temporary configuration and a loopback endpoint with dummy credentials. Run `cd server && go test ./internal/httpapi -run TestAutomationFuelLedgerCurrency` for the matching Check-in endpoint test.
