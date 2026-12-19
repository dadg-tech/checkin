# HTTP API contract. Check-in

Single source of truth between `server/` (Go `net/http`) and `web/` (TypeScript). Payload shapes live in [shared/types.ts](types.ts).

## Conventions

- Base path: `/api/v1`. JSON uses `application/json; charset=utf-8`.
- Money: integer kopecks internally (`*Kopecks`); external hooks send decimal strings (`amountRub`, `liters`). Never floats.
- Dates: `YYYY-MM-DD`, months: `YYYY-MM`.
- Errors: `ApiErrorBody` (`{ error: { code, message, field? } }`).
- Auth: HTTPS cookie `__Host-checkin_session` (`Secure`), local HTTP cookie `checkin_session` (`HttpOnly`, `SameSite=Lax`, `Path=/`). All routes except health, readiness, public legal information, subscription redirect, client error reporting, auth, OAuth discovery, exchange and revocation, MCP, MCP cover uploads, hooks, public dossiers, public workshop links, public calendar feeds and transfer preview require a session. MCP, cover uploads and hooks use Bearer tokens only.
- Car scoping: `/api/v1/cars/{carId}/*` returns `404` for unknown or inaccessible cars; a family editor who can see a car receives `403` on forbidden mutations. Read-only owners get `403 READ_ONLY` on writes (reads, logout, access refresh, BMW Club consent withdrawal and revocation of book and workshop links, family permissions, MCP and automation tokens stay available).
- Idempotency: `Idempotency-Key` (nonblank, max 128 chars) is scoped per car for car writes/family invites and per account for beta invites. Identical replay returns `200`; mismatched reuse returns `400`.
- Full backups are CLI-only. CLI `restore` clears browser sessions, MCP/automation tokens, public dossiers, workshop links, personal calendar feeds, pending transfers, unused invitations and family access. Owners must invite editors again.

## Public app information

- `GET /api/v1/info`: public `AppInfoResponse` with `version` (build version, Git revision, or `dev`) and optional `supportBotUrl`, `communityUrl`, and `mcpSitesUrl` (origin of the configured Sites callback).

## Auth endpoints

- `GET /api/v1/health`: `200` `{"status":"ok"}` with headers `X-Checkin-Garage-Scope: account` and `X-Checkin-Product-Analytics: 1` (fast public liveness).
- `GET /api/v1/ready`: public `ReadinessResponse`, bounded garage table read. Returns `200` with `{"status":"ok"}` or `503` with `{"status":"unavailable"}` without diagnostics.
- `GET /api/v1/health/deep`: protected local/token deep check (`200` or `503` `DeepHealthResponse`: SQLite, reminders, Telegram poller, watchdog, golden signals). Blocked externally by Caddy; requires loopback without proxy headers or `OPS_HEALTH_TOKEN` Bearer.
- `GET /api/v1/metrics`: protected Prometheus text (`0.0.4`) or JSON (`?format=json`) Four Golden Signals and watchdog metrics. Protected metrics JSON and `DeepHealthResponse` include `operator` (`OperatorMetrics` in `types.ts`) with local OCR slot usage, reminder queue aggregates and SQLite WAL bytes. Unavailable queue or WAL samples are omitted.
- `POST /api/v1/client-errors`: `ClientErrorRequest` (only `source` and `kind`, max 8 KiB, rate-limited 20/min per IP, origin-checked). Legacy diagnostic fields are ignored. Returns `204`.
- `GET /api/v1/auth/session`: `200` `SessionResponse` (`user: null` if anonymous; authenticated includes `cars`, `access`, `isAdmin`, `botUsername`, optional `aiInsightsAvailable: true` for club users when AI is configured, optional `shopLinks` (`kolesaDaromCpaTemplate`, `partsAppUrl`) when configured by operator env, `user.interfaceTourVersion`, `user.notifications`, `user.carLimit`: -1 unlimited owner / 5 whitelist or subscriber / 1 guest / 0 read-only). `features` contains the instance-wide booleans `bmw`, `club`, and `pilot`. Clients reading older responses use `{ bmw: true, club: true, pilot: false }` when the field is absent. `SessionAccess.chatMember` is true only on confirmed Telegram chat membership.
- `GET /api/v1/access/subscribe` is a public, non-cacheable browser redirect. Returns `302` to the configured Tribute URL while available, otherwise to `/?auth=access_unavailable`. Ignores request parameters. The web UI checks whether the session offers a URL and uses this redirect on click. Mini App and bot only verify existing membership.
- `GET /api/v1/me` returns the authenticated `SessionResponse`. Its `access` includes `role` (owner, whitelist, club_member, invited_guest or read_only), `read_only`, `max_cars`, `invites_left` (null for unlimited values), `subscribe_url` and the previous camelCase fields. Personal limits never hide existing cars. The paths /api/me, /api/access/recheck and /api/invites are aliases of their /api/v1 equivalents.
- `GET /api/v1/auth/telegram/login`: `302` to Telegram OIDC (PKCE `S256`, `state`, `nonce`). Preserves `car`, `tab`, `item`, `expense`, `symptoms`, `action`, `bank`, `month`, a valid `notification` reference, `transfer=1`, or `admin=users|invites|analytics|ops` (`AdminLoginSection`) in server session. `503` if unconfigured.
- `GET /api/v1/auth/telegram/callback`: validates OIDC callback, renews session, `302` to saved path. Failures add `auth=invalid_login|access_required|access_unavailable|closed_beta` (`BrowserLoginResult`).
- `POST /api/v1/auth/telegram/miniapp`: accepts `TelegramMiniAppLoginRequest` (`initData`, optional `transfer`), validates HMAC-SHA256 and `auth_date`, checks channel membership on admission or expired access, returns `200` `SessionResponse`. Errors: `400 invalid_login`, `401 init_data_expired|invalid_init_data`, `403 access_required` (with `error.tributeUrl` and `access.role=no_access`), `503 miniapp_unavailable|access_unavailable`.
- `POST /api/v1/auth/access/refresh` and `POST /api/v1/access/recheck`: force a channel check, returns `200` `SessionResponse` or `503 access_unavailable` if Telegram cannot confirm membership. Rate limit: 1/10s per account (`429 access_refresh_limited`, `Retry-After: 10`).
- `POST /api/v1/auth/local-login`: when `authModes.localKey` is true, accepts JSON `{ key: string }` and sets the session cookie. Returns `200` `SessionResponse`, `401` for an incorrect key or `404` when disabled. No account selector.
- `POST /api/v1/auth/dev-login`: enabled only with `DEV_ALLOW_BYPASS=1` (else `404`). Optional `{ telegramId?, displayName? }`, returns `200` `SessionResponse`.
- `POST /api/v1/auth/logout`: clears session and cookie, returns `204`.
- `POST /api/v1/auth/logout-all`: revokes the account’s sessions on all devices and clears the current cookie, returns `204`.

Session IDs are stored as SHA-256 digests. Migration 70 signs everyone out. Idle and absolute limits are 7 and 30 days for regular users, 30 minutes and 12 hours for the administrator. Logout on all devices advances the account session epoch. After 15 minutes, issuing invitations, dossier, workshop and transfer links, accepting a transfer, creating API tokens, CSV export and admin writes require a new login (`403 reauth_required`). MCP authorization requests a fresh login separately. Revocation of personal links remains available.

Mini App exchanges expire after 5 minutes by default. A signed launch can establish only one session. Reopening the same WebView with its valid cookie and original launch data preserves that session without refreshing the login time. After logout, reopen the Mini App from the bot.

## Check-in Club poll and service directory

All routes require personal `club_member` access (`403 club_required` for non-members; `403 READ_ONLY` on writes).

The club endpoints require `features.club`. BMW Club reports and enrollment also require `features.bmw`. Existing BMW Club consent can be withdrawn while either flag is disabled.

