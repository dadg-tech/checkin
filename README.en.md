# Check-in

[![CI](https://github.com/dadg-tech/checkin/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/dadg-tech/checkin/actions/workflows/ci.yml)
[![AGPLv3](https://img.shields.io/badge/license-AGPLv3-blue)](LICENSE)
[![Release](https://img.shields.io/github/v/release/dadg-tech/checkin?include_prereleases)](https://github.com/dadg-tech/checkin/releases)

[Русский](README.md) · **English**

Check-in is a self-hosted vehicle logbook for the web and Telegram. Track what each car costs, when service is due and which repairs have already been done. Russian is the default. Select **English (beta)** on the sign-in screen or in Profile. Set regional units in Profile. Imported content, reference material and some server diagnostics can still appear in their original language.

[Try the local demo without Telegram](docs/demo.md) · [Architecture](docs/architecture.md) · [Contribute](CONTRIBUTING.md) · [Changelog](CHANGELOG.md)

![A sample garage, expense entry and spending breakdown](docs/demo.gif)

[Desktop garage](web/e2e/visual/interface.spec.ts/1280-dark-garage.png) · [Expenses](web/e2e/visual/interface.spec.ts/430-dark-expenses.png) · [Maintenance](web/e2e/visual/interface.spec.ts/430-light-maintenance.png)

[Website](https://drivein.dadg.ru/) · [Live demo](https://drivein.dadg.ru/demo) · [API guide](docs/api.md) · [Translate](docs/translations.md) · [Discussions](https://github.com/dadg-tech/checkin/discussions)

## Install Check-in

From a release checkout, run `./scripts/install.sh`. The [setup wizard](docs/self-host.md) offers a [personal key](docs/auth.md) for a single user or Telegram for multiple users. For Raspberry Pi, use a 64-bit OS. See the [product guide](docs/product.md) for spreadsheets, exchange rates, offline entries and calendar alerts.

Install Docker Engine 28+, Compose 2.24+, Bash, jq and OpenSSL. Once configured, run `./scripts/install.sh --check` before upgrading. Use `./scripts/health.sh` to [check the running garage and verify a backup](docs/health.md).

## What you can do

- Log fuel, receipts, mileage and repairs. Review running costs over time.
- Plan maintenance and get reminders through the Telegram bot.
- Share individual cars with family or send a service history link to a mechanic or buyer.
- Look up BMW variants and parts. This edition omits the BimmerArchive dataset, so VIN suggestions and trim coverage are limited.

## Try it without Telegram

Use Docker Engine 28+ and Compose 2.24+. From the repository root run `docker compose -f deploy/compose.demo.yaml up --build --wait`. In a private browser window, open [the demo garage](http://127.0.0.1:18080) and select **Локальный вход (dev)**. Use fictional data only. Run `docker compose -f deploy/compose.demo.yaml down` to discard the temporary garage.

## Prebuilt image

The [container package](https://github.com/dadg-tech/checkin/pkgs/container/checkin) supports Linux on AMD64 and ARM64. To use the 0.7.2 image with the same ports, storage and login settings as the source build, replace the entire `build` block under `services.app` in [deploy/docker-compose.yml](deploy/docker-compose.yml) with `image: ghcr.io/dadg-tech/checkin:0.7.2`. Run `docker compose up --wait` and configure a personal key or Telegram.

## Run from source

Install Docker with Compose v2.24 or later. From the repository root, run the following commands. They preserve an existing `.env` file.

```sh
test -f .env || cp server/.env.example .env
docker compose up --build --wait
docker compose ps
```

Open [the local app](http://127.0.0.1:8080). The first build downloads dependencies. Check [the health endpoint](http://127.0.0.1:8080/api/v1/health) to verify startup. Configure a personal key or Telegram before signing in.

By default, SQLite and attachments live in the `garage` volume (zero external DB setup). For production deployments, set `DATABASE_URL=postgres://...` to use PostgreSQL 17 (see `deploy/compose.postgres.yaml` for a local overlay and `checkin migrate-db --from <sqlite> --to "$DATABASE_URL"` to migrate existing data). Run `docker compose down` to stop the app and retain the volume. Back up the volume before upgrading, then run `docker compose up --build --wait` with the new source.

## Configure Telegram sign-in

Create a bot and configure web login in BotFather. Serve the app over HTTPS through a reverse proxy. Register the exact callback URL used below. Set these values in your local `.env` and run `docker compose up --wait`.

| Variable | Purpose |
| --- | --- |
| `APP_PUBLIC_URL` | Public HTTPS address of the garage |
| `OWNER_TELEGRAM_ID` | Numeric Telegram ID of the owner and administrator |
| `TELEGRAM_BOT_TOKEN` | Bot token for the Mini App, commands and reminders |
| `TELEGRAM_OIDC_CLIENT_ID`, `TELEGRAM_OIDC_CLIENT_SECRET` | Web login credentials from BotFather |
| `TELEGRAM_OIDC_REDIRECT_URL` | Public URL ending in `/api/v1/auth/telegram/callback` |
| `WHITELIST_TELEGRAM_IDS` | Comma-separated IDs of additional users |
| `TZ`, `REMINDER_SEND_HOURS` | Time zone and reminder window |

Keep credentials out of Git, logs and issue reports.

## Connect an MCP client

Open **Профиль → Помощники в чате** to choose permissions. The Streamable HTTP endpoint at `/api/v1/mcp` supports OAuth and manual bearer tokens. Remote access requires HTTPS. When a proxy terminates TLS, the application must receive the request over loopback in its own network namespace. See the [shared-network Caddy example](deploy/selfhost/compose.yaml) and [MCP contract](shared/api-contract.md#mcp-endpoints).

## Support and licensing

Self-hosted installations receive community support through GitHub Issues. Managed Cloud includes paid support. Report vulnerabilities privately using the [security policy](SECURITY.md).

Check-in is licensed under [AGPLv3](LICENSE). See [third-party notices](THIRD_PARTY_NOTICES.md) and [contributing guidelines](CONTRIBUTING.md).
