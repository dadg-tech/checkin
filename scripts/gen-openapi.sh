#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."

OAPI_VERSION=v2.4.1
OAPI_TS_VERSION=7.13.0
OAPI_TS_COMPILER_VERSION=5.9.3
OAPI_CONFIG=server/internal/httpapi/gen/oapi-codegen.yaml
OAPI_SPEC=shared/openapi/v1.yaml
GO_OUT=server/internal/httpapi/gen/types.gen.go
TS_OUT=shared/types.gen.ts

gen_go() {
  go run "github.com/oapi-codegen/oapi-codegen/v2/cmd/oapi-codegen@${OAPI_VERSION}" \
    -config "$OAPI_CONFIG" -o "$1" "$OAPI_SPEC"
}

gen_ts() {
  npx --yes \
    --package="typescript@${OAPI_TS_COMPILER_VERSION}" \
    --package="openapi-typescript@${OAPI_TS_VERSION}" \
    openapi-typescript "$OAPI_SPEC" -o "$1"
}

if [[ "${1:-}" == "--check" ]]; then
  tmp="$(mktemp -d)"
  trap 'rm -rf "$tmp"' EXIT
  gen_go "$tmp/types.gen.go"
  gen_ts "$tmp/types.gen.ts"
  diff -u "$GO_OUT" "$tmp/types.gen.go"
  diff -u "$TS_OUT" "$tmp/types.gen.ts"
  echo "OpenAPI generated files are up to date."
  exit 0
fi

if [[ $# -gt 0 ]]; then
  echo "usage: $0 [--check]" >&2
  exit 2
fi

gen_go "$GO_OUT"
gen_ts "$PWD/$TS_OUT"
echo "Generated $GO_OUT and $TS_OUT."
