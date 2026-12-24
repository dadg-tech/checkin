# Architecture

In the default Compose deployment, one Go process serves the compiled React app and the HTTP API. It also handles the Telegram bot and reminders when configured. The web app, bot and MCP clients share a garage.

```mermaid
flowchart LR
    Web["Browser or Telegram Mini App"] -->|HTTPS| HTTP
    Assistant["MCP client"] -->|Streamable HTTP| HTTP
    Telegram["Telegram Bot API"] <--> Bot
    subgraph Server["Check-in · Go"]
        HTTP["HTTP API"] --> MCP["MCP tools"]
        HTTP --> Store["Store"]
        MCP --> Store
        Bot["Bot"] --> Store
        Store --> Domain["Domain rules"]
        HTTP --> Files["Upload storage"]
    end
    subgraph Data["Persistent storage"]
        Store --> DB[(SQLite default / PostgreSQL 17)]
        Files --> Photos["Attachments (garage volume)"]
    end
```

A local Compose instance listens on HTTP at `127.0.0.1:8080` using embedded SQLite by default. Setting `DATABASE_URL=postgres://...` switches the store and session backend to PostgreSQL 17 while keeping attachments in the `garage` volume. Remote clients use an HTTPS reverse proxy. Back up both the database and the attachment files together (`checkin backup` exports portable encrypted v2 SQLite archives for both SQLite and PostgreSQL).

## Run the background roles separately

The optional [split overlay](../deploy/compose.split.yaml) runs one API, one
Telegram poller and one worker on the same host. All use the same image, database
and garage volume. File locks on that volume enforce one bot and one worker.
Keep the same Compose project name and volume when switching modes.

Configure TELEGRAM_BOT_TOKEN, OWNER_TELEGRAM_ID and a positive
REMINDER_CHECK_INTERVAL in the repository root .env. The overlay enables polling.
Use SQLite or specify the same external PostgreSQL DATABASE_URL in .env for all
roles. The bundled compose.postgres.yaml overlay configures only app and must
not be combined with this overlay.

From the repository root, take a backup, then run:

```sh
split() { docker compose -f deploy/docker-compose.yml -f deploy/compose.split.yaml "$@"; }
split build app
split down
split up -d --no-build
split ps -a
```

Stop all roles before each upgrade. The migrate job requires exclusive access.
If startup reports unapplied account deletions, follow the existing deletion
registry recovery procedure before restarting.

With CHECKIN_SPLIT_HEALTH=1, bot and worker publish every 10 seconds and API
refreshes every 10 seconds. Missing reports and reports older than 40 seconds
degrade /api/v1/health/deep and the watchdog metrics. The public health endpoint
continues to check the API. Tribute requires fresh polling and a successful
channel check. Manual reminder checks remain synchronous in API and share the
database lease and delivery outbox with scheduled checks.

Set `CHECKIN_BUILD_VERSION` to the deployed revision when reusing an image tag.
Compose defaults to the image reference. Direct launches default to `dev`.
Compare `workers[].version` in the protected deep health report across roles.
Each restart generates a new `instanceId`. The ID stays stable across reports.

To roll back the process layout, run `split down` and restart the same image
with the default `serve` command using the original volume:

```sh
docker compose -f deploy/docker-compose.yml up -d --build
```

Use the same source revision for that rebuild. Review uncertain deliveries
before retrying. Never remove the garage volume during a mode change.

## Trace an expense

1. The [web client](../web/src/lib/api.ts) submits an expense through the [HTTP API](../shared/api-contract.md). The [bot](../server/internal/botchat) and [MCP tools](../server/internal/garagemcp) provide other entry points.
2. The server authorizes access to the selected car. The owner and the acting user may differ. A family editor can edit only their own records.
3. [Domain rules](../server/internal/domain) validate expense fields. The [store](../server/internal/store) checks related records and commits the change in SQLite or PostgreSQL 17. Amounts use kopecks and fuel volumes use millilitres.

See the [module map in Russian](modules.md) for package boundaries, or [start contributing](../CONTRIBUTING.md).
