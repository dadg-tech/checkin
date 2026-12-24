# Карта модулей Чек-ина

Владелец данных в таблице — модуль, через который меняют запись. Пути указаны относительно [server/internal](../server/internal). Несколько модулей используют одну БД и пакет `store`.

| Модуль | Чем владеет | Граница и точки входа |
| --- | --- | --- |
| Доступ | Учётная запись, допуск в приложение, приглашения и семейные роли | `auth`, `access`, `store/access.go`, `store/family.go`. После входа `AuthorizeCar` проверяет разрешение на конкретную машину. Управление доступом остаётся у владельца. |
| Гараж | Машина, владелец, архив, показания и текущий пробег | `domain/garage.go`, `store/car.go`. Расходы и обслуживание передают показания в историю машины. При пакетной записи пробег согласуется в той же транзакции. |
| Расходы | Платёж, заправка, позиции, возврат, связи и ключи повтора | `domain/expense.go`, `store/expense_write.go`, `store/expenses.go`. Суммы в копейках, объём в мл. Ссылки на другие записи проверяются для той же машины до записи. |
| Обслуживание | Регламент, работы, сервисная история и связанные дела | `domain/maintenance.go`, `store/maintenance.go`, `store/service_logs.go`. Работу связывают с платежом из расходов. При изменении связи проверяют права на затронутые записи. |
| Аналитика | Производные показатели, прогнозы и отчёты | `domain/stats.go`, `store/summary.go`, `store/monthly_report.go`. Сводка читает данные выбранной машины. Исправления вносят в исходную запись. Продуктовые отчёты администратора отделены от сводки машины. |
| Клуб | Согласие на участие, группа модификации, клубные агрегаты, голосования и справочник СТО | `store/bmw_club.go`, `store/club_poll.go`, `store/club_services.go`. Для статистики BMW учитываются согласие и минимальный размер группы. Участие не даёт доступа к чужому журналу. |
| Детали | Установленные детали и личный план покупки | `store/parts.go`, `store/parts_plan.go`. Установку связывают с работой той же машины. План доступен владельцу. Кандидат в плане не создаёт установку или расход. |

## Зависимости backend

- Внутри `server/internal` пакет `domain` не импортирует другие модули. В нём живут правила без доступа к БД.
- `store` использует `domain` и вспомогательные пакеты. Транзакции и проверки, которым нужны другие записи, остаются в `store`.
- Адаптеры `httpapi`, `garagemcp`, `botchat` и `partnerbot` могут использовать `domain` и `store`. Обратные импорты и прямые зависимости между адаптерами запрещены. Исключение — `httpapi` подключает endpoint `garagemcp`.
- [TestBackendImportBoundaries](../server/internal/domain/boundaries_test.go) проверяет прямые импорты рабочих Go-файлов, включая подпакеты. Запуск из `server` — `go test ./internal/domain -run '^TestBackendImportBoundaries$'`.

## Устройство адаптера httpapi

- `API` — корень композиции: он только встраивает модульные обработчики и middleware, не хранит общие зависимости и не реализует хендлеры сам. Модули: `authAPI`, `garageAPI`, `financeAPI`, `maintenanceAPI`, `aiAPI`, `sharingAPI`, `integrationsAPI`, `opsAPI`. Описание каждого модуля — в его `*_module.go`, хендлеры остаются в профильных файлах.
- Общие механизмы вынесены в небольшие компоненты: `accessGate` (допуск к записи и выбор машины), `aiAccess` (проверки клуба и слотов OCR/голоса), `media` + `fileInput` (файлы, фото, превью и multipart) и `carPresenter` (представление машины в ответах).
- Модули не принимают `*store.Store` или `*store.CarStore` целиком. Каждый объявляет узкий порт нужных методов (`*Store` в `module_stores.go`); операции по выбранной машине получают свой порт из `carRequestScope` (`garage`, `finance`, `maintenance`, `aiCar`, `sharing`, `integrations`, `vehicle`). Маршрутизация и сборка портов из реального store остаются в `httpapi.New` и `accessGate`.
- MCP OAuth использует собственный узкий `mcpOAuthStore`; отзыв согласия BMW Club передаёт в обработчик порт `clubWithdrawalRepo`.

