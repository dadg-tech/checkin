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

## Trace an expense

1. The [web client](../web/src/lib/api.ts) submits an expense through the [HTTP API](../shared/api-contract.md). The [bot](../server/internal/botchat) and [MCP tools](../server/internal/garagemcp) provide other entry points.
2. The server authorizes access to the selected car. The owner and the acting user may differ. A family editor can edit only their own records.
3. [Domain rules](../server/internal/domain) validate expense fields. The [store](../server/internal/store) checks related records and commits the change in SQLite or PostgreSQL 17. Amounts use kopecks and fuel volumes use millilitres.

See the [module map in Russian](modules.md) for package boundaries, or [start contributing](../CONTRIBUTING.md).
