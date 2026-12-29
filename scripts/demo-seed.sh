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

today=$(date -u +%F)
today_epoch=$(date -u -d "$today" +%s)
month_start=$(date -u +%Y-%m-01)
prev_last=$(date -u -d "$month_start -1 day" +%F)
prev_start=$(date -u -d "$prev_last" +%Y-%m-01)

day_ago() {
  date -u -d "$1 days ago" +%F
}
day_ahead() {
  date -u -d "$1 days" +%F
}
km_at() {
  _epoch=$(date -u -d "$1" +%s)
  echo $((84312 - (today_epoch - _epoch) / 86400 * 25))
}
# The latest given month and day that is not in the future.
last_season() {
  _day=$(date -u +%Y)-$1
  if [ "$(date -u -d "$_day" +%s)" -gt "$today_epoch" ]; then
    _day=$(($(date -u +%Y) - 1))-$1
  fi
  echo "$_day"
}
add_expense() {
  request -X POST "$car/expenses" -d "{\"date\":\"$1\",$2}" -o /dev/null
}
add_odometer() {
  request -X POST "$car/odometer" -d "{\"odometerKm\":$1,\"recordedDate\":\"$2\"}" -o /dev/null
}
record_id() {
  grep -o '"id":[0-9]*' | head -n 1 | cut -d: -f2
}

# Final odometer reading first so later historical records keep 84,312 km current.
add_odometer 84312 "$today"

# Previous month boundary readings make its mileage coverage complete for the report.
add_odometer "$(km_at "$prev_start")" "$prev_start"
add_odometer "$(km_at "$prev_last")" "$prev_last"

# Full-tank fill-ups every two weeks, about 350 km per tank. The latest is today,
# so the current month is never empty.
i=0
while [ "$i" -le 366 ]; do
  day=$(day_ago "$i")
  km=$((84312 - i * 25))
  k=$((i / 14))
  tenths=$((296 + (k * 5) % 21))
  price=$((6100 + ((366 - i) * 700) / 366))
  amount=$(( (tenths * price + 5) / 10 ))
  liters="$((tenths / 10)).$((tenths % 10))"
  add_expense "$day" "\"category\":\"fuel\",\"amountKopecks\":$amount,\"liters\":$liters,\"odometerKm\":$km,\"isFullTank\":true,\"comment\":\"АИ-95, полный бак\""
  i=$((i + 14))
done

for offset in 20 65 110 155 200 245 290 335; do
  add_expense "$(day_ago "$offset")" '"category":"wash","amountKopecks":95000,"comment":"Мойка кузова"'
done
for offset in 12 48 75 130 175 230 275 320; do
  add_expense "$(day_ago "$offset")" '"category":"parking","amountKopecks":30000,"comment":"Парковка, центр города"'
done

# Guarantee the previous calendar month has running-cost entries on both ends.
prev_wash=$(date -u -d "$prev_start + 8 days" +%F)
prev_parking=$(date -u -d "$prev_start + 17 days" +%F)
add_expense "$prev_wash" "\"category\":\"wash\",\"amountKopecks\":110000,\"odometerKm\":$(km_at "$prev_wash"),\"comment\":\"Мойка кузова и салона\""
add_expense "$prev_parking" "\"category\":\"parking\",\"amountKopecks\":32000,\"odometerKm\":$(km_at "$prev_parking"),\"comment\":\"Парковка, центр города\""

insurance_day=$(day_ago 300)
add_expense "$insurance_day" '"category":"insurance","amountKopecks":1250000,"comment":"Полис ОСАГО (демо)"'
request -X POST "$car/insurance-policies" -d "{\"company\":\"Демо-Страхование\",\"policyNumber\":\"ОСАГО-ДЕМО-0001\",\"kind\":\"osago\",\"startDate\":\"$insurance_day\",\"endDate\":\"$(day_ahead 65)\",\"premiumKopecks\":1250000,\"notes\":\"Учебный полис, демонстрационные данные\"}" -o /dev/null

# Seasonal tyre changeovers and their workshop payments.
summer_day=$(last_season 04-10)
winter_day=$(last_season 10-25)
add_expense "$summer_day" "\"category\":\"tires\",\"amountKopecks\":380000,\"odometerKm\":$(km_at "$summer_day"),\"comment\":\"Шиномонтаж: летние шины\""
add_expense "$winter_day" "\"category\":\"tires\",\"amountKopecks\":420000,\"odometerKm\":$(km_at "$winter_day"),\"comment\":\"Шиномонтаж: зимние шины, сезонное хранение\""
request -X POST "$car/tires/changeovers" -d "{\"season\":\"summer\",\"date\":\"$summer_day\",\"odometerKm\":$(km_at "$summer_day")}" -o /dev/null
request -X POST "$car/tires/changeovers" -d "{\"season\":\"winter\",\"date\":\"$winter_day\",\"odometerKm\":$(km_at "$winter_day")}" -o /dev/null

