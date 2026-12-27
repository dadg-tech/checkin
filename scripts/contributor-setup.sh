#!/bin/sh
set -eu
cd "$(dirname "$0")/.."
for tool in go node npm; do
  command -v "$tool" >/dev/null || { echo "Install $tool first. See CONTRIBUTING.md." >&2; exit 1; }
done
node -e 'if (Number(process.versions.node.split(".")[0]) < 24) { console.error("Use Node 24 or newer."); process.exit(1) }'
(cd server && go mod download && go test ./internal/domain)
(cd web && npm ci && node scripts/i18n.ts --check && npm run typecheck:scripts && npm run typecheck)
node --test scripts/api-contract.test.ts
printf '%s\n' 'Setup passed. See CONTRIBUTING.md for local startup and browser tests.'
