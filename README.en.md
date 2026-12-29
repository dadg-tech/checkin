<p align="center">
  <img src="web/public/icons/icon-192.png" width="88" height="88" alt="Check-in" />
</p>

<h1 align="center">Check-in</h1>

<p align="center">
  <a href="README.md">Русский</a> · <strong>English</strong>
</p>

<p align="center">
  A personal garage in the browser, Telegram Mini App, and bot: expenses, maintenance, and vehicle history. Self-hosted with Docker, SQLite or PostgreSQL 17.
</p>

<p align="center">
  <a href="https://github.com/dadg-tech/checkin/releases/latest"><img src="https://img.shields.io/github/v/release/dadg-tech/checkin?include_prereleases&style=for-the-badge" alt="Release" /></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-AGPLv3-blue?style=for-the-badge" alt="AGPLv3" /></a>
  <a href="https://github.com/dadg-tech/checkin/actions/workflows/ci.yml"><img src="https://img.shields.io/github/actions/workflow/status/dadg-tech/checkin/ci.yml?branch=main&style=for-the-badge" alt="CI" /></a>
  <a href="https://github.com/dadg-tech/checkin/discussions"><img src="https://img.shields.io/github/discussions/dadg-tech/checkin?style=for-the-badge" alt="Discussions" /></a>
</p>