- `GET /api/v1/club/poll`: `200` `ClubPollResponse`.
- `POST /api/v1/club/poll`: `ClubVoteRequest` (one vote per account per round; repeatable/replaceable). Returns `200` `ClubPollResponse`.
- `GET /api/v1/club/services`: `200` `ClubServicesResponse` (operator-approved locations, aggregate counts and caller's `mine` review; empty if unconfigured).
- `PUT /api/v1/club/services/{serviceId}/review`: upserts caller's review (`ServiceReviewInput`: `stars` `1..5`, optional `highlight` `solved|unresolved|on_time|late|as_quoted|over_budget`). Returns `200` `ClubServicesResponse` or `404`.
- `DELETE /api/v1/club/services/{serviceId}/review`: idempotently removes caller's review, returns `200` `ClubServicesResponse`.

## Notification settings

- `PATCH /api/v1/settings/notifications`: partial update of `NotificationSettings` (`dueSoon`, `overdue`, `monthlyReport`, `weeklyDigest`, `missedFuel`, `weatherAlerts`, `aiInsights` are booleans; optional `cityCode` accepts a built-in city code or an empty string to clear the city and turn off weather alerts; non-empty object, no nulls/unknown fields). Returns `200` `NotificationSettings`. Monthly reports send on the 1st from 10:00 MSK; weekly garage pulse digests send on Sundays from 10:00 MSK; missed-fuel prompts run inside `REMINDER_SEND_HOURS` at most once per 72h per account (dismiss pauses 7 days for that car). AI insights default off and apply to monthly and weekly reports for club users when AI is configured, including elevated fuel consumption when detected. Weather alerts are opt-in and require a selected city. The session `User` includes `cityCode` when saved, or `suggestedCityCode` when an unsaved city matches a BMW Club city. An explicitly cleared city stays empty.

## Beta invitations and family access

Invitations expire after 7 days. Expired family invites free a slot. Friend invites count against the lifetime quota. Only issuance and a retry with the original key return the link. Migration 71 retires earlier links and unused invitations while preserving existing memberships and redeemed accounts.

- `GET /api/v1/invites`: `200` `InviteStatus` (`quota`: `null` owner, `2` lifetime for a subscriber, `0` whitelist/guest/read-only) with an `invites` array of the account’s own `FriendInvite` records without codes or recipient data. `503 invites_unavailable` if bot links unavailable.
- `POST /api/v1/invites`: requires `Idempotency-Key`. Returns `201` `IssuedInvite` (same status and link for a replay; `409 invite_revoked|invite_quota`; `503 invites_unavailable`).
- `GET /api/v1/family`: `200` `FamilyAccess` (`limit: 3` distinct active members + pending links across owner's cars).
- `POST /api/v1/cars/{carId}/family/invites`: requires `Idempotency-Key` and active owned car. Returns `201` `IssuedFamilyInvite` (`fam_{code}` link). Errors: `404`, `409 invite_revoked|family_limit`, `503 invites_unavailable`.
- `DELETE /api/v1/family/invites/{id}`: revokes unused invite (`204`; `409 invite_redeemed`).
- `DELETE /api/v1/cars/{carId}/family/members/{userId}`: owner-only, revokes editor grant on that car (`204`). History and `createdBy` remain.
- `POST /api/v1/family/redeem`: accepts `{ code }` (raw, `fam_{code}`, or full `t.me` link; rejects `inv_` with `400 invite_invalid`), returns `204`.

`AuthorizeCar` applies uniformly to REST, bot and MCP: editors can read shared cars and add records, edit/delete only records they authored (`403 forbidden` otherwise, including linked maintenance/issues), and cannot manage cars or family grants. Archiving a car revokes pending family invites.

## Beta administration

Requires `SessionResponse.isAdmin` (`OWNER_TELEGRAM_ID`); returns `401` unauthenticated, `403 admin_required` otherwise. Never opens other users' car routes. Lists paginate by `offset` (default `0`, page size `20`, `hasMore`).

- `GET /api/v1/admin/summary`: `200` `AdminSummary`.
- `GET /api/v1/admin/analytics`: `200` `ProductAnalyticsResponse`. Query: inclusive UTC `from`/`to` (max 90 days, default last 30 days), `source=all|web|miniapp|telegram|mcp|automation|unknown` (`web` browser, `miniapp` signed Mini App, `telegram` bot; observed channels, not attribution), `segment=all|new|returning`. Returns `current`/`previous`, `daily`, `funnel` (registered → useful record → useful records on >=2 UTC days), `onboardingFunnel` (`ProductAnalyticsOnboardingStep`; counts a first useful action at or after reaching the Aha prompt within the selected period), `ahaPaths` (`ProductAnalyticsAhaPath`), `interfaceTour` (`ProductAnalyticsTourStats`), exact-day `retention`/`cohorts` (D1/D7/D30 for accounts registered at/after `coverageStartedAt` with completed target day; rates 0–100 or `null`), `activationWithinFiveMinutes` (account creation starts the clock even for accounts provisioned before first sign-in; eligible registrations in the selected audience and period since coverage began, with five minutes fully observed; counts users with a useful event on the selected channel within five minutes inclusive, even across midnight; rate is a percentage or null for no eligible users), rolling `usefulRetention` (D7/D14/D30/D90: earliest useful action in the period, a later useful action within N days, opens ignored, window only after it ends), `channelActivation` (first observed event; bot and Mini App are Telegram-first; activated means a useful action in the period), and `estimateReviews` (`reviews`, `reviewers`, `repeatReviewers`, `repeatRate`). Rows stored before the Mini App split remain `web`. Optional `aiModels` reports provider attempts for the selected UTC dates across all sources and segments. Each feature/model row includes `calls`, `okCalls`, `errorCalls`, `fallbackCalls`, `avgLatencyMs`, `promptTokens`, `completionTokens`, and `confirmedCount`. Confirmations currently count applied studio covers.
- `GET /api/v1/admin/ops`: `200` `AdminOpsResponse` extends `DeepHealthResponse` (live status, optional `goldenSignals`) with an optional owner-only `host` snapshot. Unix seconds for `checkedAt`, `backupAt` and history `at` inside host. History contains up to 12 samples of rolling 5-minute requests and 5xx counts, not additive buckets. Missing or >15-minute-old host data is unknown. `monitorOK` indicates timer freshness only.
- `GET /api/v1/admin/errors`: `200` `ErrorIssueListResponse` (query `status=all|open|resolved|ignored`, `limit` `1..200`).
- `PATCH /api/v1/admin/errors/{id}`: `UpdateErrorIssueRequest` (`status`: `open|resolved|ignored`). Returns `200` `ErrorIssue` or `404`.
- `GET /api/v1/admin/users`: `200` `AdminUsersResponse` (optional `q` substring on name/Telegram ID, max 100 chars; `accessSource` priority: `owner|whitelist|channel|invite|none`).
- `PUT /api/v1/admin/users/{id}/whitelist`: `SetWhitelistRequest` (`whitelisted`, optional `note` max 200). Returns `204` or `409 whitelist_locked` for env-pinned accounts.
- `GET /api/v1/admin/invites`: `200` `AdminInvitesResponse` (omits codes/links/keys, sets `expired: true` for unused expired invites, and returns creator `telegramId: 0` with a generic name for a deleted creator).
- `DELETE /api/v1/admin/invites/{id}`: idempotently revokes unused invite (`204`; `409 invite_redeemed`), without restoring a lifetime slot.

## MCP endpoints

- `GET /api/v1/settings/mcp-tokens` returns `McpTokenListResponse` with active manual tokens and OAuth connections. No secrets. Optional `oauthClientId` identifies the public OAuth client (absent for manual tokens). Optional `lastUsedAt` records authenticated MCP requests at most once per minute. For OAuth, `expiresAt` is the absolute grant deadline, including for refresh.
- `POST /api/v1/settings/mcp-tokens` accepts `CreateMcpTokenRequest` with a name of 1 to 80 characters and optional scopes, default `["write"]`. Returns `201` and `CreateMcpTokenResponse` with the secret shown once, valid for 90 days.
- `DELETE /api/v1/settings/mcp-tokens/{id}` revokes the owner's token and any linked refresh credential, including in read-only mode. Returns `204` on repeats.
- `POST /api/v1/mcp` uses stateless Streamable HTTP with a Bearer token. Rejects Origin or insecure non-loopback requests with `403`. Read-only accounts retain initialization, discovery and granted read/passport operations. Mutations return `403 READ_ONLY`. Unless required, `carId` defaults to the first active car. Journal mutations require an explicit `carId` and a nonblank `idempotencyKey` up to 128 characters. Import previews create a temporary review without modifying the journal or needing a request key. Dates cannot be in the future except for reminders. Analytics and expense reads return decimal kopeck strings. Import rows and totals use integer kopecks. Paged lists accept `limit` from 1 to 100, default 50, and return `hasMore`.

| Scope | Tools |
|---|---|
| `write` | `list_cars` without owner names, `add_expense`, `add_service_log`, `add_odometer_reading`, `add_open_issue`, `add_tire_changeover` |
| `read` | `list_cars`, `get_car`, `get_summary`, `get_expenses`, `get_maintenance`, `get_service_history`, `get_fuel_stats`, `get_issues`, `get_garage_overview`, `prepare_service_visit`, `get_period_analytics`, `get_symptoms`, `get_service_map`, `get_tires`, `get_warranties`, `get_parts_plan` (owner), `get_inspections`, `get_reminders` (unsent), `get_market_valuation`, `search_bmw` (BMW example configurations by query, up to 20 results) |
| `passport` | `get_car_passport` including VIN and all passport fields |
| `manage` | `create_reminder`, `complete_maintenance`, `postpone_maintenance`, `resolve_issue` |
| `edit_expenses` | `update_expense`, `delete_expense` |
| `edit_car` | `update_car`, `get_car_cover_style`, `prepare_car_cover_upload` |
| `manage_cars` | `list_cars` without owner names, `initialize_garage`, `add_car`, `archive_car`, `restore_car` |
| `read` | `get_odometer_history`, `get_ownership_cost`, `get_cost_per_km`, `get_expense_forecast`, `get_maintenance_forecast`, `get_vehicle_health`, `get_car_timeline`, `get_ownership_report`, `compare_ownership`, `get_depreciation` |
| `import_expenses` | `preview_import_expenses`, `commit_import_expenses`, `get_import_status`, `rollback_import` |
| `edit_records` | `update_service_log`, `delete_service_log`, `update_odometer_reading`, `get_record_history`, `restore_record` |
| `attachments` | `upload_attachment`, `attach_file`, `get_attachments`, `delete_attachment`, `restore_attachment` |
| `passport` and `edit_passport` | `update_car_passport`, `set_ownership_details`, `add_insurance_policy`, `update_insurance_policy` |
| `manage_records` | `update_tire_set`, `add_reminder`, `update_reminder`, `delete_reminder`, `add_maintenance`, `update_maintenance`, `update_issue`, `reopen_issue`, `add_part`, `update_part`, `mark_part_purchased`, `add_warranty`, `update_warranty`, `create_inspection`, `complete_inspection`, `add_symptom`, `update_symptom` |

Car edits require an explicit active `carId` owned by the caller. `update_car` accepts a nonempty patch of `name`, `spec`, `plate`, `vin` and `items` (passport key/value pairs, merged case-insensitively, 12 total). Empty values cannot clear fields. Only a receipt is returned. Reading the passport requires `passport`. OAuth clients also need `passport` to set `plate`, `vin` or passport items, including VIN on setup and creation. Manual tokens retain the original write scopes.

Garage management requires `manage_cars`. `list_cars` marks an owned active car awaiting first setup with `onboardingPending: true`.

- `initialize_garage` requires the pending `carId` and `name`. It also accepts `spec`, `vin`, `odometerKm`, `lastService`, and `calendar` in the onboarding format below. A replay with the same normalized values returns the same `{ id, completed }` receipt. Setup commits the car profile, odometer, and maintenance data in one transaction.
- `add_car` requires `name` and `idempotencyKey` and accepts `spec` and `vin`. It enforces the active car limit and returns `{ id, created }`. Reusing the key with the same normalized values returns the original ID with `created: false`. Reusing the key with different values returns an error.
- `archive_car` and `restore_car` require an explicit positive `carId` owned by the caller. They return `{ id, archived }` on success, including when the car is already in the requested state. Restoring an archived car requires a free active car slot. Permanent deletion requires the app.

`get_car_cover_style` returns the public studio reference URL and editing instructions. The client generates a transparent cutout from user photos and asks for confirmation in chat before replacing the cover. After approval, pass the file's hex `sha256`, `carId` and `idempotencyKey` to `prepare_car_cover_upload`. The result is a URL (`uploadUrl`) and a private five-minute `uploadToken`. A new ticket replaces any outstanding one for that connection and car.

- `POST /api/v1/mcp/cover` accepts raw landscape PNG/WebP with transparency (≤8 MiB, ≤16 MP, width ≤10000), using only the upload ticket as Bearer. No Origin or insecure non-loopback requests. Checks file hash, current connection, active owner and unchanged photo. Success consumes the ticket (`204`), a repeated action key does not reapply the photo. Errors include `400 file_mismatch`, `401` invalid ticket, `403` forbidden, `409` conflicting key, `413` too large and `415` invalid image.

- `POST /api/v1/mcp/attachments` accepts raw JPEG, PNG, WebP or PDF bytes up to 10 MiB. Use the five-minute Bearer ticket from `upload_attachment` with the exact declared length, MIME type and SHA-256. Redirects and browser origins are disallowed. Images are stored at full resolution with metadata removed. WebP becomes JPEG if opaque or PNG if transparent. A successful upload returns 204. Call `attach_file` with the ticket, `targetType` and `targetId` to link it. A work order uses its expense ID, a document uses its service log ID. Supply the same SHA-256 to retry across replacement tickets.
- `GET /api/v1/mcp/attachments/preview/{token}` serves a metadata-free image preview for five minutes while the attachment and connection remain active. Treat this URL as a secret. Direct MCP and the Sites proxy pass previews in tool-result metadata to the widget. Sites accepts the ChatGPT file directly in `attach_file`. Original files remain private. MCP deletion retains the bytes for `restore_attachment`.

### Expense records and imports

`add_expense` accepts positive integer `amountKopecks` or decimal `amountRubles` with at most two fractional digits. REST and MCP share the following journal fields.

- For fuel, `tankStatus` is `full`, `partial` or `unknown`. Older clients can send `isFullTank` (default true). Unknown tank state breaks the consumption interval. A month-only fill has no reliable position within its month. Keep its volume and spend, and omit ambiguous consumption intervals. Keep the payment in cost totals.
- A month-only expense accepts `datePrecision=month` with `date=YYYY-MM`. The journal stores the first of the month and retains precision. `tires` is a category. `subcategory` is optional.
- `lineItems` contains up to 100 positions with `kind`, `name`, `quantity`, optional `unit` and `unitPriceKopecks`, and `amountKopecks`. The expense amount is the payment total. Count it only once.
- A refund is a positive amount with `refundOfExpenseId` and `refundReason`. Reports subtract it. A car, `source` and `externalTransactionId` identify one external payment. Statement imports use the bank code and operation fingerprint. Linking an existing receipt preserves its own source.
- `links` replaces the list of relations. Each has a `type`, `targetType` and numeric `targetId` for expense, service_log, work_order, attachment, document, supply, inspection, symptom, external or line_item (one-based position). A part uses an installed part UUID in `targetKey`, a tire_set uses its season in that field.

`preview_import_expenses` accepts `carId` and 1–500 rows within the 64 KiB request limit. The 30-minute `importId` belongs to the actor and car. Rows are ready, possible (same date and amount), duplicate (same content or external identity) or invalid. Review possible matches before confirmation. `commit_import_expenses` accepts `importId`, a fresh `idempotencyKey` and optional one-based `skipRows`. A selected duplicate can replace an earlier skipped row in the batch. If a matching journal expense has changed or disappeared, request a new preview. The server commits selected rows together and subtracts refunds from totals. Possible matches are included unless skipped. Validation errors are reported per row. Unexpected database failures abort the transaction. `get_import_status` reports created, skipped, duplicate and error counts. `rollback_import` refuses the entire operation if any created row has been edited, removed or linked.

Corrections take an explicit car and record ID. Supply only changed fields. The MCP expense and service log deletion tools archive standalone records and their dependent readings. Attachments, payments and other links block deletion. `restore_record` and `get_record_history` accept one of `expenseId`, `serviceLogId` or `readingId`. The owner can read changes across the car. Editors only see their own records. Generated readings are corrected through the original record. HTTP deletion retains its existing behavior.

A previous `edit_car` grant alone cannot change purchase data or policies. Obtain both `passport` and `edit_passport`. For `update_insurance_policy`, use a positive `premiumKopecks` or `clearPremium=true` to remove the price. Omit both to preserve the price. `update_car_passport` patches the supplied structured fields. `set_ownership_details` replaces all four ownership fields. `add_reminder` uses the same creation rules as `create_reminder`. `add_part` saves a planned part or installs it when a service log is supplied. `mark_part_purchased` removes it from the plan and optionally records its installation. `create_inspection` creates a checklist. `complete_inspection` stores the inspection and creates issues for failed checks. A parts or warranty receipt uses a string ID. Other record receipts use integer IDs. Replaying a key returns the original ID with `created: false`. Reusing it for a different change fails.

### Ownership analytics

All ownership tools use RUB. Amounts in results are decimal strings of kopecks. Use `period=month|year|all` (default all) and a reference month in `YYYY-MM`. The report shows the actual tracking window.

- `get_ownership_cost` separates cash paid from accrued costs. Fuel and washes are recognized on payment. Service and insurance accrue over their coverage or mileage interval, with a 12-month fallback. Linked tires accrue by mileage. Refunds reduce the original cost layer. `get_cost_per_km` divides cost by recorded distance and returns null without a positive distance.
- With `includeDepreciation=true`, add the loss in saved comparable market valuations, prorated by tracked days over the observed interval. A gain reduces cost. `get_depreciation` explains missing or stale estimates and flags projections.
- `get_expense_forecast` uses at least three completed months with recurring spending out of the preceding twelve. Regular cost is their median plus one twelfth of annual bills. The norm adds a monthly maintenance reserve. The monthly breakdown instead adds planned jobs on their due dates. One-off payments and missing estimates are separate. `get_maintenance_forecast` uses the same three-month plan.
- `compare_ownership` checks each car grant (default five, maximum ten). The timeline defaults to the latest recorded year and accepts `year`, `limit` (1–100, default 50) and `offset`. `prepare_sale_report` uses the ownership report and excludes private passport fields.

`add_tire_changeover` requires an explicit active `carId` owned by the caller, the installed `season` (`summer` or `winter`), `date` (`YYYY-MM-DD`), `odometerKm`, and `idempotencyKey`. It uses the HTTP tire history's date and mileage rules. The supplied odometer reading is stored on the changeover, which appears in `get_tires`. Returns `{ id, created }`, with `created: false` for a replay or an identical existing changeover. Reusing a key with changed data is an error.

`get_garage_overview` accepts `offset`. `prepare_service_visit` limits each section separately and includes work in `serviceMap.logs`. `get_period_analytics` accepts `month` or inclusive `from` and `to`, optional `compareFrom` and `compareTo`, and a category for the comparison. Monthly totals span 12 months across all categories.

`read` enables the prompts `prepare_service_visit`, `analyze_year`, `plan_month`, `prepare_sale_report` and JSON resource templates `checkin://cars/{id}/service-book` and `checkin://cars/{id}/summary/{year}`. Only `passport` enables `checkin://cars/{id}/passport`.

### MCP Apps

Clients can render `ui://drivein/garage-v1.html` from `resources/read` for tools with `_meta.ui.resourceUri`. The same template is advertised in `openai/outputTemplate`. Tool calls go through the MCP Apps host or the ChatGPT bridge. The widget can display private image previews from Check-in. Direct network connections are disabled. Imports and edits require an explicit confirmation in the widget. The Sites proxy only accepts this UI resource. The server checks the selected car and permissions on each tool call. Clients without an app host can use the text and structured results.

### MCP OAuth

Requires a canonical HTTPS origin in `APP_PUBLIC_URL`. The MCP challenge points to `/.well-known/oauth-protected-resource/api/v1/mcp`. Also available at `/.well-known/oauth-protected-resource`. Discovery at `/.well-known/oauth-authorization-server` advertises S256 PKCE and public clients. Use the exact MCP URL as `resource`.

- `POST /api/v1/oauth/register` accepts a registered HTTPS callback for ChatGPT, Check-in on OpenAI Sites, Grok or Grok Bot and client authentication method `none`. Returns `201` with a fixed public client ID. Grok Bot can include the desktop loopback URL alongside its cloud callback. Only the HTTPS callback is registered for Grok Bot. Codex may register a single exact `http://127.0.0.1:<port>/callback` (canonical decimal 1–65535). The public client ID binds this port throughout PKCE and refresh. The consent page shows the local address instead of trusting a supplied client name.
- `GET /api/v1/auth/mcp/authorize` starts Telegram login if needed, then presents the requested scopes (default `read`). The `checkin-chatgpt-sites` client accepts `read` alone or `read write edit_car` with optional permissions. Sites requests `manage` and `manage_records` together. Each additional permission needs explicit consent. Sites is enabled when `MCP_SITES_REDIRECT_URL` supplies its exact HTTPS callback. Hosted ChatGPT, Grok and Grok Bot can request only `read` and `write`. Local loopback clients can request all named scopes. Existing grants require fresh consent for broader scopes.
- `POST /api/v1/auth/mcp/authorize` checks the session-bound form nonce, one or more displayed owned cars (`car_<id>=yes`) and separate approval for every scope except read (`allow_<scope>=yes`). Missing consent returns `access_denied`. Redirects to the registered callback with `iss`, original `state` and a two-minute single-use code or an error.
- `POST /api/v1/oauth/token` accepts URL-encoded `authorization_code` with the matching redirect and verifier, or `refresh_token`, bound to client and resource. The grant ends 90 days after exchange. Rotation invalidates the old pair without moving that deadline. Access lasts at most one hour, with `expires_in` clipped to the remaining seconds. Replaying a used refresh or a code with the matching client, redirect, resource and PKCE verifier revokes the connection, including its rotated credentials. After expiry or revocation, refresh returns `400 invalid_grant`, MCP returns `401` and the user must authorize again.
- `POST /api/v1/oauth/revoke` accepts URL-encoded `client_id`, `token` and optional `resource` matching the issuer's MCP URL. A current access token, current refresh or previously rotated refresh revokes the matching client's connection and outstanding cover tickets. Unknown, already revoked or other-client tokens also return `200`. Discovery advertises `revocation_endpoint`.

OAuth limits tools, resources, overview and cover requests to the selected owned cars. The default is the first active selected car. A car created via `add_car` joins only the creating connection. Other new cars and family shares stay hidden. OAuth omits tire storage locations. Migration 74 invalidates old OAuth connections and pending codes on upgrade and downgrade. Manual tokens are unchanged.

## Automation tokens and hooks

- Only the car owner may list, create or revoke automation tokens. Family editors receive `403`.
- `GET /api/v1/cars/{carId}/automation-tokens`: `200` `AutomationTokenListResponse`.
- `POST /api/v1/cars/{carId}/automation-tokens`: `CreateAutomationTokenRequest` (`name` `1..80`, `scope`: `fuel|odometer|watch`). Returns `201` `CreateAutomationTokenResponse` (`cka_` secret once, 90-day TTL; `404` on archived car).
- `DELETE /api/v1/cars/{carId}/automation-tokens/{id}`: idempotent `204`.
- `POST /api/v1/hooks/fuel` and `POST /api/v1/hooks/odometer`: `POST` only (`405`), Bearer token matching scope on active car (`401`/`403`), rejects `Origin` or non-TLS non-loopback (`403`), body max 4 KiB of JSON strings, requires `Idempotency-Key` (`409 idempotency_conflict` on mismatch). Monotonic odometer guard (`1..9999999`, `400` if below current). Returns `201`/`200` `AutomationHookResponse`.
  - `/hooks/fuel`: `AutomationFuelHookRequest` (`amountRub`, `liters`, `odometerKm`, `tank`: `full|partial`, optional non-future `date`).
  - `/hooks/odometer`: `AutomationOdometerHookRequest` (`odometerKm`, optional non-future `date`).

### Inbound email receipts

Enabled only when both `INBOUND_EMAIL_DOMAIN` and `INBOUND_EMAIL_WEBHOOK_SECRET` are set; otherwise `available` is `false` and the webhook returns `503 inbound_email_disabled`. Only the active car owner may read or manage the address. Family editors receive `403`; a read-only owner may still read and revoke the address. `POST` requires fresh Telegram login like automation tokens. Rotating replaces the previous address immediately; archiving the car revokes it.

- `GET /api/v1/cars/{carId}/inbound-email`: `200` `InboundEmailStatusResponse` (`available`, active `address` or empty string, `lastReceivedAt` or null, pending drafts newest first).
- `POST /api/v1/cars/{carId}/inbound-email`: owner-only on an active writable car; creates or rotates `chk-<token>@<domain>`. Returns `201` `InboundEmailAddressResponse` (`address`, `createdAt`).
- `DELETE /api/v1/cars/{carId}/inbound-email`: idempotent `204`; allowed for a read-only owner.
- `POST /api/v1/cars/{carId}/inbound-email/drafts/{id}/confirm`: owner-only writable car; atomically creates an expense from a pending draft and marks it `saved`. Returns `201` `Expense` for a new expense, `200` `Expense` on replay of a saved draft, `404` for foreign/missing drafts, or `409 draft_closed` for a dismissed draft.
- `DELETE /api/v1/cars/{carId}/inbound-email/drafts/{id}`: hides a pending draft (`204` idempotent; saved drafts stay saved).
- `POST /api/v1/hooks/inbound-email`: `POST` only (`405`), Bearer `INBOUND_EMAIL_WEBHOOK_SECRET` compared in constant time (`401`), rejects `Origin` or non-TLS non-loopback (`403`), body max 256 KiB of `InboundEmailWebhookPayload` JSON (`to` is the SMTP envelope recipient from `RCPT TO`, optional `from`, `subject`, `text`, `html`, `messageId`). `to` must be a full address in `INBOUND_EMAIL_DOMAIN` (case-insensitive; a `Name <addr@domain>` form is accepted and reduced to the address); a wrong domain or malformed address is `400 validation_error` on `to`. Resolves the active car by the current alias `local_part`, parses OFD / Яндекс Заправки / auto shop receipts, ignores refunds, foreign currency, Gmail forwarding confirmations (the owner gets the short code in Telegram instead), or emails without an amount (`200` `InboundEmailIngestResponse` with `ignored`), and stores a pending draft idempotently by `(carId, fingerprint)` only if the same alias is still active in the insert transaction (a rotation race returns `404` without updating the new alias). Returns `201` for a new draft (`200` `InboundEmailIngestResponse` with `created: false` for duplicate), or `404` for an unknown/revoked address. When Telegram is configured, the owner gets one short notice with `Сохранить` / `Скрыть` buttons (random callback token `ied_save:<callbackToken>` / `ied_hide:<callbackToken>`); no new bot commands are added.

### Apple Watch entry

Each request requires the `watch` Bearer token. The server resolves the car and author from the token and checks write access. The same origin, TLS, and body size rules apply as for the other hooks. Only the four entry kinds below are available.

- `GET /api/v1/hooks/watch/pending` returns `200` `WatchPendingResponse`. Omitted or null `pending` means the command can start an entry. A pending submission has the key, a summary, and whether the journal write succeeded.
- `POST /api/v1/hooks/watch/parse` accepts `WatchParseRequest` with the Russian transcript (`1..500` characters after trimming). Returns `200` `WatchDraftResponse` with the car name, kind, date, a new idempotency key, and the ordered editable fields. A blank value marks a required field the user must supply. Fields with choices use the returned display strings as values. Parsing creates no journal entry.
- `POST /api/v1/hooks/watch/prepare` accepts `WatchPrepareRequest` with the reviewed fields and the draft's `Idempotency-Key` header. Returns `200` `WatchPendingResponse`. It validates and stages the submission for recovery without writing to the journal. The client calls it after the user selects Save.
- `POST /api/v1/hooks/watch/confirm` uses the same `Idempotency-Key`. The body may be empty or `{}`. It creates the staged record and records the result in one transaction. Returns `201` for a new entry or `200` on replay, both with `AutomationHookResponse` and message `Записано`.
- `POST /api/v1/hooks/watch/close` uses the same `Idempotency-Key`. The body may be empty or `{}`. It cancels an unsaved submission or acknowledges a saved result. Returns `200` with an empty JSON object. Acknowledging a result retains its replay receipt.

| Kind | Fields |
| --- | --- |
| `expense` | `category`, `amountRub` |
| `fuel` | `amountRub`, `liters`, `odometerKm`, `tank` (`Полный бак` or `Частичная заправка`) |
| `odometer` | `odometerKm` |
| `symptom` | `text` |

Only fields for the selected kind may contain values. A token can have one unacknowledged submission. Preparing a different payload with the same key or starting a second pending submission returns `409`. After loss of a response, read pending state and use its key to retry. Repeating the phrase as a new entry produces a different key.

## Garage, cars, covers, passport, market, and history

- `GET /api/v1/garage/overview`: account-scoped read model (`200` `GarageOverviewResponse`). Query: optional `month` (`YYYY-MM`, default current month), `role` (`all|owner|editor`, default `all`), `cohort` (`all|equal_days|equal_km|month`, default `all`). Aggregates active-car monthly portfolio roll-up (cash basis, accrual basis from `OwnershipCost`, 3-month active-only sinking fund, explicit coverage envelope), unified dual-trigger calendar (maintenance `BuildForecast`, seasonal/lifespan `TireSet`, expiring `InsurancePolicy`, plus separated incomplete/stale-odometer items), and active+archived lifecycle TCO benchmarking (fixed/month including `marketCost` depreciation, variable/km, non-additive ratio-of-sums totals, cohort alignment, right-censoring flags, nominal-price year spans, and shared-scale small-multiples sparklines).
- `GET /api/v1/cars`: `200` `CarsResponse` (own active, family active, archived; each by ID).
- `POST /api/v1/cars`: `CreateCarRequest` (`name` `1..80`, optional `vin`, `spec` `0..80`, `plate` max 24, `coverCatalogId`). Returns `201` `CreateCarResponse` (`Location`) or `403 car_limit_reached`.
- `PUT /api/v1/cars/{carId}/onboarding`: `OnboardingRequest` (`{"skip":true}` or `name` + optional `odometerKm`, `vin`, `spec`, `plate` max 24, `lastService`, `calendar`). Returns `204` (idempotent) or `409 onboarding_closed`.
- `POST /api/v1/onboarding/events`: `OnboardingEventRequest` (`step`: `OnboardingStepKey`, `outcome`: `OnboardingEventOutcome`, optional `detail`: `OnboardingEventDetail`; allowed in read-only mode; idempotent per account/step/outcome/detail). Returns `204`.
- `PUT /api/v1/onboarding/tour`: `InterfaceTourRequest` (`version` 1..32 chars `[a-z0-9_-]`; allowed in read-only mode; persists `User.interfaceTourVersion`). Returns `204`.
- `POST /api/v1/cars/{carId}/archive`: frees active slot, revokes pending family/book links (`204`).
- `POST /api/v1/cars/{carId}/unarchive`: `204` or `403 car_limit_reached`.
- `DELETE /api/v1/cars/{carId}`: permanently deletes archived car (`204`, or `409 car_not_archived`).
- `GET /api/v1/cars/{carId}`: `200` `CarResponse`. Optional `studioCover` identifies transparent studio artwork (with optional `studioLights` headlight coordinates in `1220x555` stage space). Its preview preserves the original alpha channel.
- `PATCH /api/v1/cars/{carId}`: `UpdateCarRequest` (`name`, `spec`, `plate` max 24, `photoFocalY` `0..100`, `photoStyle`, `coverCatalogId`, optional `studioLights` headlight glow positions; `[]` clears them, omitted leaves them unchanged). Returns `200` `CarResponse`.
- `POST /api/v1/cars/{carId}/photo`: multipart `file` (JPEG/PNG/WebP, max 8 MB, sniffed bytes). Returns `200` `CarResponse` (`coverSource: "custom"`) after preparing a preview. Returns `422 preview_unavailable` or `503 preview_busy` if the new image cannot be previewed.
- `GET /api/v1/cars/{carId}/photo`: authenticated JPEG or transparent PNG preview (metadata removed, <=1080 px, also served for `?preview=1`). `?download=1` downloads the unchanged original. Uses `ETag` and `Cache-Control: private, no-store`. Missing photo returns `404`. Unavailable preview returns `422 preview_unavailable` or `503 preview_busy`.
- `DELETE /api/v1/cars/{carId}/photo`: idempotently removes custom photo, restoring catalog/default cover (`200` `CarResponse`).
- `GET /api/v1/cars/{carId}/photo/studio/status`: owner-only `200` `StudioCoverStatusResponse` (`available`, optional `provider`, `imageModel`).
- `POST /api/v1/cars/{carId}/photo/studio/preview`: owner-only; accepts optional multipart `file` (or uses the car's existing uploaded photo), generates a `1220x555` transparent studio PNG via OpenAI (`OPENAI_IMAGE_MODEL` and `OPENAI_IMAGE_QUALITY`, quality defaults to `medium`) and detects headlight coordinates via ChatGPT Vision without replacing the current cover. Returns `200` `StudioCoverPreviewResponse` (`previewId`, `previewDataUrl`, `studioLights`), or `503 studio_ai_disabled` / `429 rate_limited` / `502 studio_ai_failed`.
- `POST /api/v1/cars/{carId}/photo/studio/apply`: owner-only; JSON `{ previewId, studioLights? }` applies the previewed studio PNG (`photoStyle: "studio"`, `studioCover: true`, `studioLights`). Optional `studioLights` overrides the detected headlight coordinates (`[]` clears them); omitted uses the preview's detected lights. Returns `200` `CarResponse` (or `404 preview_expired`).
- `GET /api/v1/bmw-covers`: `200` body catalog `{ version, bodies }` (also public at `GET /assets/bmw-covers/v1/manifest.json`; images at `GET /assets/bmw-covers/{version}/{catalogId}/{card|share}.webp`, immutable WebP). Auto-matches BMW body by VIN then name/spec unless `coverCatalogId` pinned or custom photo set. The session BMW flag must be enabled for the authenticated catalog route.
- `PUT /api/v1/cars/{carId}/passport/ownership` replaces `CarOwnershipDetails` (purchase date, cost in kopecks, initial mileage, receipt date) and returns the normalized object.
- `GET /api/v1/cars/{carId}/insurance-policies` returns `InsurancePolicyListResponse` ordered by end date, newest first.
- `POST /api/v1/cars/{carId}/insurance-policies` accepts `InsurancePolicyInput` and returns 201 with `InsurancePolicy`.
- `PUT /api/v1/cars/{carId}/insurance-policies/{id}` replaces a policy with `InsurancePolicyInput` and returns 200 with `InsurancePolicy`.
- `GET /api/v1/cars/{carId}/passport`: `200` `CarPassport` (only route returning VIN).
- `PUT /api/v1/cars/{carId}/passport`: `SaveCarPassportRequest` (replaces VIN and up to 12 unique `key`/`value` rows; optional `profile` updates `name` + `spec` atomically). Optional structured fields include plate, engine, engineNumber, trim, color, productionDate and country. Omitted details are retained. Supplying ownership replaces that object. Returns `200` `CarPassport` including insurance policies.
- `GET /api/v1/cars/{carId}/cheat-sheet`: `200` `CarCheatSheet` (offline car reference: `fluids` including optional `fuelTankLiters`, `wheels`, `wipers`, `battery`, `bulbs`; empty groups when not filled, optional `updatedAt`; readable by owner and family editor).
- `PUT /api/v1/cars/{carId}/cheat-sheet`: owner-only active car; accepts `CarCheatSheet` (each string field is trimmed, rejects control characters, max 120 characters; `battery.type` is `""|"agm"|"efb"|"standard"`). Returns `200` `CarCheatSheet` with `updatedAt`. `CarResponse.fuelStats` derives `tankVolumeLiters`, `baseline90dLitersPer100Km`, `estimatedRangeKm`, and `consumptionAnomalyPercent` (>15% above 90d baseline) from saved cheat sheet and fuel history.
- `GET /api/v1/cars/{carId}/recall-checks`: `200` `RecallCheckListResponse` with the car's campaign statuses. Owner and family editors can read.
- `PUT /api/v1/cars/{carId}/recall-checks/{campaignId}`: accepts `SaveRecallCheckRequest` and returns `200` `CarRecallCheck` with the server-assigned `checkedAt`. Campaign IDs use 1–96 lowercase ASCII letters, digits and hyphens, starting with a letter or digit. One status per campaign per active car. The owner can edit any check. Family editors can create checks and edit their own. Updates preserve the original author.
- `DELETE /api/v1/cars/{carId}/recall-checks/{campaignId}`: clears a status on an active car under the same authorship rules, returning `204` even if the check was already absent.
- `GET /api/v1/cars/{carId}/market/models`: `200` `{ items: MarketModel[] }`.
- `GET /api/v1/cars/{carId}/market`: `200` `MarketResponse` (cached up to 12 completed MSK months from ЦенаМашин.ру; refreshes lazily after 24h; keeps prior data with `stale: true` on error).
- `PUT /api/v1/cars/{carId}/market`: `MarketSelection` (`modelId`, `year` `1900..prevYear`). Returns `200` `MarketResponse`, `422 market_no_data`, or `503 market_unavailable`.
- `DELETE /api/v1/cars/{carId}/market`: idempotent `204`.
- `GET /api/v1/cars/{carId}/history?year=YYYY`: `200` `CarHistoryResponse` (unpaginated year snapshot of expenses, logs, readings, issues, inspections, tire changeovers; `availableYears` desc; default latest year with records).

## Voice dictation

- `GET /api/v1/cars/{carId}/voice/status`: `200` `VoiceStatusResponse` (`audioAvailable`, `aiParserAvailable`, optional `aiProvider` hostname when AI text parsing is configured, optional `externalHost` and `consentKey` when external speech recognition is configured). Read-only access and archived cars receive both flags `false` and no external disclosure fields. Guests can use local transcription when configured.
- `POST /api/v1/cars/{carId}/voice/parse`: requires write access (`403 READ_ONLY` when read-only, `403` for an archived car) and returns unsaved editable drafts without writing to the journal. Accepts either JSON `VoiceParseTextRequest` (`text` 1..1500 characters without NUL bytes, optional `useAi` for explicit user-approved AI parsing of reviewed text) or multipart `audio` (WebM, MP4, M4A, OGG, MP3, WAV, FLAC verified by container magic bytes, max 10 MB; codec parameters are ignored) with optional `consentKey` (audio uploads always use local parsing first so the user reviews the transcript before any AI text call). Audio needs configured transcription (`503 voice_unavailable`); external speech recognition requires the matching `consentKey` from status (`409 voice_consent_required`). With `useAi` on JSON text, the assistant model parses structured JSON when configured and allowed within a bounded timeout, otherwise and on any AI failure it falls back to local parsing, except that quota exhaustion returns `429 ai_quota_exceeded`. AI text parsing and external speech recognition require club access (`403 club_required`). Returns `200` `VoiceParseResponse` (`transcript`, `parser`: `local|ai`, `items` of `VoiceParsedExpenseDraft` with `category`, `amountKopecks`, optional `litersMl`, `odometerKm`, `fullTank`, `date`, `comment`, `warnings`, and top-level `warnings`). Missing amounts get an edit warning, dates default to today and future dates are replaced by today, and an odometer below the car's latest reading gets the warning `Пробег меньше последнего записанного`. Busy or rate-limited recognition returns `429 voice_busy` or `429 voice_limit`.

## Odometer, tires, and travel mode

- `GET /api/v1/cars/{carId}/odometer`: `200` `OdometerListResponse` (`source`: `manual|expense|service`).
- `POST /api/v1/cars/{carId}/odometer`: `CreateOdometerRequest` (`odometerKm` `1..9999999`, `recordedDate` default today). Optional `Idempotency-Key`; identical replay returns `200` with the original reading, mismatched reuse returns `400 validation_error` (`Idempotency-Key`). Returns `201`/`200` `CreateOdometerResponse`.

- `GET /api/v1/cars/{carId}/tires`: `200` `TiresResponse` (`summer`, `winter` sets + `changeovers`).
- `PUT /api/v1/cars/{carId}/tires/sets/{season}`: `TireSetDetails` (`summer|winter`; optional `purchaseExpenseId` + `lifespanKm` pair for TCO wear, owner standalone `service|other|tires` expense on `purchaseDate` only). Returns `204`.
- `POST /api/v1/cars/{carId}/tires/changeovers` and `PUT /api/v1/cars/{carId}/tires/changeovers/{id}`: `TireChangeoverInput` (monotonic across dates, idempotent duplicates, no two seasons on same date+reading; does not update car odometer). Returns `204`.
- `GET /api/v1/cars/{carId}/trips`: `200` `{ items: Trip[] }` (optional `?active=1`).
- `GET /api/v1/cars/{carId}/trips/{id}/expenses`: `200` `ExpenseListResponse` for expenses created during the trip window (covering departure/server date boundaries).
- `POST /api/v1/cars/{carId}/trips`: requires `Idempotency-Key` and `StartTripRequest` (`name` `1..80`, monotonic `odometerKm`, optional `budgetKopecks`, `utcOffsetMinutes` `-720..840`). Returns `201`/`200` `Trip` or `409 trip_conflict` (one active trip per car).
- `POST /api/v1/cars/{carId}/trips/{id}/finish`: `FinishTripRequest` (`odometerKm`, optional `utcOffsetMinutes`; owner or trip author). Returns `200` `Trip` or `409 trip_conflict`.
- `GET /api/v1/cars/{carId}/trips/{id}/split`: `200` `TripSplitReport` (expenses, participants, payments, opaque `revision`).
- `PUT /api/v1/cars/{carId}/trips/{id}/split`: `TripSplitInput` with `revision` (`409 trip_split_conflict` if stale; 2–20 unique names or two empty arrays to clear; 1-based participant indices; owner or trip author). Returns `200` `TripSplitReport`.

## Telemetry

- `POST /api/v1/cars/{carId}/telemetry` and `POST /api/v1/telemetry/ingest` accept a `TelemetryEvent` and a `TelemetryIngestRequest`, respectively. The latter adds `carId` at the top level. Both require an authenticated owner or family editor with record write access to the active car. They return a `StoredTelemetryEvent` with `201` for a new event or `200` with the original event when the same car, source and nonempty `externalId` are replayed. A replay leaves the original event and garage reading intact.
- `GET /api/v1/cars/{carId}/telemetry/latest` requires car read access and returns `200` with the `StoredTelemetryEvent` observed most recently, breaking ties by insertion ID, or JSON `null` if the car has no telemetry.
- `source` is one of `obd2`, `wican`, `starline`, `pandora`, `shortcut` or `manual`. `observedAt` is an RFC 3339 timestamp returned in UTC. Optional measurements are integer `odometerKm` (0–9,999,999), `batteryV` (4–30), `fuelPct` (0–100) and up to 32 `dtcCodes` (normalized to uppercase, e.g. `P0171`, `U0100`). Optional `externalId` is trimmed and limited to 200 characters. Positive odometer observations add a garage reading on the UTC observation date and use the journal's date and mileage ordering. Zero is stored in telemetry only.

## Expenses, supplies, templates, and summary

- `GET /api/v1/cars/{carId}/expenses?month=YYYY-MM`: `200` `ExpenseListResponse` (full month or latest 100, `date DESC, id DESC`).
- `GET /api/v1/cars/{carId}/expenses/{id}`: `200` `Expense` (with `attachmentCount`).
- `POST /api/v1/cars/{carId}/expenses`: `CreateExpenseRequest` (JSON or multipart `payload` + `file` <=10 MiB requiring `Idempotency-Key`). Same key and normalized payload (including file digest) returns `200` with the original `Expense`; mismatched reuse returns `400 validation_error` (`Idempotency-Key`). Optional `expectedServicePayments` checks existing same-date/amount service payments (`409 service_payments_changed`). Optional `templateId` increments usage atomically. Returns `201`/`200` `Expense`.
- `PATCH /api/v1/cars/{carId}/expenses/{id}`: `UpdateExpenseRequest` (`null` clears `liters`/`odometerKm`). Optional `fuelCompletion` guard (`month`, `updatedAt`, `reconciled`) freezes category/date/amount and verifies version/reconciliation (`409 fuel_completion_changed`). Returns `200` `Expense`.
- `DELETE /api/v1/cars/{carId}/expenses/{id}`: deletes expense and reconciles odometer (`204`).
- `GET /api/v1/cars/{carId}/supplies`: `200` `SuppliesResponse` (positive remaining `quantity` lots).
- `POST /api/v1/cars/{carId}/supplies`: requires `Idempotency-Key`, `CreateSupplyRequest` (`name` `1..120`, `location`: `garage|trunk`, `unit`: `pcs|ml`, `quantity` `1..9999999`, optional `amountKopecks` creating one `service` expense). Returns `201`/`200` `Supply`. `CompleteMaintenanceRequest`, `CreateServiceLogRequest` and `ResolveIssueRequest` accept optional `supplies` (`SupplyUse[]`) for non-document work; deleting a log restores stock.
- `GET /api/v1/cars/{carId}/templates`: `200` `ExpenseTemplateListResponse` (`useCount DESC`, `lastUsedAt DESC`).
- `POST /api/v1/cars/{carId}/templates`: `CreateExpenseTemplateRequest`, optional `Idempotency-Key`. Returns `201`/`200` `ExpenseTemplate`.
- `PATCH /api/v1/cars/{carId}/templates/{id}`: `UpdateExpenseTemplateRequest`, returns `200` `ExpenseTemplate`.
- `DELETE /api/v1/cars/{carId}/templates/{id}`: `204` (preserves created expenses).
- `POST /api/v1/cars/{carId}/templates/{id}/confirm`: required `Idempotency-Key` (1–128 characters), optional `RecurringTemplateActionRequest`. Creates an expense dated on the due date, advances one occurrence and sets `lastConfirmedDate` to the confirmation day in the same transaction. Returns `201` `ConfirmRecurringTemplateResponse` (`{ expenseId }`), or `200` with the same expense ID when replayed with the same key on the same template. Use optional `dueDate` (`YYYY-MM-DD`) to guard against stale requests. An unavailable occurrence returns `409 template_occurrence_unavailable`. Reusing the key with a different explicit due date returns `409 idempotency_conflict`.
- `POST /api/v1/cars/{carId}/templates/{id}/skip`: requires `SkipRecurringTemplateRequest` with `dueDate` (`YYYY-MM-DD`). Advances one occurrence without recording an expense and returns `200` `ExpenseTemplate`. If the schedule has already advanced past the requested date, returns the current template without advancing. A missing or invalid date or a request for a future occurrence returns `400 validation_error`.
  - `recurrenceKind` defaults to `""` (manual template). Scheduled values are `monthly`, `quarterly` (January, April, July, October), and `yearly`. All scheduled templates require a positive `amountKopecks` and `recurrenceDay` (1–31). Yearly schedules also require `recurrenceMonth` (1–12). Short months use their last day. Creating or changing the schedule sets the next due date on or after today and strictly after the last confirmed or skipped due date.
  - The response includes nullable `recurrenceDay`, `recurrenceMonth`, `nextDueDate`, `lastConfirmedDate`, `lastRemindedDate`, and boolean `canManage`. Family editors can create and manage their own templates. Owners can manage all templates on their car. Writes to read-only garages return `403 READ_ONLY`.
- `GET /api/v1/cars/{carId}/summary?month=YYYY-MM&period=month|year|all`: `200` `MonthlySummaryResponse`.
  - Monthly includes `reconciledAt` (cleared on any expense/bank mutation in that month), `recentExpenses` (up to 5), live 3-month `forecast` (`ForecastResult`, `monthlyReserveKopecks` rounded up), and current-month `monthlyNorm` (requires >=3 prior completed months with recurring spend): `regularKopecks` is the outlier-filtered median of prior up-to-12-month recurring fuel/wash/parking spend plus 1/12 of unlinked insurance over the trailing 12 calendar months including the current month, `reserveKopecks` mirrors `forecast.monthlyReserveKopecks`, `oneOffKopecks` sums current-month actual non-recurring payments (service, other, insurance and anything linked to maintenance or tire purchases), `totalKopecks` is regular + reserve, and `reason` attributes current-month recurring spend above `totalKopecks` to the largest recurring category increase.
  - Includes `serviceVisitCount` (distinct dates of service/repair logs or unlinked service expenses), `distanceKm`, `costPerKmKopecks`, `costPerDayKopecks`, and `ownershipCost` (`OwnershipCost`: cash for fuel/wash, parking/tolls and one-offs, with `parkingKopecks` separate from `otherKopecks`; accrued over interval/mileage for service/insurance/documents, installed mileage wear for linked tires; market depreciation computed client-side).

## Personal calendar feed

Each account can issue one personal calendar subscription for Apple Calendar and Google Calendar. Writes require write access; revocation remains available when read-only. `POST` requires a fresh login (Telegram or local key). The public subscription URL `/cal/{token}.ics` needs no session and returns `text/calendar; charset=utf-8` with `ETag` / `304`, `Cache-Control: private, no-store`, `Referrer-Policy: no-referrer` and `X-Robots-Tag: noindex, nofollow, noarchive`; requests are rate-limited to 60/min per IP (`429` with `Retry-After: 60`). Events include only dates, titles, car names and generic labels (no VIN, license plates, amounts, policy numbers or notes). Rotating or revoking invalidates the previous URL; archiving the selected car revokes its feed automatically.

The five filters cover maintenance and scheduled reminders (`includeMaintenance`), insurance and documents (`includeInsurance`), warranties (`includeWarranties`), seasonal tire changeovers (`includeTires`), and annual December 1 transport tax deadlines (`includeTax`). Each event carries RFC 5545 `VALARM` reminders for 7 days and 1 day before the event. Maintenance and document events also carry any distinct positive custom lead time.

- `GET /api/v1/calendar/feed`: `200` `CalendarFeedState` (`active`, `carId`, `filters`, `createdAt`, `updatedAt`; an inactive account gets all-true default filters).
- `POST /api/v1/calendar/feed`: `CalendarFeedRequest` (optional `carId` `null` for all active owned cars, optional `filters`) creates or rotates the token and returns `200` `CalendarFeedResponse` with the current state and `path` (`/cal/{token}.ics`).
- `PATCH /api/v1/calendar/feed`: partial `CalendarFeedRequest` updates the active feed in place without changing its token (`carId: null` selects all active owned cars); returns `200` `CalendarFeedState` or `404` when inactive.
- `DELETE /api/v1/calendar/feed`: idempotently revokes the active feed (`204`).

## Parking

Routes use the car prefix. The owner can manage any session. Family editors can read all sessions on the shared car and start a session when there is no active session by another author. Updates, photos, expenses and finishing require ownership of the car or authorship of the session. Read-only access returns `403 READ_ONLY` on writes. Archived cars reject writes.

- `GET /parking` returns `200` with `ParkingStateResponse` (`active` is a `ParkingSession` or null).
- `POST /parking` accepts `StartParkingRequest` as JSON or multipart with a JSON `payload` and optional `file`. Returns `201` with the new `ParkingSession` and ends the previous active session in the same transaction.
- `PATCH /parking/{id}` accepts `UpdateParkingRequest` and returns the active `ParkingSession` (`200`). A duration sets expiry relative to the update time. An extension adds time to the later of the current expiry and update time. Send at most one of `durationMinutes`, `extendMinutes` or `clearTimer: true`. Send both coordinates as null to clear the location or `hourlyRateKopecks: null` to clear the rate.
- `POST /parking/{id}/photo` accepts multipart with one `file` and returns the updated `ParkingSession` (`200`). Both upload routes accept JPEG, PNG and WebP up to 10 MiB and remove metadata before storage.
- `GET /parking/{id}/photo` serves the authenticated preview, or downloads the full-resolution sanitized image with `?download=1`. Both use `ETag` and `Cache-Control: private, no-store`.
- `POST /parking/{id}/expense` accepts `RecordParkingExpenseRequest` and optional `Idempotency-Key`. Creates and links a `parking` expense in one transaction, also ending the session when `finish: true`. Returns `ParkingExpenseResponse` with `201` for a new expense or `200` with the already linked expense. Supply an integer positive `amountKopecks`, optional `date` (`YYYY-MM-DD`, defaults to the current Moscow date), and optional `comment` (up to 500 characters).
- `POST /parking/{id}/finish` ends the session and returns `200` with the resulting `ParkingSession`. Repeating the request preserves the original end time.

Timestamps are UTC RFC3339. The trimmed note and zone are limited to 120 and 32 characters respectively. City codes are empty or `msk`, `spb`, `kzn`. Latitude and longitude must be supplied together and be within ±90° and ±180°. Duration and extension are 5–1440 minutes, warnings are 1–120 minutes before expiry (default 10), and the optional hourly rate is 1–10,000,000 kopecks. The parking deep link is `/?car={carId}&action=parking`.

## Maintenance, inspections, symptoms, issues, and service book

- `GET /api/v1/cars/{carId}/maintenance`: `200` `MaintenanceOverviewResponse` (sorted `overdue`, `due_soon`, `ok`; `estimatedDueDate` uses 90-day odometer rate, informational only; includes compact `subsystems` `VehicleSubsystemSummary` across all 8 `ServiceZone` values with distinct `no_data` vs `ok`/`soon`/`urgent` status and `unassignedCount` for «Без узла»).
- `POST /api/v1/cars/{carId}/maintenance`: `CreateMaintenanceItemRequest` (at least one of `dueDate`, `dueOdometerKm`, `intervalMonths` `1..120`, `intervalKm` `100..500000`; optional `zones` for non-document items). Returns `201` `MaintenanceItem`.
- `PATCH /api/v1/cars/{carId}/maintenance/{id}`: `UpdateMaintenanceItemRequest` (at least one schedule target must remain). Returns `200` `MaintenanceItem`.
- `DELETE /api/v1/cars/{carId}/maintenance/{id}`: `204` (nulls `maintenanceItemId` on logs/issues).
- `POST /api/v1/cars/{carId}/maintenance/{id}/complete`: JSON or multipart `payload` + `file` (<=10 MB), optional `Idempotency-Key`, `CompleteMaintenanceRequest`. Atomically creates log, optional expense (or links `WorkInput.expenseId`), attachment, stock use, odometer reading, and advances next due date/km. Returns `201`/`200` `CompleteMaintenanceResponse`.
- `POST /api/v1/cars/{carId}/maintenance/{id}/postpone`: `PostponeMaintenanceRequest` (absolute or relative `postponeDays`/`postponeKm` from `max(currentDue, today/odometer)`, never both). Returns `200` `MaintenanceItem`.
- `GET /inspection-templates` and `POST /inspection-templates`: list (`{ items: InspectionTemplate[] }`) or create (`InspectionTemplateInput`, `Idempotency-Key`, 1–50 unique items; `201`/`200`).
- `PUT /inspection-templates/{id}` and `DELETE /inspection-templates/{id}`: replace (`200` `InspectionTemplate`) or delete (`204`, keeps past inspections/issues).
- `GET /inspections` and `POST /inspections`: list (`{ items: Inspection[] }`) or submit (`CreateInspectionRequest`, `Idempotency-Key`; `409 inspection_template_changed` on stale template; failed items deduplicate open medium-severity issues atomically).
- `GET /symptoms` and `POST /symptoms`: symptom diary (`?car={carId}&tab=maintenance&symptoms=1`). `POST` requires `Idempotency-Key` + multipart `CreateSymptomRequest` (`note` `1..500`, optional `zone` fields, optional form `date` `YYYY-MM-DD` and `odometerKm` positive integer stored instead of server today/current odometer, optional audio/video OGG/MP3/WAV/M4A/MP4 <=10 MiB). Same key and payload returns `200` with the original entry; changed note/file/date/odometer/zones returns `409 symptom_already_saved`; also `413`, `415`.
- `GET /symptoms/{id}/file` and `DELETE /symptoms/{id}`: private media with byte ranges (`no-store`) or delete entry + recording (`204`).
- `GET /symptom-report`: downloads self-contained offline `checkin-sto.html`.
- `GET /api/v1/cars/{carId}/issues?status=open|resolved|all`: `200` `IssueListResponse`.
- `POST /api/v1/cars/{carId}/issues`: `CreateIssueRequest` (optional `zones`), returns `201` `CarIssue`.
- `PATCH /api/v1/cars/{carId}/issues/{id}` and `DELETE /api/v1/cars/{carId}/issues/{id}`: `UpdateIssueRequest` (`200` `CarIssue`) or delete (`204`, nulls `issueId` on logs).
- `POST /api/v1/cars/{carId}/issues/{id}/resolve`: `ResolveIssueRequest`, optional `Idempotency-Key` (`409 already_resolved`). Atomically creates repair log, optional expense/link/stock, updates/creates maintenance interval and resolves issue. Returns `201`/`200` `ResolveIssueResponse`.
- `GET /api/v1/cars/{carId}/service-logs`: `200` `ServiceLogListResponse` (latest 100).
- `POST /api/v1/cars/{carId}/service-logs`: `CreateServiceLogRequest` (optional `Idempotency-Key`, `zones`, `supplies`, `WorkInput.expenseId`). Returns `201`/`200` `CreateServiceLogResponse`.
- `DELETE /api/v1/cars/{carId}/service-logs/{id}`: deletes log, cascades parts, restores stock, reconciles odometer, keeps linked expenses (`204`).
- `GET /api/v1/cars/{carId}/service-book`: unpaginated `200` `ServiceBookResponse` (private works include `expenseId`, `operation`, `parts`, `evidence`, `archived` if logged >30 days after event date).
- `GET /api/v1/cars/{carId}/service-book/links`: owner-only `200` `ServiceBookLinks` (`shareActive`, `transferActive`; neither token is returned).
- `POST /api/v1/cars/{carId}/service-book/share` and `DELETE /api/v1/cars/{carId}/service-book/share`: issue a new link replacing the previous one (`200` `ServiceBookLink`, `/v/#{shareToken}`) or revoke (`204`) public dossier. Optional JSON `DossierShareRequest` accepts `hideAmounts` (default `true`, including requests without a body). Setting it to `false` publishes recorded amounts for technical work in the new link only. A link expires after 30 days.
- `GET /api/v1/dossier`: HTML/HEAD route using `DossierProxyHeaders` (`X-Dossier-Token: {shareToken}`). The public page `/v/` reads the fragment locally and fetches the dossier without session cookies (`no-store`, `noindex`, `no-referrer`; omits work amounts by default and always hides expense records, comments, files, plate, storage; masks VIN; verified badge needs >=2 timely server dates).
- `GET /api/v1/cars/{carId}/sto-link`: owner-only `200` `StoLinkState` (`active`, `expiresAt`). A separate link for a service shop, not the public dossier.
- `POST /api/v1/cars/{carId}/sto-link` and `DELETE /api/v1/cars/{carId}/sto-link`: owner-only issue or replace (`200` `StoLink`, `/sto/#{shareToken}`, `CreateStoLinkRequest` with explicit `symptomIds`, `repairIds`, `retrofitIds`, `partIds` and `expiresInDays` `1..30`, at least one selected record) or revoke (`204`, still available when read-only). Archived cars revoke the link automatically.
- `GET /api/v1/sto-share`: HTML/HEAD route using `DossierProxyHeaders` with header `X-Sto-Token: {shareToken}`. The public page `/sto/` reads the fragment locally and fetches selected symptoms, modifications, past repairs and purchased parts without an account session (`no-store`, `noindex`, `no-referrer`; hides prices, expenses, comments, files outside selected symptom media, plate and full VIN; masks VIN and redacts plate/VIN/price strings). Media for selected symptoms is served by the HTML response's HttpOnly path-scoped cookie and `GET /api/v1/sto-share/media/{symptomId}`; expired or revoked links return `404` for both HTML and media.
- `POST /api/v1/cars/{carId}/service-book/transfer` and `DELETE /api/v1/cars/{carId}/service-book/transfer`: issue single-use 7-day `/#transfer={token}` (`201` `ServiceBookLink`, SHA-256 stored; `409 history_empty|history_transferred`) or cancel (`204`).
- `POST /api/v1/history-transfers/preview` and `POST /api/v1/history-transfers/accept`: accept `HistoryTransferRequest`. Preview returns `200` `HistoryTransferPreview` publicly. Accept requires Telegram auth (may use 15m `transferPending` session to grant guest access), atomically clones technical history (no prices/files/notes/VIN/plate/warranties) into buyer's garage and archives seller's car (`201` `CreateCarResponse`, `403 own_transfer|car_limit_reached`, `404`).

## Service map, reminders, attachments, receipts, and bank imports

- `GET /service-map`: `200` `ServiceMapResponse` (all service/repair logs + standalone service expenses, zone `assignments`, `unavailablePaymentIds`; zones: `engine|transmission|front|rear|brakes|wheels|body|electrical`). Shared orders expose `receipt` (count total once per `expenseId`) and `sharedAttachmentId`.
- `PUT /service-map/{target}/{id}`: replaces `{ zones }` (`204`; targets: `log|expense|maintenance|issue|symptom`; documents disallowed).
- `GET /api/v1/cars/{carId}/reminders` and `POST /api/v1/cars/{carId}/reminders/check`: `200` `RemindersStatusResponse` (config + latest 30 deliveries) and manual check `200` `ReminderCheckResponse` (bypasses send hours, skips monthly reports/missed-fuel; `503 bot_unavailable`).
- `GET /api/v1/cars/{carId}/attachments` and `POST /api/v1/cars/{carId}/attachments`: query by `expenseId` or `serviceLogId` (`200` `AttachmentListResponse`) or upload (`UploadAttachmentRequest` multipart, JPEG/PNG/WebP/PDF <=10 MB, optional `Idempotency-Key`, `201`/`200` `Attachment`).
- `GET /api/v1/cars/{carId}/attachments/{id}/file`: authenticated JPEG or transparent PNG preview (metadata removed, <=1080 px). PDFs and `?download=1` download the stored file with an extension matching its MIME type. New images are stored at full resolution with metadata removed. Opaque WebP becomes JPEG and transparent WebP becomes PNG. PDFs are stored byte for byte. Uses `ETag` and `Cache-Control: private, no-store`. Unavailable preview returns `422 preview_unavailable` or `503 preview_busy` and the stored file remains downloadable.
- `DELETE /api/v1/cars/{carId}/attachments/{id}`: deletes metadata and file (`204`).
- `POST /api/v1/cars/{carId}/receipts/parse-qr`: `{ text }` → `200` `QRReceiptDraft` or `422 invalid_receipt_qr`.
- `POST /api/v1/cars/{carId}/receipts/recognize`: multipart `file` <=10 MiB (QR priority + local OCR/PDF text; rejects bank statements with `422 bank_statement`). Returns `200` `ReceiptDraft` (never stores file or expenses; `413`, `422`, `503`). With multipart field `includeOcrText=true`, an eligible club actor can receive `ocrText` (up to 6000 characters with recognized identifiers redacted) for a non-QR receipt.
- `POST /api/v1/cars/{carId}/receipts/recognize-ai`: writable club actor, `ReceiptAIRequest` (`consent: true`, reviewed `text` 1..6000). Returns `200` `ReceiptAIResult` with `parser: ai`, `aiMetricId`, category, amount and date (nullable), optional fuel volume, odometer and comment, and warnings. The result is an unsaved draft. Rejects detected personal identifiers (`400`), statements and unsupported receipts (`422`). Shares the AI text quota and rate limit (`429`), with `502 ai_unavailable` for provider failures and `503 ai_disabled` when unconfigured.
- `POST /api/v1/cars/{carId}/receipts/expenses`: requires `Idempotency-Key` + `CreateReceiptExpensesRequest` (1–50 items, atomic). Returns `201`/`200` `ExpenseListResponse`.
- `GET /api/v1/cars/{carId}/bank-imports`: `200` `BankHistory` (`rules`, `last`, plus `entries` and `monthRevisions` when `from` & `to` given, max 2 years / 10,000 rows). An entry may include `receipt: true` for an expense recorded from a receipt or carrying an attachment.
- `POST /api/v1/cars/{carId}/bank-imports`: requires `Idempotency-Key`, JSON <=1 MiB (`413 body_too_large`) with 1–500 `BankItem`s (`sber|tbank|alfa|vtb|ozon|yandex_pay|raiffeisen|notice`, SHA-256 `fingerprint`) and optional `reconciliation` (`BankReconciliation`: `month`, `revision`, or `items: []` with `existingFingerprint` when all matched). Atomic, returns `200` `BankResult`.
- `DELETE /api/v1/cars/{carId}/bank-imports/{id}`: idempotently undoes latest active batch (`204`; `400` if older or modified/linked; `404` unknown).

## Search, analytics, and CSV endpoints

- `POST /analytics/events`: authenticated car telemetry, `RetentionEventRequest` (max 1 KiB, 60/min per account, origin checked). Expense form events and `estimate_reviewed` require a v4 UUID `draftId`, a monthly view requires `month` (`YYYY-MM`), and a notification link requires its opaque `notification` reference. Events attach only to the authenticated actor and an accessible car. The route is read-scoped, so a read-only viewer can record a check without changing the car. Notification references count only for the original recipient and car. Returns `204`; replay of the same review session or draft does not add another observation.

Retention events use UTC and live in the operator's SQLite `retention_events` table. Coverage begins at `product_analytics_meta.retention_started_at`. Product analytics and retention keep a signed Mini App session as `miniapp`, the browser as `web`, the bot as `telegram`, and MCP as `mcp`. Events stored before the Mini App split remain `web`. `estimate_reviewed` is one observation per review session on that car. The server records confirmed saves, maintenance completion and statement reconciliation. Expensing multiple rows in one receipt shares one hashed draft key. Notification acknowledgments and opens share a hashed reference, plus the task ID or report month when available. Use account, car, target and time to examine later actions. A Telegram acknowledgment counts as sending. A verified link open or bot callback counts as opening.

- `GET /api/v1/cars/{carId}/search`: query `q`, `category`, `from`, `to`, `type=all|expenses|service_logs`, `limit` (`1..500`). Returns `200` `SearchResponse`.
- `GET /api/v1/cars/{carId}/analytics/monthly?month=YYYY-MM`: 12 consecutive months (`200` `MonthlyAnalyticsResponse`).
- `GET /api/v1/cars/{carId}/analytics/fuel?month=YYYY-MM`: up to 12 months (`200` `FuelHistoryResponse`: `prices`, full-tank `consumption` with `startDate`, optional editable `FuelCompletion` suggestion + `guidance`).
- `GET /api/v1/cars/{carId}/analytics/compare`: `from`, `to`, optional `compareFrom`, `compareTo`, `category` → `200` `CompareAnalyticsResponse`.
- `GET /api/v1/cars/{carId}/expenses/export/all`: all expenses of the car, newest first (read-only allowed; same rows as an unfiltered CSV export) → `200 ExpenseListResponse` for client-side CSV and Excel export.
- `GET /api/v1/cars/{carId}/expenses/csv/export`: optional `month`, `from`, `to`, `category` → `text/csv; charset=utf-8`. The `checkin_comment_v1` column marks comments escaped for spreadsheet display and lets both import paths restore the original text.
- `POST /api/v1/cars/{carId}/expenses/csv/import`: legacy one-step atomic import (`file` or raw `text/csv`, <=5 MB, optional `skipDuplicates=1`). Returns `200` `CsvImportResponse` or `400 csv_import_error`.

### Reviewed CSV import

Owner-only, active writable car. UTF-8 (optional BOM), `,` or `;`, 1–10,000 rows, <=128 cols, <=5 MiB (`413 csv_too_large`, `400 invalid_csv`). No currency or unit conversion.

- `GET /api/v1/expenses/csv/example`: public `text/csv; charset=utf-8` (with BOM) from [sample](../server/internal/httpapi/checkin-expenses-example.csv).
- `POST /api/v1/cars/{carId}/expenses/csv/preview`: multipart `file` or raw `text/csv` → `200` `CsvPreviewResponse` (`no-store`; read-only, returns `columns`, `headerErrors`, `needsUnits`, `reconciledMonths`, first 8 rows + exceptions with status `ready|invalid|duplicate|possible`, and snapshot `token`).
- `POST /api/v1/cars/{carId}/expenses/csv/confirm`: multipart `file` + JSON `confirmation` (`CsvConfirmation`: `token`, per-line `decisions`, `unitsConfirmed`, `removeReconciliation`). Re-parses and verifies snapshot atomically (`409 csv_changed`). Returns `200` `CsvImportReport` (idempotent replay sets `replayed: true`).

| Column | Accepted headers (case-insensitive) |
|---|---|
| Date (req) | `date`, `entry_date`, `дата` (`YYYY-MM-DD` / `DD.MM.YYYY`) |
| Category (req) | `category`, `категория` (category key or Russian label) |
| Cost (req) | `amount_rub`, `сумма_руб`, `руб`, `amount`, `sum`, `сумма` (RUB, <=2 dec) or `amount_kopecks`, `копейки` (max 100M RUB) |
| Fuel volume | `liters`, `литры`, `л`, `volume` (`0.001..9999.999`, fuel only) |
| Odometer | `odometer_km`, `пробег_км`, `odometer`, `mileage`, `пробег` (`1..9999999`) |
| Comment / source | `comment`, `notes`, `note`, `комментарий`, `заметка` (<=500); `source`, `источник` (`manual|qr|photo|voice`) |
| Fuel flags | `Полный_бак` / `Полный бак` / `is_full_tank` (`да`/`нет`/`true`/`false`, default `true`), `Пропуск_заправки` / `Пропуск заправки` / `missed_previous` (default `false`) |
| Checks (opt) | Car (`car_id`/`vehicle_id`), Currency (`RUB`/`руб`/`₽`), Distance unit (`km`/`км`), Volume unit (`l`/`л`/`liters`) |

## Warranties, retrofits, parts, and purchase plan

- `GET /api/v1/cars/{carId}/workshops`: `200` `WorkshopsResponse` with `WorkshopSummary` items, sorted by visits (descending), total spent (descending), then name. History matches the workshop name case-insensitively against service work titles and comments, linked payment comments, and standalone service expense comments. Work on the same date with a shared payment counts as one visit. The payment is counted once. Average check and last visit date are null before the first visit. Repeat work and issues are counted within 365 days of matched work.
- `POST /api/v1/cars/{carId}/workshops`: `201` `WorkshopSummary`. `WorkshopInput` requires `name` (1–120 characters). Optional fields are `masterName` (≤80), `phone` (≤40), `address` (≤200), `notes` (≤500), and `rating` (integer 1–5 or null).
- `PATCH /api/v1/cars/{carId}/workshops/{id}`: `200` `WorkshopSummary`. Send only fields to change. Set `rating` to null to clear it.
- `DELETE /api/v1/cars/{carId}/workshops/{id}`: idempotent `204`. Family editors can read and create workshops, and update or delete workshops they authored. Writes in read-only mode return `403 READ_ONLY`.
- `GET /api/v1/cars/{carId}/warranties`: `200` `WarrantyListResponse` (server-evaluated status, `estimatedDate`, `dueSoon` <=14 days).
- `PUT /api/v1/cars/{carId}/warranties/{id}`: `WarrantyInput` (lowercase UUID; immutable same-car `expenseId` or `serviceLogId`; `months` `1..120`; optional initial mileage + covered km pair). Returns `204`.
- `DELETE /api/v1/cars/{carId}/warranties/{id}`: idempotent `204` (preserves target/files).
- `GET /api/v1/cars/{carId}/retrofit-projects`: `200` `{ items: RetrofitProject[] }`.
- `POST /api/v1/cars/{carId}/retrofit-projects`: requires `Idempotency-Key` + `RetrofitProjectInput` (`title` `1..120`, `status`: `planned|in_progress|completed`, <=50 `items`, <=100 distinct `expenseIds` each exclusive to one project: `409 retrofit_expense_taken`). Returns `201`/`200` `RetrofitProject`.
- `PUT /api/v1/cars/{carId}/retrofit-projects/{id}`: `RetrofitProjectInput` + `version` (`409 retrofit_conflict` if stale). Returns `200` `RetrofitProject`.
- `DELETE /api/v1/cars/{carId}/retrofit-projects/{id}`: `204` (preserves expenses).
- `GET /api/v1/cars/{carId}/parts`: `200` `{ items: InstalledPart[] }` (editors can read; writes owner-only).
- `PUT /api/v1/cars/{carId}/parts/{id}`: `PartInput` (lowercase UUID, same-car service/repair log, unique position `(zone, normalized name, side?, axle?)`, `sku` `1..80`, optional `manufacturer`, HTTPS `purchaseUrl`, informational price). Returns `204`.
- `DELETE /api/v1/cars/{carId}/parts/{id}`: `204`.
- `GET /api/v1/cars/{carId}/parts-plan`: owner-only private purchase plan (`200` `{ items: PartCandidate[] }`; excluded from transfers/dossiers/expenses).
- `PUT /api/v1/cars/{carId}/parts-plan/{id}` and `DELETE /api/v1/cars/{carId}/parts-plan/{id}`: upsert (`PartCandidateInput`, deduplicated by position+manufacturer+SKU) or delete (`204`). A repeat save keeps the original ID and save date and updates the supplied purchase link, price (`amountKopecks`, positive integer up to 10,000,000,000), or `tier` (`""`, `"oem"`, `"brand"`, `"analog"`). Use null for the price or an empty string for the link or tier to clear the value.

## BMW Assistant, estimates, work orders, and BMW Club

Paid AI routes require club tier (owner, whitelist, or club member). Guests receive `403 club_required` and read-only writes receive `403 READ_ONLY`. Assistant and studio status return `available: false` when unavailable for the actor. Assistant questions, voice expense parsing, estimate parsing, estimate audits, receipt AI parsing, AI journal drafts and bank categorization, and studio headlight detection share a text quota (default 80 calls). Studio image edits have a separate quota (default 3 calls). Quotas apply per actor and car and reset at the start of each Europe/Moscow month. Monthly quota exhaustion returns `429 ai_quota_exceeded` for assistant, voice AI parsing, estimate parsing, estimate audits, receipt AI parsing, AI journal drafts and bank categorization, and studio image edits. Studio previews can still succeed without automatic headlight coordinates when vision is unavailable.


- `GET /api/v1/cars/{carId}/assistant`: `200` `AssistantStatus` (optional `estimateAuditAvailable`, `receiptAIAvailable`, `symptomDraftAvailable`, `ownerDraftsAvailable`, `visionAvailable` and provider host when an AI feature is available for the actor).
- `POST /api/v1/cars/{carId}/symptoms/draft-ai`: `SymptomDraftRequest` (`consent: true`, `text` 1–500 characters). A writable club owner or family editor receives `200` `SymptomDraftResult` with an editable note, suggested service zones and 2–3 clarifying questions.
- `POST /api/v1/cars/{carId}/symptoms/workshop-brief-ai`: owner-only, `Wave2AIConsent` (`consent: true`). Returns `200` `WorkshopBriefResult` using sanitized symptoms, open issues and recent service history in the matching zones.
- `POST /api/v1/cars/{carId}/bank-imports/categorize-ai`: owner-only, `BankCategorizeRequest` (`consent: true`, 1–40 items with distinct nonnegative `index`, merchant name up to 160 characters and positive `amountKopecks`). Returns `200` `BankCategorizeResult` with a category, automotive relevance and confidence per index. Accepts only merchant names and purchase amounts with row indexes.
- `POST /api/v1/cars/{carId}/service-book/sale-listing-ai`: owner-only, `Wave2AIConsent` (`consent: true`). Returns `200` `SaleListingResult` with text drawn from sanitized car details, ownership dates and recorded work with QR or receipt evidence.
- `POST /api/v1/cars/{carId}/analytics/repair-vs-sell-ai`: writable club owner, `RepairVsSellAIRequest` (`consent: true`, positive integer `marketValueKopecks`, nonnegative integer `annualCostKopecks`, `plannedRepairKopecks` and `forecast12mKopecks`, nonnegative `repairRatioPercent`, and deterministic `recommendationHint` of `keep`, `borderline` or `consider_sell`). The client supplies the existing annualized service cost, planned reserve, combined forecast and share of market value. The server adds sanitized car name/spec and odometer. Returns `200` `RepairVsSellResult` with the same verdict, a summary and 1–4 bullets each for repair, sale and caveats.
- `POST /api/v1/cars/{carId}/parts-plan/compare-ai`: writable club owner, `PartsCompareAIRequest` (`consent: true`, `zone`, `name`, optional `side` and `axle` to identify the exact saved position). The server loads 2–8 saved options in the owner's plan for that position and sends sanitized car and part details, categories and saved prices. Returns `200` `PartsCompareResult` with tradeoffs for those options and an OEM cross-reference checklist. `bestValueLabel` identifies a lowest saved price when all prices are present, or is empty if a price is missing. Categories are owner-supplied and compatibility is unverified.
- These six draft and advisory routes share the text quota and return `400 validation_error` for invalid consent or rejected identifiers, `403 club_required` for insufficient club or owner access, `403 READ_ONLY` for read-only access, `429 ai_quota_exceeded` / `429 ai_rate_limit` / `429 ai_busy` for quota, rate limit or busy slots, `502 ai_unavailable` for provider failure and `503 ai_disabled` when unavailable by configuration. They return previews and create no journal records.
- `POST /api/v1/cars/{carId}/assistant`: owner-only, `AssistantRequest` (`consent: true`, `question` `1..1200`, reviewed `facts` `0..3200`, optional `history` of up to four prior question/answer pairs in chronological order, each field `1..1200`; server rejects PII such as VIN/plates/phone/email, including in history). Returns `200` `AssistantResponse` with `answer` and optional `actions` (up to three read-only drafts with `kind` of `reminder`, `symptom`, or `part_plan`, `label`, `title`, and optional `note` and `zone` of type `ServiceZone`) (`429` 6 req/min, `502`, `503`).
- `POST /api/v1/cars/{carId}/estimates/audit`: writable club owner, `EstimateAuditRequest` (`consent: true`, `estimateText` 1..8000). Returns `200` `EstimateAuditResult` (summary, duplicate and warranty flags, price and scope flags, and 3–5 questions for the workshop). The server adds car name/spec and odometer, up to 25 service logs without comments, active warranty facts and available aggregate BMW Club price quartiles. Rejects detected personal identifiers in the quote (`400`). Shares the AI text quota and rate limit (`429`), with `502 ai_unavailable` for provider failures and `503 ai_disabled` when unconfigured.
- `POST /api/v1/cars/{carId}/estimates/recognize`: multipart `file` <=10 MiB (local OCR / PDF text, first 3 scanned pages) or JSON `RecognizeOrderFileRequest` with existing `attachmentId` on `expenseId`. Opt in with multipart `useAi=1` or `useAi=true`, JSON `useAi: true` on a saved-file request, or JSON `{ text, useAi: true }` for reviewed or pasted text. Returns `200` `EstimateDraft` with source `text` (<=20,000 chars; `413`, `422`, `503`).
  - AI parsing requires a writable car owner with club tier (`403 club_required` or `403 READ_ONLY`). The server redacts detected identifiers before calling the provider. Success adds `parser: "ai"`, `aiItems`, and optional `aiDate`, `aiOdometerKm`, `aiTotalKopecks`, `aiWarnings`, and `aiMetricId`. Each item includes work/part kind, name, SKU, integer line total in kopecks, optional quantity, and a catalogue operation code and service zone when known.
  - AI quota exhaustion returns `429 ai_quota_exceeded`. Provider or parsing failure returns the local draft with `parser: "local"` and `aiWarnings`.
- `POST /api/v1/cars/{carId}/estimates/recognize-vision`: writable club owner. Returns `200` `EstimateDraft` with empty `text`, `parser: "ai"`, `aiItems`, and optional `aiDate`, `aiOdometerKm`, `aiTotalKopecks`, `aiWarnings` and `aiMetricId`.
- `POST /api/v1/cars/{carId}/odometer/recognize-vision`: writable club owner or family editor. Returns `200` `OdometerVisionResult` with `odometerKm` (displayed reading, 1–9,999,999), `unit` (`km` or `mi`), `confidence` (`high`, `medium` or `low`) and optional `warning`. Miles get an approximate conversion in the warning. A reading below the latest recorded odometer takes precedence and returns «Пробег меньше последнего записанного».
- Both Vision routes require `OPENAI_STUDIO_VISION_MODEL` and accept multipart `file` (JPEG, PNG or WebP, up to 8 MiB) and `consent=1` or `consent=true`. They send a metadata-free rendering to the provider with storage disabled, share the AI text quota, and create no journal records. Errors include `400 validation_error`, `403 club_required` / `403 READ_ONLY`, `413 photo_too_large`, `415 invalid_photo`, `429 ai_quota_exceeded` / `429 ai_rate_limit` / `429 ai_busy`, `502 ai_unavailable` and `503 ai_disabled`.
- `GET /api/v1/cars/{carId}/estimates` and `POST /api/v1/cars/{carId}/estimates`: list `{ items: AgreedEstimate[] }` or save (`SaveEstimateRequest` <=128 KiB, `Idempotency-Key`, returns `201`/`200` `AgreedEstimate`).
- Both save endpoints accept optional `aiMetricId` from a successful recognition for the same actor and car. A successful save confirms that result for aggregate AI analytics.
- `POST /api/v1/cars/{carId}/work-orders`: `Idempotency-Key` + `CommitWorkOrderRequest` (<=512 KiB; available service `expenseId`, `paidDate`, `paidKopecks`, 1–100 `WorkOrderLine`s, optional `estimateId`, `odometerKm`, shared `warranty`, per-line `priceBreakdown` from [operations.json](../server/internal/domain/operations.json) with optional `share` for enrolled owners). Also supports enriching existing Telegram-intake jobs via `serviceLogId`. Atomic; returns `201`/`200` `WorkOrderResult` or `409 work_order_conflict`.
- `GET /api/v1/cars/{carId}/work-orders/{id}`: lookup confirmed visit by expense ID → `200` `WorkOrderRecord` or `404`.
- `GET /api/v1/cars/{carId}/bmw-club`: owner-only `200` `BmwClubReport`.
- `PUT /api/v1/cars/{carId}/bmw-club` and `DELETE /api/v1/cars/{carId}/bmw-club`: opt in (`BmwClubConsent` with `consent: true`, `variant`, optional `city`; `204`) or withdraw (`204`, allowed when read-only; archiving or changing VIN/name/spec resets consent).
- `PUT /api/v1/cars/{carId}/bmw-club/issue-mileage` and `DELETE /api/v1/cars/{carId}/bmw-club/issue-mileage`: extra opt-in (`BmwClubMileageConsent`, `204`; `404` if not enrolled or variant mismatch; cleared on Club exit/change).
- BMW Club privacy & aggregation: last 12 complete server months; oldest active consented car per owner in a chassis/engine cohort (original modification for unknown engines). All metrics require >=10 distinct owners per published group, including `issueForecast` (10,000 km buckets) and `prices` (split by `operation` + `withMaterials`, P25/P50/P75 rounded to 100 RUB). Owner counts round down to multiples of 10. City and mileage breakdowns are suppressed for residual groups of 1–9 owners.

## Kazan service pilot (disabled by default)

Enabled (`CarResponse.pilotEnabled`) only for owners when `features.pilot` is true and both `PARTNER_BOT_TOKEN` and `PILOT_PARTNERS` are set. Base path: `/api/v1/cars/{carId}/pilot`. Owner-only active car (`403` for family editor, `404` foreign, `409 pilot_conflict` on stale slot/terms/state).

| Method & path | Body | Result |
|---|---|---|
| GET | — | `200` `PilotBoard` (ready partners via `/ready`, requests, optional `washDay`) |
| POST | `PilotDraft` + `Idempotency-Key` | `201`/`200` `PilotRequest` (`open`; validates `expectedVehicle`/`expectedTitle`, <=12 `needs`) |
| POST `/{id}/book` | `PilotOption` from `options` | `200` `booked` (locks unique partner+slot, checks stock/basket/turnkey/pass) |
| POST `/{id}/agree` | `{ revision }` (`PilotRevision`) | `200` `booked` (accepts revised service terms into `agreement`) |
| POST `/{id}/cancel` | `{}` | `200` `cancelled` (from `open` or `booked`; releases slot/pass) |
| POST `/{id}/reject` | `{ report, supplies: [] }` | `200` `booked` (returns work report for correction) |
| POST `/{id}/confirm` | `PilotConfirm` | `200` `confirmed` (atomic log, `PilotPayment[]` <=20 with `expectedMatches` guard `409 service_payments_changed`, stock, maintenance/issue, warranty; requires `acceptChanges: true` if report differs from agreement) |
