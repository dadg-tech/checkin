#!/bin/sh
# Run from the repository root with port 18080 available.
set -eu
compose() {
  docker compose -p "checkin-demo-test-$$" -f deploy/compose.demo.yaml "$@"
}
cleanup() {
  compose down --remove-orphans
}
trap cleanup EXIT
compose up --build --wait
test "$(compose port demo 8080)" = 127.0.0.1:18080
compose exec -T demo sh -ec '
  test -z "${TELEGRAM_BOT_TOKEN:-}"
  grep -q " /state/garage tmpfs " /proc/mounts
  sh /demo-seed.sh
  touch /state/garage/test-marker
'

verify() {
  compose exec -T demo sh -ec '
    api=http://127.0.0.1:8080/api/v1
    jar=$(mktemp)
    curl -fsS -c "$jar" -X POST "$api/auth/dev-login" -o /dev/null
    curl -fsS -b "$jar" "$api/cars" | grep -q "BMW 530i"
    items=$(curl -fsS -b "$jar" "$api/cars/1/expenses/export/all")
    test "$(echo "$items" | grep -o "\"category\"" | wc -l)" -eq 4
    rm -f "$jar"
  '
}
verify
compose up --force-recreate --wait
compose exec -T demo test ! -e /state/garage/test-marker
verify