## Репозитории store и порты адаптеров

- `Store` и `CarStore` больше не хранят методы напрямую: это композиция доменных репозиториев и общего ядра (`store_core_repos.go`, `store_car_repos.go`). Состояние и приватные помощники лежат в `storeCore` и `carCore`.
- Доменные репозитории аккаунта: `AccountRepo`, `GarageRepo`, `SharingRepo`, `CalendarRepo`, `AIRepo`, `OpsRepo`, `IntegrationRepo`, `ReminderJobRepo`. Репозитории машины: `CarRepo`, `ExpenseRepo`, `AttachmentRepo`, `MaintenanceRepo`, `ReminderRepo`, `ParkingRepo`, `SymptomRepo`, `ClubRepo`, `AutomationRepo`, `TelegramRepo`, `DossierRepo`, `MCPRepo`.
- Существующие вызовы `store.Method(...)` и `car.Method(...)` продолжают работать через встраивание репозиториев. У `Store` остались только явные nil-safe перенаправления (`Dialect`, `IsPostgres`, `Target`, `Database`, `SetOwnerTelegramID`, `SetCovers`, `HealthCheck`), у `CarStore` прямых методов нет.
- `botchat` и `garagemcp` объявляют собственные узкие порты в `store_ports.go`: `botchatStore`/`botchatCar` и `garageStore`/`garageCarStore`; MCP-чтение в `garagemcp` принимает read-only `garageCarReadStore`. Конструкторы `New`, `NewWithFiles` и `NewHTTPHandler` принимают `*store.Store` только для сборки портов.
- [architecture_guardrails_test.go](../server/internal/domain/architecture_guardrails_test.go) проверяет через AST, что модули `httpapi` не хранят `*store.Store`/`*store.CarStore`, у `Store`/`CarStore` нет новых бизнес-методов сверх списка nil-safe перенаправлений, а другие структуры `store` не встраивают их анонимно.
- Остальные сервисы используют собственные порты: `access.StorePort`, `auth.GaragePort`, `ops.ErrorStore`, `reminders.StorePort`/`CarPort`, `backup` (`backupSource`, `referenceStore`, `credentialStore`/`databaseTableStore`). `partnerbot.Repository` уже был узким; `reminders.New` принимает `*store.Store` только для сборки `forCar`.

## Граница записи расхода

- HTTP и MCP переводят входные поля в [domain.ExpensePatch](../server/internal/domain/expense_patch.go). Пропущенное поле сохраняет значение. Для удаления ссылки на исходный расход HTTP принимает `null`, MCP — `0`. При уходе из категории топлива MCP очищает объём автоматически, в HTTP ранее заданный объём нужно сбросить через `liters: null`.
- `ExpensePatch.Apply` меняет только редактируемые поля, согласует статус бака с прежним флагом и вызывает `domain.PrepareExpense`. Эту же нормализацию и проверку используют CSV, предпросмотр импорта MCP и бот. `domain.NewExpense` задаёт начальные значения. MCP по умолчанию указывает точность до дня, HTTP и CSV могут вывести точность из даты.
- В `CarScope` поле `UserID` обозначает владельца, `ActorID` — автора действия. Семейный редактор может менять только свои записи. Для связанных дел, платежей и ссылок проверяют машину и авторство каждой затронутой записи.
- `store` ищет повтор в пределах машины и управляет транзакцией. `domain.SameExpenseFields` сравнивает содержимое с учётом порядка позиций и без учёта порядка связей. Для повторной автоматической заправки без даты `SameAutomationFuel` берёт дату первой записи. Совпадение полей само по себе не даёт прав на запись.
