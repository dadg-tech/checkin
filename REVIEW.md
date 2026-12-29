# Review Checklist

Use this checklist on every pull request.

- Scope: the change matches the linked issue and includes tests for changed behavior.
- Domain purity: `server/internal/domain` has no database, HTTP, or adapter imports; `(cd server && go vet ./... && go test ./internal/domain)` passes.
- Data parity: schema or store changes cover both SQLite and PostgreSQL 17 migrations and tests.
- Contract: `shared/api-contract.md` and `shared/types.ts` match route, payload, and MCP changes.
- Authorization: car access, record authorship, family roles, small-fleet limits, and ownership transfer are enforced and tested.
- Privacy: `node scripts/privacy.ts` passes; no handles, private hosts, local paths, vehicle identifiers, or credentials appear in the diff or attachments.
- Copy: `node scripts/plain-language-audit.ts` and `node web/scripts/i18n.ts --check` pass; new Russian strings have alphabetical English entries in `validation.en.json`.
- Build: `./scripts/check.sh`, bundle budgets, and `npm run build:mcp` pass; `server/internal/garagemcp/garage.html` is regenerated, not hand-edited.
- Docs: links resolve, user-facing changes are in `CHANGELOG.md` under Unreleased, and setup/auth changes update the relevant docs.
- Deployment: pinned image digests and Compose defaults are preserved unless intentionally reviewed.
