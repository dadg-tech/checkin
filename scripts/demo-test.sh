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
    car=$(curl -fsS -b "$jar" "$api/cars/1")
    echo "$car" | grep -q "\"odometerKm\":84312"
    items=$(curl -fsS -b "$jar" "$api/cars/1/expenses/export/all")
    test "$(echo "$items" | grep -o "\"category\"" | wc -l)" -eq 50

    maintenance=$(curl -fsS -b "$jar" "$api/cars/1/maintenance")
    echo "$maintenance" | grep -q "\"status\":\"overdue\""
    echo "$maintenance" | grep -q "\"status\":\"due_soon\""
    echo "$maintenance" | grep -q "\"kind\":\"document\""
    echo "$maintenance" | grep -q "\"serviceHistory\":\[{"

    warranties=$(curl -fsS -b "$jar" "$api/cars/1/warranties")
    echo "$warranties" | grep -q "\"expired\":false"
    issues=$(curl -fsS -b "$jar" "$api/cars/1/issues?status=open")
    echo "$issues" | grep -q "\"severity\":\"low\""
    estimates=$(curl -fsS -b "$jar" "$api/cars/1/estimates")
    echo "$estimates" | grep -q "Замена масла и фильтра — 8 900"

    month_start=$(date -u +%Y-%m-01)
    prev_end=$(date -u -d "$month_start -1 day" +%F)
    prev_month=$(date -u -d "$prev_end" +%Y-%m)
    report=$(curl -fsS -b "$jar" "$api/cars/1/monthly-report?month=$prev_month")
    echo "$report" | grep -q "\"complete\":true"
    echo "$report" | grep -Eq "\"distanceKm\":[1-9][0-9]*"
    summary=$(curl -fsS -b "$jar" "$api/cars/1/summary?month=$prev_month&period=month")
    echo "$summary" | grep -Eq "\"costPerKmKopecks\":[1-9][0-9]*"
    rm -f "$jar"
  '
}
verify
compose up --force-recreate --wait
compose exec -T demo test ! -e /state/garage/test-marker
verify
