#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."

git diff --check
node scripts/privacy.ts
node scripts/plain-language-audit.ts
node --test scripts/*.test.ts
(cd server && go vet ./... && go test ./internal/domain)
(cd web && npm run lint && npm run lint:arch && node scripts/i18n.ts --check && npm run lint:colors && npm run typecheck:scripts && npm run typecheck && npm run test:unit)
