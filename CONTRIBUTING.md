# Contributing

Open an issue before starting a large feature. For a bug, include the version, expected behavior and reproduction steps. Report vulnerabilities through the [private security channel](SECURITY.md).

Branches flow `feature/* -> dev -> main`. Open pull requests against `dev`; maintainers promote `dev` to `main` and tag releases on `main` only.

## First steps

1. Try the [isolated demo](docs/demo.md) to explore the app without Telegram. Read the [architecture overview](docs/architecture.md) to find the components involved.
2. Fork the repo, clone your fork and create a branch from `dev`. Install Node.js 24 and the Go version in [go.mod](server/go.mod).
3. Run `./scripts/contributor-setup.sh` at the repository root to install locked dependencies and verify the toolchain, translations, types, domain and API contract. This replaces `web/node_modules`. See the [translation guide](docs/translations.md) for language work.
4. From the repository root, start the API against a fresh data directory in one terminal. In another terminal, run the web development server. These commands assume a POSIX shell and a clean environment without production credentials.

```sh
# Terminal 1
cd server
ADDR=127.0.0.1:8080 DATA_DIR="$(mktemp -d)" go run ./cmd/server serve
```

```sh
# Terminal 2
cd web
VITE_API_TARGET=http://127.0.0.1:8080 npm run dev -- --host 127.0.0.1
```

Open [the UI](http://127.0.0.1:5173) and check [API health](http://127.0.0.1:8080/api/v1/health). This starts the standard sign-in flow. For authenticated tests with synthetic accounts, run `npx playwright install chromium` then `npm run test:e2e:smoke` from `web`.

## Before a pull request

From the repository root, run the same local gate as CI. `./scripts/check.sh` and `mise run check` run the cheap checks together; CI also runs the full Go suite, PostgreSQL shards, browser shards and the build checks.

```sh
./scripts/check.sh
# or: mise run check
```

For the remaining CI build steps:

```sh
(cd server && go vet ./... && go test ./...)
(cd web && npm run build && npm run check:bundle && npm run build:mcp)
node --test integrations/partners/workshop-handoff.test.ts integrations/partners/workshop-handoff.integration.test.ts
```

Update [the HTTP contract](shared/api-contract.md) and [shared types](shared/types.ts) together when changing routes or payloads.

Describe user-facing changes in [the changelog](CHANGELOG.md) under an Unreleased heading.

GitHub Issues provide community support for self-host installations. Self-host operators manage their own deployments. Paid Managed Cloud customers use their service support channel.