# Service plan: completed oil and brake work, one due-soon item, one overdue item.
oil=$(request -X POST "$car/maintenance" -d '{"kind":"service","title":"Замена масла и фильтра","notes":"Масло 5W-30 и фильтры по регламенту","intervalMonths":12,"intervalKm":10000,"expectedAmountKopecks":890000,"zones":["engine"]}')
oil_id=$(printf '%s' "$oil" | record_id)
test -n "$oil_id"
oil_day=$(day_ago 210)
oil_km=$(km_at "$oil_day")
request -X POST "$car/maintenance/$oil_id/complete" -H 'Idempotency-Key: demo-oil' \
  -d "{\"doneDate\":\"$oil_day\",\"odometerKm\":$oil_km,\"amountKopecks\":890000,\"comment\":\"Масло 5W-30, масляный и салонный фильтры\"}" -o /dev/null

brakes=$(request -X POST "$car/maintenance" -d '{"kind":"service","title":"Замена тормозных колодок и дисков","notes":"Передняя ось, интервал 30 000 км","intervalMonths":24,"intervalKm":30000,"expectedAmountKopecks":2450000,"zones":["brakes"]}')
brake_id=$(printf '%s' "$brakes" | record_id)
test -n "$brake_id"
brake_day=$(day_ago 130)
brake_km=$(km_at "$brake_day")
brake_done=$(request -X POST "$car/maintenance/$brake_id/complete" -H 'Idempotency-Key: demo-brakes' \
  -d "{\"doneDate\":\"$brake_day\",\"odometerKm\":$brake_km,\"amountKopecks\":2450000,\"comment\":\"Передние колодки и диски, замена жидкости\"}")
brake_log_id=$(printf '%s' "$brake_done" | record_id)
test -n "$brake_log_id"

request -X POST "$car/maintenance" -d "{\"kind\":\"service\",\"title\":\"Замена свечей зажигания\",\"notes\":\"Плановое ТО по регламенту\",\"dueDate\":\"$(day_ahead 10)\",\"dueOdometerKm\":84600,\"expectedAmountKopecks\":1800000,\"zones\":[\"engine\"]}" -o /dev/null
request -X POST "$car/maintenance" -d "{\"kind\":\"service\",\"title\":\"Замена воздушного и салонного фильтров\",\"notes\":\"Регламент каждые 20 000 км\",\"dueDate\":\"$(day_ago 18)\",\"dueOdometerKm\":84000,\"expectedAmountKopecks\":180000,\"zones\":[\"engine\"]}" -o /dev/null
request -X POST "$car/maintenance" -d "{\"kind\":\"document\",\"title\":\"Диагностическая карта\",\"notes\":\"Очередной техосмотр\",\"dueDate\":\"$(day_ahead 45)\"}" -o /dev/null
request -X POST "$car/maintenance" -d "{\"kind\":\"document\",\"title\":\"Парковочное разрешение\",\"notes\":\"Продление на следующий год\",\"dueDate\":\"$(day_ahead 120)\"}" -o /dev/null

# Active warranty linked to the completed brake job.
request -X PUT "$car/warranties/7a1c0f10-0000-4000-8000-000000000001" \
  -d "{\"serviceLogId\":$brake_log_id,\"title\":\"Гарантия на тормозные колодки и диски\",\"startDate\":\"$brake_day\",\"months\":12,\"startKm\":$brake_km,\"distanceKm\":20000}" -o /dev/null

# One open minor issue and one saved sample quote with a duplicated line.
issue_day=$(day_ago 6)
request -X POST "$car/issues" -d "{\"title\":\"Лёгкий стук в передней подвеске\",\"description\":\"Проявляется на небольших неровностях при скорости до 40 км/ч, на управление не влияет.\",\"severity\":\"low\",\"reportedDate\":\"$issue_day\",\"reportedOdometerKm\":$(km_at "$issue_day"),\"zones\":[\"front\"]}" -o /dev/null
request -X POST "$car/estimates" -H 'Idempotency-Key: demo-estimate-oil' \
  -d "{\"text\":\"Замена масла и фильтра — 8 900 ₽\\nЗамена масла и фильтра — 8 900 ₽\\nЗамена воздушного и салонного фильтров — 1 800 ₽\\nДиагностика подвески — 1 500 ₽\\nИтого: 21 100 ₽\",\"source\":\"entered\",\"maintenanceItemId\":$oil_id}" -o /dev/null

request -X POST "$api/auth/logout" -d '{}' -o /dev/null
touch "$DATA_DIR/.ready"
