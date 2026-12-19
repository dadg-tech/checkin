# DriveIn in ChatGPT

Replace `https://garage.example` in the manifests and commands with your public Check-in origin.

The instructions below cover direct connection to the Go server.

## Connecting via OAuth

1. In ChatGPT web, open your private DriveIn plugin and connect the server. For manual developer-mode setup, use `https://garage.example/api/v1/mcp` with OAuth and dynamic client registration.
2. Sign in via Telegram on the same DriveIn account. Check the domain and scopes before approving (`read` suffices for cards). Never paste tokens into chat.
3. In a new chat in the Car project, select DriveIn and ask «Покажи мои машины», then «Покажи карточку моей машины». Cross-check odometer and request timestamp in DriveIn Profile → **Помощники в чате** → ChatGPT → **Обновить статус** (an active grant and timestamp alone do not prove data was rendered).
4. On iPhone in the same account/workspace, start a new chat, select DriveIn, and repeat: verify card expansion, odometer match, and theme switching. Revoke the test connection in Profile and confirm a new request prompts for login (do not treat cached responses as proof of access).
5. [Custom MCP servers](https://help.openai.com/en/articles/12584461) are documented for web only. [Sites](https://help.openai.com/en/articles/20001256) supports hosting apps with private access, with no guarantee of iOS execution — if the plugin is missing on iOS, test in Safari web. This repo's Sites preview does not include the Go API.

## Implementation

The embedded Go SDK serves stateless Streamable HTTP. Scopes are checked on every request before registering tools; the user comes from the token and car access is enforced server-side with no separate proxy. Available tools depend on granted scopes (OAuth defaults to `read`; write, management, passport, and expense editing require explicit scopes the client may not request). Always ask for confirmation before mutations. See [the MCP contract](../../shared/api-contract.md#mcp-endpoints).

Resource `ui://drivein/garage-v1.html` renders `get_car`, `get_service_history`, `get_summary`, `get_period_analytics`, `get_maintenance`, `prepare_service_visit`, and `search_bmw`. It receives `structuredContent` via MCP Apps or `window.openai`, requests no tokens, and makes no network calls. Bump the URI version on breaking changes. The BMW reference contains examples from four datasets, not every possible VIN. After updating `shared/bmw`, run `python3 integrations/chatgpt/catalog.py`.

## Verification and packaging

From `server/`, run `go test -race ./internal/garagemcp ./internal/httpapi ./internal/store`. For the widget, install Python Playwright + Chromium and run `python3 integrations/chatgpt/widget_test.py` (tests sandbox iframe messaging, 320/390/960 px, both themes, escaping, and detail expansion on synthetic data; does not replace real-client testing).

Build the package with `python3 integrations/chatgpt/package.py`. The ZIP bundles portable manifests and standard icons. `plugin.json` defines five positive and three negative scenarios — all eight must be verified in ChatGPT against a dedicated demo garage matching `description` with no real documents. Supply test access via the portal's secure field; if reviewers cannot sign in via Telegram, arrange dedicated test-account access before submission and never disable auth checks in production.

Record a live session from OAuth connect through car selection, history, spending comparison, and revocation, and verify reviewer access to the recording. Confirm publisher name, domain ownership, countries, paid features, legal links, and support contact. In the [developer portal](https://developers.openai.com/plugins/deploy/submission), verify import, exact callback URL, tests, and declarations. Publishing and review submission are separate steps; never include user data or secrets in the archive.
