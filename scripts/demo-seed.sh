#!/bin/sh
# Inside the ephemeral demo container only. Never target a configured server.
set -eu
test "${DEV_ALLOW_BYPASS:-}" = 1
test "${DATA_DIR:-}" = /state/garage
api=http://127.0.0.1:8080/api/v1
curl -fsS -o /dev/null "$api/health"
test ! -f "$DATA_DIR/.ready" || exit 0

# A partial seed must fail the health check instead of duplicating expenses.
mkdir "$DATA_DIR/.seeding"
jar="$DATA_DIR/.seeding/cookies"
trap 'rm -f "$jar"' EXIT
request() {
  curl -fsS -b "$jar" -c "$jar" -H 'Content-Type: application/json' "$@"
}
request -X POST "$api/auth/dev-login" -o /dev/null
id=$(request "$api/cars" | sed -n 's/^[^}]*"id":\([0-9]*\),.*/\1/p')
test -n "$id"
car="$api/cars/$id"
request -X PUT "$car/onboarding" -d '{"name":"BMW 530i","odometerKm":84312}' -o /dev/null
expense() {
  day=$(date -u -d "$1 days ago" +%F)
  request "$car/expenses" -d "{\"date\":\"$day\",$2}" -o /dev/null
}
expense 7 '"category":"service","amountKopecks":670000,"comment":"Замена масла"'
expense 3 '"category":"parking","amountKopecks":20000,"comment":"Центр"'
expense 1 '"category":"wash","amountKopecks":95000,"comment":"Мойка кузова"'
expense 0 '"category":"fuel","amountKopecks":318050,"liters":44.2,"comment":"АИ-95"'
request -X POST "$api/auth/logout" -d '{}' -o /dev/null
touch "$DATA_DIR/.ready"
