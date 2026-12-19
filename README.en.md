# Check-in

[Русский](README.md) · **English**

Check-in is a self-hosted vehicle logbook for the web and Telegram. Track what each car costs, when service is due and which repairs have already been done. The interface is in Russian.

![A sample garage, expense entry and spending breakdown](docs/demo.gif)

[Desktop garage](web/e2e/visual/interface.spec.ts/1280-dark-garage.png) · [Expenses](web/e2e/visual/interface.spec.ts/430-dark-expenses.png) · [Maintenance](web/e2e/visual/interface.spec.ts/430-light-maintenance.png)

## What you can do

- Log fuel, receipts, mileage and repairs. Review running costs over time.
- Plan maintenance and get reminders through the Telegram bot.
- Share individual cars with family or send a service history link to a mechanic or buyer.
- Look up BMW variants and parts. This edition omits the BimmerArchive dataset, so VIN suggestions and trim coverage are limited.

## Run from source

Install Docker with Compose v2.24 or later. From the repository root, run the following commands. They preserve an existing `.env` file.

```sh
test -f .env || cp server/.env.example .env
docker compose up --build --wait
docker compose ps
```

Open [the local app](http://127.0.0.1:8080). The first build downloads dependencies. Check [the health endpoint](http://127.0.0.1:8080/api/v1/health) to verify startup. Signing in requires Telegram setup.

SQLite and attachments live in the `garage` volume. Run `docker compose down` to stop the app and retain the volume. Back up the volume before upgrading, then run `docker compose up --build --wait` with the new source.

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

Open **Профиль → Помощники в чате** to choose permissions. The Streamable HTTP endpoint at `/api/v1/mcp` supports OAuth and manual bearer tokens. Remote access requires HTTPS. When a proxy terminates TLS, the application must receive the request over loopback in its own network namespace. See the [shared-network Caddy example](ops/selfhost/compose.yaml) and [MCP contract](shared/api-contract.md#mcp-endpoints).

## Support and licensing

Self-hosted installations receive community support through GitHub Issues. Managed Cloud includes paid support. Report vulnerabilities privately using the [security policy](SECURITY.md).

Check-in is licensed under [AGPLv3](LICENSE). See [third-party notices](THIRD_PARTY_NOTICES.md) and [contributing guidelines](CONTRIBUTING.md).
