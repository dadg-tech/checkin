#!/bin/sh
set -eu

port=$1
web_dir=$PWD
dist="$web_dir/dist"
test_dir=$(mktemp -d "${TMPDIR:-/tmp}/checkin-e2e.XXXXXX")
server_pid=

cleanup() {
  trap - EXIT INT TERM
  if [ -n "$server_pid" ]; then
    kill -TERM "$server_pid" 2>/dev/null || true
    wait "$server_pid" 2>/dev/null || true
  fi
  rm -rf "$test_dir"
}

trap cleanup EXIT
trap 'cleanup; exit 0' INT TERM

if [ "${2:-}" = performance ]; then
  dist=${PERF_DIST:-$dist}
  set -- OWNER_TELEGRAM_ID=987654322 WHITELIST_TELEGRAM_IDS=987654321 TELEGRAM_BOT_TOKEN=123:local-test TELEGRAM_BOT_POLLING=0
elif [ "${2:-}" = admin ]; then
  set -- OWNER_TELEGRAM_ID=987654321 WHITELIST_TELEGRAM_IDS=987654322 TELEGRAM_BOT_USERNAME=checkin_test_bot
else
  # A worker reuses one garage database across onboarding and reserve tests.
  set -- WHITELIST_TELEGRAM_IDS=987654321,987654322,987654323,987654331
fi

# Ignore deployment settings and tokens from the caller's environment.
server_bin=${CHECKIN_E2E_BINARY:-$web_dir/.e2e-bin/server}
club_services='[{"id":"sample1","name":"Тестовый сервис","address":"Казань, Тестовая, 1","location":{"latitude":55.8,"longitude":49.1}},{"id":"sample2","name":"Второй сервис","address":"Казань, Примерная, 2","location":{"latitude":55.78,"longitude":49.15}}]'
env -i TZ=UTC ADDR="127.0.0.1:$port" DATA_DIR="$test_dir/data" WEB_DIST_DIR="$dist" \
  APP_PUBLIC_URL=https://garage.example MCP_SITES_REDIRECT_URL=https://sites.example/oauth/return \
  SUPPORT_BOT_URL=https://t.me/checkin_test_support_bot COMMUNITY_TELEGRAM_URL=https://t.me/checkin_test_channel \
  CLUB_SERVICES="$club_services" DEV_ALLOW_BYPASS=1 COOKIE_SECURE=0 "$@" "$server_bin" serve &
server_pid=$!
wait "$server_pid"
