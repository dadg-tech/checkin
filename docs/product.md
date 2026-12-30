# Working with your vehicle history

<!-- impeccable:product-schema 1 -->

## Platform

web

## Users

Primary: car owners and enthusiasts who want a fast "connected car" digital twin and zero-friction smart garage for their own vehicle(s) without OEM app lag or vendor cloud lock-in.

Secondary (progressive disclosure — keep working without cluttering first-run UX): family members sharing vehicles via roles (`owner`, `editor`, `fuel_only`, `viewer`) and multi-currency / total-cost-of-ownership power users. Commercial fleet and local B2B pilots are paused.

## Product Purpose

Check-in is an open-source (AGPLv3) car-first digital twin and smart garage (+ optional Managed Cloud). This repository provides the core Go server (SQLite / PostgreSQL 17), React + Vite PWA, Telegram Mini App/bot, AI assistant, and `/api/v1/mcp` as the single source of truth for vehicle telemetry, DTC history, km and engine-hours maintenance, zero-friction expense capture, honest ownership analytics, and a verified resale passport.

## Positioning

- **Self-hosted and private:** own data in SQLite or PostgreSQL 17 with no OEM app lag or vendor cloud lock-in.
- **Car-first, zero-friction capture:** read-only OBD-II telemetry (via companion iOS/watchOS `OBDCore`: odometer, engine hours, trips, battery, DTCs) combined with RU/EN text input, OFD QR receipt scanning, bank statements, voice, and Telegram bot/Mini App.
- **Honest ownership math and resale proof:** real cost per kilometer only when odometer coverage supports it, repair estimate audits, buyer passport excluding private prices/identifiers, and grown-up gamification (health rings, milestones, monochrome share cards).

## Operating Context

- **Web / PWA & Telegram Mini App (`web/`):** daily garage logging, deep analytics, X-Ray, estimate review, document inbox, and settings across mobile (<768 px) and wide (>=768 px) viewports, plus offline queue.
- **Core server (`server/`):** Go API, Telegram bot, background workers, migrations, and Streamable HTTP MCP (`/api/v1/mcp`).
- **Companion native capture & bridges:** companion iOS/watchOS app for BLE OBD-II read-only capture and widgets; notifications and bridges via Telegram, Web Push, Apple Push, SMTP, iCal, signed webhooks, and Home Assistant.

## Capabilities and Constraints

- **Core focus:** read-only OBD-II telemetry, DTC timeline, engine-hours and km maintenance, fast expense capture and analytics, AI/MCP assistant, grown-up gamification and share cards, simple self-hosting.
- **Secondary (progressive disclosure):** 19 currencies and manual FX rates, keep-or-replace TCO, taxes/fines/KBM, family roles and settlement, tires, warranties, LubeLogger/Fuelio/spreadsheet imports.
- **Paused:** local B2B pilots, commercial fleet, CPA monetization, aggressive paywalls.
- **Hard constraints:** strictly read-only telemetry (zero CAN write/coding/Mode 04; any future remote control only via external bridges like Home Assistant); both SQLite and PostgreSQL 17 schema parity; strict role and car-ownership authorization; strict privacy gate (`scripts/privacy.ts`); plain-language Russian copy (`scripts/plain-language-audit.ts`) with RU/EN i18n parity.

## Brand Commitments

- Name: **Check-in**, open-source AGPLv3.
- Bilingual Russian and English UI with plain, non-jargon Russian copy.
- Original BMW silhouette and checkmark app mark (`/icons/icon-192.png`) preserved in its original colors; shared semantic token system documented in `docs/design-system.md`.

## Evidence on Hand

- Standalone local demo (`deploy/compose.demo.yaml`) seeded with a 12-month fictional BMW 530i dataset (`scripts/demo-seed.sh`).
- Visual regression snapshots (`web/e2e/visual/`), product and design documentation (`docs/PRODUCT.md`, `docs/design-system.md`, `docs/architecture.md`).
- Do not fabricate user counts, testimonials, pricing tiers, or unverified benchmarks.

## Product Principles

1. **Car-first, zero-friction capture:** auto-fill from vehicle telemetry, receipts, and natural text instead of tedious manual forms.
2. **Honest math over guesswork:** disclose missing odometer or fuel readings instead of silently zeroing or inventing cost per kilometer.
3. **Progressive disclosure:** keep Core workflows fast and uncluttered while keeping Secondary power tools accessible.
4. **User-owned and safe by default:** self-hosted storage, strictly read-only OBD-II telemetry, and privacy-clean exports and buyer passports.
5. **Calm, grown-up motivation:** health rings, milestones, verified history, and monochrome share cards without gimmicky paywalls.

## Accessibility & Inclusion

- Full keyboard navigation across both compact (<768 px) and wide (>=768 px) layouts, minimum 44 px touch targets, reduced-motion and reduced-transparency fallbacks, and support for enlarged text and long RU/EN translations.

## Choose a starting goal

In the garage, choose the task you want to do first. You can change goals or return to the picker later. [Activation picker screenshot](activation-picker.png)

## Review a repair or plan a budget

Open `/?action=estimate` in a writable garage to review a quote. Add `&car=42` to target a car you can access. Use the checklist to mark questions as discussed. Copying questions omits private supporting evidence. Saving the estimate alone creates no expense.

Open `/?action=forecast`, select 12 months and expand the budget. Enter a monthly fuel, wash and parking amount or use available history. The range changes that recurring amount by 10% in each direction. Insurance and taxes count only when scheduled. Unknown prices, depreciation and unexpected repairs can leave the forecast below actual spending.

The document inbox groups files by expense or service record. It also lists notes with files, open estimates, device-local drafts and upcoming warranty deadlines. Marking a document reviewed only affects your own queue. A later attachment puts the record back in the queue.

