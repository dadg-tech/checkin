# Integrating with Check-in

Start with [the HTTP and MCP contract](../shared/api-contract.md) for endpoint schemas, access checks, error codes and compatibility. The [shared TypeScript definitions](../shared/types.ts) mirror request and response payloads. Match the contract to your installed release tag.

## Check availability

A local installation can answer a read-only health request without credentials.

```sh
curl --fail --silent --show-error http://127.0.0.1:8080/api/v1/health
```

## Record one fill-up

Use an isolated test car. In Profile, open **Shortcuts and webhooks** and generate a fuel token scoped to that car. Keep it in a secret store. This writes a record. Replace the example URL with the HTTPS endpoint and use a new stable receipt identifier for each distinct transaction. The example assumes a USD ledger with a current reading below 50,000 km.

```sh
curl --fail-with-body --silent --show-error \
  -H "Authorization: Bearer ${CHECKIN_FUEL_TOKEN:?set a test token}" \
  -H 'Content-Type: application/json' \
  -H 'Idempotency-Key: demo-fill-001' \
  --data '{"ledgerCurrency":"USD","amountMinor":"4250","liters":"35.50","odometerKm":"50000","tank":"full"}' \
  https://garage.example/api/v1/hooks/fuel
```

The expense is USD 42.50. Expect 201 on creation or 200 on replay. After a timeout retry with the same key and body. A 409 indicates a conflict. Inspect the original receipt before retrying. Check the scope and revocation state for 401 or 403. Use a separate odometer token for `/api/v1/hooks/odometer`. Hooks accept server-to-server requests without a browser Origin header and limit JSON to 4 KiB.

## Choose the narrowest permission

- [Home Assistant](../integrations/home-assistant/README.md) offers a configuration package for fuel. [Odometer automation](../integrations/README.md) can send mileage separately.
- [MCP](../shared/api-contract.md) uses scoped permissions. Start with read access. Revoke unused connections in Profile.
- Browser session routes require their documented session and origin checks. A webhook token cannot act as a browser session. Use synthetic test data and never post access keys, diagnostic dumps or real vehicle identifiers.
