---
kind: project
type: project
title: Check-in
status: active
owner: DADG
projects: [checkin]
summary: Self-hosted vehicle garage web/PWA and Telegram app with Go API, React client, SQLite/PostgreSQL, and MCP.
tags: [checkin, garage, self-host, mcp]
---

# Check-in

## Invariants

- `feature/* -> dev -> main`; tag `vX.Y.Z` on `main` only.
- `server/internal/domain` stays pure; no DB, HTTP, or adapter imports.
- Schema changes ship matching SQLite and PostgreSQL 17 migrations.
- `shared/api-contract.md` and `shared/types.ts` change together.
- Authorization checks car ownership and record authorship for every role.
- `scripts/privacy.ts` and `scripts/plain-language-audit.ts` pass.
- `web/scripts/i18n.ts --check` passes; English validation keys stay alphabetical.
- Pinned Caddy digest in `deploy/selfhost/compose.yaml` stays intact.
- `server/internal/garagemcp/garage.html` is generated only by `npm run build:mcp`.

## Code Pointers

- Entrypoints: `server/cmd/server/main.go`, `web/src/main.tsx`, `docs/architecture.md`.
- Contract: `shared/api-contract.md`, `shared/types.ts`, `scripts/api-contract.test.ts`.
- Checks: `scripts/check.sh`, `.github/workflows/ci.yml`, `scripts/privacy.test.ts`, `scripts/installer.test.ts`, `scripts/templates.test.ts`.
- Deploy: `docker-compose.yml`, `deploy/`, `docs/self-host.md`, `docs/auth.md`.
