# Changelog

Release tags use [Semantic Versioning](https://semver.org/) in the form `vMAJOR.MINOR.PATCH`. During the 0.x series, minor releases may introduce breaking changes to the [HTTP and MCP contract](shared/api-contract.md) or self-host configuration. Patch releases are for compatible fixes. From 1.0 onward, breaking changes require a major release. Each release with breaking changes should list migration steps here.

## Unreleased

- Show the most urgent event above pinned garage search, display document coverage with calendar-based rings, and open vehicle references from the car card.
- Keep the add action above the mobile tabs, expand quick expenses on demand, and use consistent expense colors, keyboard navigation and accessible page headings.
- Keep Parts and Settings inside More. Open reminders and integrations directly, group export and import under Data transfer, and hide unavailable connections.
- Preserve fuel-only corrections and trip refueling, keep mileage separate from the first expense, and restore browser Back after switching cars.

- Default Compose to `TZ=Europe/Moscow` and align server calendar calculations with the configured timezone.
- Pass signing and encryption keys and media quotas explicitly to the components that use them.
- Centralize SSRF protection for outbound HTTP requests and encryption of stored secrets in the shared outbound and secretbox packages.
- Use migration 00147 to support two-phase fuel checkout reservations on SQLite and PostgreSQL. Retrying init resumes unfinished orders, and concurrent identical requests replay the finalized order.
- Choose the tank state in quick fuel entries, record mobile parking expenses on the device's date, and queue expense comments with emoji using the online character limit.
- Check the result of an interrupted quick expense with a receipt after reload. If a separate receipt upload failed, select the file again to attach it to the existing expense.
- Use migration 00149 on SQLite and PostgreSQL to keep the requested fuel checkout volume available for retry validation after settlement.

## 0.9.0

### Upgrade notes

- Back up the database and attachments before upgrading. Combined deployments apply migrations 119, 120, 122, and 126–146 automatically at startup for SQLite or PostgreSQL. For split deployments, stop all application roles and run the migration job before restarting.
- Breaking car-photo API change: `?download=1` now returns the stored cover image instead of the original upload. New photo uploads are re-encoded, stripped of metadata, and capped at 2048 px; API clients that need the original bytes must retain them before uploading.
- Migration 120 turns off legacy Telegram monthly reports. To resume delivery, enable monthly reports in Profile. Existing opt-outs remain off.

### Changes

- Add a bilingual README (`README.md` and `README.en.md`) with refreshed `docs/demo.gif`, and standardize the DADG repository harness (`AGENTS.md`, `REVIEW.md`, `CODE_OF_CONDUCT.md`, `mise.toml`, `lefthook.yml`, `scripts/check.sh`, `.kb/card.md`).
- Validate DADG ID settings in `scripts/install.sh`, including requiring `OWNER_TELEGRAM_ID` when DADG ID and Telegram are configured together.
- Enforce the plain-language audit and documentation link checks in CI.
- Let household editors complete maintenance tasks assigned to them. For household editors, editing, postponing and deleting a task stay with its author; car owners can still edit, postpone and delete tasks created by other members. API key expiry warnings now show a placeholder for unnamed keys.
- Add a Russian translation of the local demo walkthrough (`docs/demo.ru.md`) linked both ways with `docs/demo.md` and `README.md`.
- Remove BMW Club and club repair-shop screens from the app; `COMMUNITY_TELEGRAM_URL` now surfaces only as an optional Telegram channel link in sign-in, profile and settings when configured at deployment.
- Fix saved places history truncation past 100 records, exclude records linked to other pins, allow dismissing uncertain matches, allow `fuel_only` members to save private pins, and align account-scoped empty-state copy.
- Add the `viewer` household role, maintenance task assignment with assignee reminders, unified inbound email and bank notice review in Document Inbox (category override, mileage, matching, batch confirm and undo), inline mileage capture in statement review, Home/Expenses parity with mobile action search and record-based assistant starters, and Service Visit symptom/task/brief linking with approved-only invoice diffs.
- Harden the disabled-by-default fuel checkout sandbox (optional empty-body reconcile, existing `ofdFiscalKey` linking, rune-length validation, updated webhook and pilot docs).
- Enter expenses and completed work in Russian or English, then review the amount, date and mileage before saving. Fuel totals can be calculated from liters and unit price.
- Fill the public demo garage with twelve months of fictional history, a complete previous-month report, a service plan with due-soon and overdue work, documents, a warranty, an open issue and a sample quote.
- Transfer car ownership with a single-use buyer link, a redacted preview and optional history. The seller’s car moves to the archive after acceptance. The repeat-fault notice now follows the app language.
- Configure [signed webhooks](docs/webhooks.md) for expenses, completed service and odometer changes in Settings and inspect recent deliveries.
- See catalog prices and trial terms before selecting Pro. Existing installations with an explicit Pay opt-out keep it. New installations can configure Pay directly with its private origin and credentials.
- Try an example before signing in. Review documents, track warranty evidence, compare recurring costs to prior estimates, and share buyer links with locally generated QR codes.
- Link directly to an estimate or forecast, review workshop questions with supporting evidence, and plan a year of expenses. Warranty suggestions require confirmation. Printed passports describe the source of supporting evidence.
- Show verified Pro benefits and measure estimate review sessions in product analytics.
- Add opt-in monthly reports with categories, largest expenses, mileage and fuel coverage, source links and report history. Telegram reports exclude private expense comments, disclose missing fuel volumes and require a fresh manual opt-in for existing accounts. Add personal recommendations for overdue work, stale mileage, seasonal preparation, warranty and insurance with owner-only done, snooze and dismiss actions and frequency-capped opt-in Telegram digests.
- Deduplicate fiscal receipts by OFD QR data, add fines and transport tax, vehicle valuations and financing, and a cached FX rates table.
- Add telemetry and OBD connectors with DTC symptom drafts, trip purpose and EV charging records, and tire mileage with tread tracking.
- Expand multi-brand maintenance templates and parts comparison, workshop handoffs, symptom media, multi-brand benchmarks and incident cases.
- Add family budget and settlement, annual wrapped snapshots, the small fleet tier, token expiry reminders, and upload normalization with media quotas.
- Buttons and icons now shrink together on press. Expandable sections fade in unless you prefer reduced motion. The Expenses heading stays on one line at double text size on narrow phones.
- Show estimate totals and prioritized findings immediately after checking, with the original quote available to edit.
- The mobile garage keeps service map details clear of the tabs. The assistant input and navigation now transition together and respect reduced motion.
- Home shows a single prompt when a car has no service plan. In Expenses, trends come before the monthly report, and a month without expenses takes one line.
- Improved mobile text wrapping, keyboard navigation and touch targets in expense, parking, service and document views.

### Driver workflows

- Choose a goal during setup, import records, or start a service plan with unknown history.
- Repeat an expense and review the new entry before saving. Confirm a dashboard photo reading or enter mileage manually.
- Review maintenance and scheduled payments for the next 90 days on Home. Check which costs lack prices or dates before using the total.
- Compare service estimates, record approved and deferred work, and link the final invoice to the visit.
- Review the buyer preview and offer selected service and mileage records to a specific buyer while keeping the original history.
- Save a forecast budget and compare it with recorded spending after the forecast window closes.
- Save places by vehicle and review past visits and recorded prices.

### Pilots

- The Home Assistant pilot sends mileage and observation time from a compatible odometer sensor. Verify readings against your vehicle. [Home Assistant pilot](docs/mileage-capture-pilot.md)
- The workshop pilot uses fictional data and a local Check-in server to verify invoice import and retry handling. [Workshop import](docs/partner-pilots.md)

## 0.8.0

### Upgrade notes

- Back up the database and attachments before upgrading. Startup applies migrations 114–118 to SQLite or PostgreSQL. For split deployments, stop all roles and run the migration job before restarting.
- Keep using the same Compose project name. The base file stays at the repository root. Optional overlays and self-hosting resources have moved to `deploy/`.
- DADG Pay and split deployment are optional. Existing installations can continue running the combined service.

### Changes

- Keep the base Compose file at the repository root so upgrades reuse existing garage and PostgreSQL volumes.
- Preserve finished-trip totals when undoing expense deletion. Reject conflicting parking payment retries before they can close the session.

- Use the device keyboard for amounts, fuel volume and unit prices. Show a compact vehicle preview alongside mileage. Swipe the card to switch active cars, pull the full photo down to close it and explore monthly expenses by touch, mouse or keyboard. Highlight controls in deep blue and sky blue. Refresh the sign-in card, language switch, icons and navigation animations. Switch themes instantly and align cards, fields and controls across the web garage. Show all four assistant shortcuts together and keep related costs aligned for easier comparison.

- Add opt-in Check-in Plus through DADG Pay, with verified browser checkout, trials and time-bounded account benefits.

- Bring the mobile garage to the browser, desktop, tablets and Telegram Mini App with the same five sections, light and dark themes, and context-aware record button. Hold the pencil for camera, dictation or a file. On a wide screen use Ctrl K or ⌘K to find an action.
- Add vehicle notes and files, read status for events, document expiry dates, and support for service tasks without a schedule. Expenses can be included in or excluded from a trip explicitly.
- Add an optional split deployment for the API, Telegram bot and reminder worker with shared health reporting.
- Show process IDs and build labels in protected split health reports and discard transient role reports when restoring backups.

## 0.7.2

- Add Mini App DADG ID link handoff to external browser and two-way hub link confirmation (`POST /oauth2/link`).
- Unify **Home** and **Car** into a single **Car** (`Авто`) primary tab with a 3-tab equal-height bottom dock (**Car**, **Service**, **Expenses**).
- Remove the Check-in Club (`DriveInClub`) profile screen while keeping BMW Club features (moving the club repair-shop map into the BMW Club section).
- Fix mobile Car hero top alignment so the car name and mileage pills align on the same level.

## 0.7.1

- Add dual-proof DADG ID account linking (`POST /api/v1/auth/dadg/link`) for gated deployments, atomic OIDC transaction intent binding, conflict-safe identity linking, and provider `auth_time` step-up freshness checks.
- Preserve canonical `return_to` paths (and optional `APP_ENTRY_PATH` default) plus garage deep-link parameters across DADG ID and Telegram OIDC callbacks.
- Add DADG ID sign-in button to the web/PWA login screen and account linking status/action to the user profile.

## 0.7.0

- Restructure navigation into four primary sections (**Home**, **Car**, **Service**, **Expenses**) plus the global `+` action. Move interactive Overview/Map/X-Ray, vehicle health index, history, tires, parts and in-stock supplies, retrofits, BMW guide, and unified passport & sale into **Car**.
- De-clutter **Home** with a compact car hero (tap to open **Car**), single-line monthly spend summary, attention-only status strip, active-only parking and trip banners, three recent transactions, and an edit-icon toggle for quick actions.
- Simplify quick expense entry with compact **Fuel** and **Car wash** presets and collapsible extra details, and redesign first-launch onboarding as a single focused next-step card above the fold.
- Rebuild **Service** into **Plan**, **Issues**, and **History** subsections; reposition save notifications so they never overlap the Transactions / Analytics toggle; rename the journal service-work filter to **Work orders**.
- Add dual-DB SQLite and PostgreSQL 17 support (`DATABASE_URL` and `checkin migrate-db`), DADG ID OIDC+PKCE sign-in, and DADG Loose Ink visual identity updates.

## 0.6.0

- Move supported [LubeLogger and Fuelio records](docs/vehicle-migration.md) through a duplicate review. Transfer a single car’s eligible expenses between Check-in installations with the [owner journal](docs/journal-transfer.md). The journal file is unencrypted.
- Preview and print a [vehicle passport](docs/vehicle-passport.md). The buyer copy excludes identifiers, private notes, costs and attachments.
- Follow the recovery guide in garage settings. Operators can [move an entire instance](docs/health.md#move-a-complete-instance-to-a-new-host) to a new directory using an encrypted v2 backup and current deletion registry. Keep upload keys separately. Earlier backups still support standard recovery.

## 0.5.0

- Compare keeping your car with buying another. The [ownership calculator](docs/ownership-comparison.md) breaks costs into depreciation, insurance, running expenses, loan interest and fees.
- Review [service predictions and health scores](docs/vehicle-health.md). Expand a task to inspect its mileage and service history. The forecast leaves the actual schedule unchanged.
- Share an [annual report](docs/annual-report.md) with identifying details omitted and spending hidden by default. Review unusual changes in fuel consumption against earlier full-tank intervals.

## 0.4.0

- Select English and set regional dates, numbers, fuel economy, distances and volumes. [Contribute translations](docs/translations.md).
- Choose a ledger from 19 supported currencies when setting up a car. Foreign purchases retain their amount and conversion rate. Mixed-currency portfolios show costs per car. API clients must handle nullable mixed totals and use the correct ledger for writes. See the [contract](shared/api-contract.md).
- Import and export amounts with explicit currency headers. Old RUB files and existing car ledgers keep their original meaning. Bank imports and some specialized tools still require RUB.
- Install the mobile app from Profile, connect [Home Assistant](integrations/home-assistant/README.md) or use [additional Compose templates](deploy/templates/README.md).

Sync pending entries, make an encrypted backup and keep your existing volume before upgrading. Review the [product checks](docs/product-validation.md).

## 0.3.0

- Start with a car name and a manual expense. Mileage and document scans are optional.
- Protect unsent writes from stale retries and warn before signing out with pending or failed entries.
- Show five-minute activation and 14- and 90-day useful returns in local admin analytics.
- Use English calendar controls, error messages and month labels.
- Validate sign-in configuration before startup. [Check service health and rehearse encrypted recovery](docs/health.md) without replacing live data.

The installer now requires jq. Keep your original Compose project, credentials and volume. Sync pending entries before upgrading. [Audit findings and verification](docs/audit-0.3.md).

## 0.2.0

- [Install with a wizard](docs/self-host.md) and optionally use a single-user access key without Telegram. Existing Telegram installations keep their login settings. A key creates a separate garage.
- Select English (beta) at sign-in or in Profile. Some secondary screens and server errors remain in Russian.
- [Import and export Excel expenses](docs/product.md) and convert foreign purchases at a manually supplied rate. Garage balances remain in rubles.
- Explore the [sample garage](https://drivein.dadg.ru/demo) without an account.
- Verify upgrades and encrypted restore from 0.1.0 in CI. Check mobile accessibility and script size. Publish image SBOMs and signed build provenance, then scan both architectures on release and weekly.

Back up the garage before upgrading. Keep the existing Compose project name, volume and login configuration. No manual schema migration is required.

## 0.1.0

First open-source beta.

- Track fuel, expenses, mileage and maintenance from the web app, Telegram Mini App or bot.
- Share cars with family and give a buyer or mechanic a service history link.
- Connect MCP clients with scoped access. Look up BMW variants in a limited reference catalog.
- [Try a local demo](docs/demo.md) without Telegram, or run a self-hosted garage with Docker Compose on Linux AMD64 or ARM64.