The recurring budget includes a historical comparison where there is enough data. It reconstructs prior predictions from the current journal. Editing old records changes the comparison. The one-year keep-or-replace option can use a complete service schedule instead of historical service and tire costs. Include tire work in that schedule.

Create a buyer link to show its QR code. The code is rendered on the device. Anyone with a copy may open the link until it expires or you revoke it.

## Move expenses between Check-in and a spreadsheet

The Expenses tab produces readable reports for review. For a file you can import, use the transfer format instead. Open **Car details** in garage settings. Choose **Download expense spreadsheet** for CSV or expand the advanced options for Excel and **Upload expense spreadsheet**.

1. Download the sample for your car. Use `date`, `category` and an amount column such as `amount_usd` for a USD car. A row can contain `2026-03-08,fuel,42.50`. The importer checks the currency against the car. Plain `amount` and `amount_kopecks` are legacy RUB fields. The file always uses kilometers and liters. Leave the three exchange columns together when moving purchases between garages.
2. Use one worksheet with headers in the first row. Paste formulas as values and keep identifiers as text. Use the standard 1900 date system or ISO date text. Legacy XLS files are unsupported.
3. Keep imports to 10,000 records and 5 MiB per file, including the CSV generated from a workbook. For larger exports use CSV. Split large imports into files with the same header.
4. Review invalid rows and potential duplicates before confirming. Check-in converts a workbook in your browser and sends the expense table for preview. Only confirmation adds records.

For bank statements, use the separate statement importer. Expense exports omit garage settings, attachments and access permissions. Use the operator backup command to protect an entire instance.

## What the numbers mean

- Choose one ledger currency per car during setup. Older cars keep RUB. A purchase of EUR 25.00 at 1.10 USD per EUR adds USD 27.50 to a USD ledger. Enter the purchase rate manually. Check-in retains the original amount and rate and rounds once to the nearest minor unit. Editing a rate changes the ledger amount. Cars with different currencies have separate totals.
- In Profile, choose a date and number format, miles or kilometers, liters or US or imperial gallons, and L/100 km, km/L or either form of mpg. Preferences apply on this device. Readings are stored in whole kilometers and milliliters. Changing the display units leaves records intact.
- Mark partial tanks and missed fill-ups accurately. Missing readings can leave consumption blank. Bank statements and Russian market valuations require RUB.
- Maintenance estimates use recorded driving pace to project when a mileage threshold will be reached. With too little history the estimated date may be unavailable.

## Offline use and reminders

Open the app online before using it offline. A minimal garage and a queue for supported entries remain available when connectivity drops. Reconnect to sync, inspect failed entries and retry them. Full history, spreadsheet transfers and some attachments require a connection.

Open **Settings → Reminders** to see active channels and [manage delivery on this device](notification-channels.png). You can also enable Web Push when you schedule maintenance, start a parking timer or install the app. If your browser blocks notifications, allow them in site settings, then return to Reminders. Parking warnings use Telegram and Web Push.

A [personal calendar subscription](../shared/api-contract.md#personal-calendar-feed) can deliver alerts through a calendar app. Creating the feed requires a fresh login with Telegram or your personal key. Keep the subscription URL private. Your calendar client controls synchronization and alerts. Check-in includes reminder alarms seven days and one day before the event.

## Monthly reports and recommendations

The monthly report for the previous month is available in **Expenses**. It shows totals by category, changes from the prior month, the largest posted expenses with links to their records, mileage with its odometer coverage, fuel volume and full-tank consumption when the fill-ups allow it, and the next month's tasks and three-month forecast. Cost per kilometre is shown only when odometer readings cover the month's start and end; partial coverage is labelled and never divided into a cost. Missing fuel volumes are disclosed instead of silently counted as zero. Historical reports keep their spending breakdown but do not attach today's plan. Telegram delivery is off by default and requires a manual opt-in; existing default-enabled recipients must opt in again. The Telegram report sends on the first day of the month from 10:00 Moscow time, never includes private expense comments, and is capped to Telegram's message size.

Personal recommendations appear in **Maintenance** and summarize overdue and upcoming work, stale mileage, seasonal tire preparation, warranty expiry and insurance renewal. Each recommendation states its reason and source record. Owners can mark it done, snooze it for seven days or dismiss it for that car; family editors only read recommendations. Telegram recommendation digests are opt-in, send on Sundays from 10:00 Moscow time, include at most three items, and never repeat the same car digest or recommendation more than once per seven calendar days. Changing the underlying record starts a new recommendation cycle.

## Ownership and predictions

- Compare keeping your car with buying another. The [ownership calculator](ownership-comparison.md) breaks costs into depreciation, insurance, running expenses, loan interest and fees.
- Review [service predictions and health scores](vehicle-health.md). Expand a task to inspect its mileage and service history. The forecast leaves the actual schedule unchanged.
- Share an [annual report](annual-report.md) with identifying details omitted and spending hidden by default. Review unusual changes in fuel consumption against earlier full-tank intervals.

## Migration, recovery and resale

- Move supported [LubeLogger and Fuelio records](vehicle-migration.md) through a duplicate review. Transfer a single car’s eligible expenses between Check-in installations with the [owner journal](journal-transfer.md). The journal file is unencrypted.
- Preview and print a [vehicle passport](vehicle-passport.md). The buyer copy excludes identifiers, private notes, costs and attachments.
- Follow the recovery guide in garage settings. Operators can [move an entire instance](health.md#move-a-complete-instance-to-a-new-host) to a new directory using an encrypted v2 backup and current deletion registry. Keep upload keys separately. Earlier backups still support standard recovery.