[Website](https://drivein.dadg.ru/) · [Live demo](https://drivein.dadg.ru/demo) · [Discussions](https://github.com/dadg-tech/checkin/discussions)

<p align="center">
  <img src="docs/demo.gif" alt="Garage, expense entry, and analytics with sample data" width="860" />
</p>

[Garage](web/e2e/visual/interface.spec.ts/1280-dark-garage.png) · [Expenses](web/e2e/visual/interface.spec.ts/430-dark-expenses.png) · [Maintenance](web/e2e/visual/interface.spec.ts/430-light-maintenance.png)

---

| ⛽ Fast capture | 📊 Analytics & ownership | 🔧 Service & resale | 🔒 Self-host & integrations |
| --- | --- | --- | --- |
| Expenses from Russian or English text | Cost per kilometer and fuel economy | Multi-brand support and BMW catalog | SQLite or PostgreSQL 17 |
| Receipt and OFD QR scanning, bank statements | 19 currencies and exchange rates | Service plan, visits, and estimate audit | Personal key, Telegram, or DADG ID |
| Telegram bot and voice, iOS and Apple Watch, shortcuts | Monthly reports and annual wrapped | Warranties, documents, and symptoms | Family roles `owner` / `editor` / `fuel_only` / `viewer` and small fleet |
| Document inbox | 90-day reserve and forecasts, keep-or-replace, fines, tax, and valuations | Price-free buyer passport and single-use ownership transfer | `/api/v1/mcp` Streamable HTTP, signed webhooks, Home Assistant |

```mermaid
flowchart LR
  In["📥 Text · Receipts & OFD QR · Statements · Telegram · iOS & Watch"] --> App["🚗 Check-in (Go + React)"]
  App --> DB[(SQLite / PostgreSQL 17)]
  App --> Out["📄 Passport & PDF · Webhooks · Calendar · MCP"]
```

## Installation

Run `./scripts/install.sh` from the release directory. The [installer guide](docs/self-host.md) prompts for a [personal key](docs/auth.md) for one owner or Telegram for multiple users. Configure DADG ID in `.env` (`DADG_ID_ISSUER`, `DADG_ID_CLIENT_ID`, `DADG_ID_REDIRECT_URL`), then run `./scripts/install.sh --check` or `./scripts/install.sh`. Raspberry Pi requires a 64-bit OS. [Garage features](docs/product.md) include Excel import and export, currency conversion, offline use, and calendar reminders. Switch to English on the sign-in screen or in Profile.

Installation requires Docker Engine 28+, Compose 2.24+, Bash, jq, and OpenSSL. After setup, run `./scripts/install.sh --check` to validate the configuration and `./scripts/health.sh` for [service and backup checks](docs/health.md).

## Demo without Telegram

The demo needs Docker Engine 28+ and Compose 2.24+. From the repository root, run `docker compose -f deploy/compose.demo.yaml up --build --wait`. In a private window, open the [demo garage](http://127.0.0.1:18080) and click **Локальный вход (dev)**. Use fictional data only. The command `docker compose -f deploy/compose.demo.yaml down` removes the temporary garage. Walkthrough: [Demo in English](docs/demo.md) · [демо на русском](docs/demo.ru.md).

## Self-host vs Managed Cloud

| Option | Who maintains it |
| --- | --- |
| Self-host | You manage the server, updates, and backups. Community questions are welcome in GitHub Issues. |
| Managed Cloud | The service team manages hosting, updates, and backups. Support is part of the paid service. |

## Prebuilt image

The [Check-in image](https://github.com/dadg-tech/checkin/pkgs/container/checkin) supports Linux on AMD64 and ARM64. In [docker-compose.yml](docker-compose.yml), replace the whole `build` block under `services.app` with `image: ghcr.io/dadg-tech/checkin:0.9.0`. Run `docker compose -f docker-compose.yml up --wait` and configure key or Telegram sign-in. Ports and the data volume stay the same as with a source build.

## Run from source

Docker Compose v2.24 or newer is required. Run these commands from the repository root. An existing `.env` file is preserved.

```sh
test -f .env || cp server/.env.example .env
docker compose -f docker-compose.yml up --build --wait
docker compose -f docker-compose.yml ps
```

The interface opens at [http://127.0.0.1:8080](http://127.0.0.1:8080). SQLite is built in by default: the database and attachments live in the `garage` volume. For production, connect PostgreSQL 17 with `DATABASE_URL=postgres://...` (local example: `docker compose -f docker-compose.yml -f deploy/compose.postgres.yaml up -d`; migrate data from SQLite with `checkin migrate-db --from <sqlite> --to "$DATABASE_URL"`). The first start downloads dependencies and builds the app. After updating the source, rerun `docker compose -f docker-compose.yml up --build --wait`. The command `docker compose -f docker-compose.yml down` stops the app and keeps the volume.

## Sign-in

- **Personal key** — one owner without Telegram: set `LOCAL_LOGIN_KEY` (64 hex characters). See [docs/auth.md](docs/auth.md).
- **Telegram** — OIDC web sign-in plus a bot for the Mini App, commands, and reminders. Set the owner and register the callback in BotFather.
- **DADG ID** — optional third OIDC sign-in mode: `DADG_ID_ISSUER`, `DADG_ID_CLIENT_ID`, and `DADG_ID_REDIRECT_URL` (plus a signing key for links and confirmation). Set `APP_ENTRY_PATH` (default `/`) when mounting under a subpath.

For Telegram or DADG ID sign-in, publish the app over HTTPS through a reverse proxy. The redirect URL must match the one registered with the provider. After changes, apply them with `docker compose -f docker-compose.yml up --wait`.

| Variable | Purpose |
| --- | --- |
| `LOCAL_LOGIN_KEY` | Single-owner sign-in key. |
| `APP_PUBLIC_URL`, `APP_ENTRY_PATH` | Public HTTPS garage URL and default entry path. |
| `OWNER_TELEGRAM_ID` | Numeric Telegram ID of the owner and administrator. |
| `TELEGRAM_BOT_TOKEN` | Bot token for the Mini App, commands, and reminders. |
| `TELEGRAM_OIDC_CLIENT_ID`, `TELEGRAM_OIDC_CLIENT_SECRET` | Telegram web sign-in credentials from BotFather. |
| `TELEGRAM_OIDC_REDIRECT_URL` | Public URL ending in `/api/v1/auth/telegram/callback`. |
| `WHITELIST_TELEGRAM_IDS` | Comma-separated Telegram IDs of additional users. |
| `DADG_ID_ISSUER`, `DADG_ID_CLIENT_ID`, `DADG_ID_REDIRECT_URL` | Optional DADG ID sign-in. |
| `DATABASE_URL` | PostgreSQL 17 instead of SQLite. |
| `TZ`, `REMINDER_SEND_HOURS` | Time zone and reminder delivery window. |

The full list is in [server/.env.example](server/.env.example).

## MCP

Open **Profile → Chat assistants** to connect a client and choose scopes. The `/api/v1/mcp` endpoint uses Streamable HTTP. Both OAuth and manual Bearer tokens are supported. Remote access requires HTTPS, and when TLS terminates at a proxy the app must receive the request over loopback in its own network namespace. Publishing the Docker port directly does not provide this. For that setup, see the [Caddy example with a shared network](deploy/selfhost/compose.yaml) and the [MCP contract](shared/api-contract.md#mcp-endpoints). A standalone read-only MCP server for stdio: [dadg-tech/checkin-mcp](https://github.com/dadg-tech/checkin-mcp).

## Ecosystem

| Project | Purpose |
| --- | --- |
| [dadg-tech/checkin](https://github.com/dadg-tech/checkin) | Web/PWA, Telegram Mini App and bot, API, and MCP. |
| [dadg-tech/checkin-apple](https://github.com/dadg-tech/checkin-apple) | Native app for macOS, iOS, and watchOS. |
| [dadg-tech/checkin-site](https://github.com/dadg-tech/checkin-site) | Public website and documentation. |
| [dadg-tech/checkin-mcp](https://github.com/dadg-tech/checkin-mcp) | Read-only MCP server for stdio. |

---

Code is licensed under [AGPLv3](LICENSE). See [contributing](CONTRIBUTING.md), [security reports](SECURITY.md), [code of conduct](CODE_OF_CONDUCT.md), and [third-party notices](THIRD_PARTY_NOTICES.md).
