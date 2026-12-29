<p align="center">
  <img src="web/public/icons/icon-192.png" width="88" height="88" alt="Check-in" />
</p>

<h1 align="center">Check-in</h1>

<p align="center">
  <strong>Русский</strong> · <a href="README.en.md">English</a>
</p>

<p align="center">
  Личный гараж в браузере, Telegram Mini App и боте: расходы, обслуживание и история автомобиля. Self-hosted в Docker, SQLite или PostgreSQL 17.
</p>

<p align="center">
  <a href="https://github.com/dadg-tech/checkin/releases/latest"><img src="https://img.shields.io/github/v/release/dadg-tech/checkin?include_prereleases&style=for-the-badge" alt="Release" /></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-AGPLv3-blue?style=for-the-badge" alt="AGPLv3" /></a>
  <a href="https://github.com/dadg-tech/checkin/actions/workflows/ci.yml"><img src="https://img.shields.io/github/actions/workflow/status/dadg-tech/checkin/ci.yml?branch=main&style=for-the-badge" alt="CI" /></a>
  <a href="https://github.com/dadg-tech/checkin/discussions"><img src="https://img.shields.io/github/discussions/dadg-tech/checkin?style=for-the-badge" alt="Discussions" /></a>
</p>

[Сайт](https://drivein.dadg.ru/) · [Живой пример](https://drivein.dadg.ru/demo) · [Обсуждения](https://github.com/dadg-tech/checkin/discussions)

<p align="center">
  <img src="docs/demo.gif" alt="Гараж, добавление расхода и аналитика на демонстрационных данных" width="860" />
</p>

[Гараж](web/e2e/visual/interface.spec.ts/1280-dark-garage.png) · [Расходы](web/e2e/visual/interface.spec.ts/430-dark-expenses.png) · [Обслуживание](web/e2e/visual/interface.spec.ts/430-light-maintenance.png)

---

| ⛽ Быстрый ввод | 📊 Аналитика и владение | 🔧 Сервис и перепродажа | 🔒 Self-host и интеграции |
| --- | --- | --- | --- |
| Ввод расходов текстом на русском и английском | Стоимость километра и расход топлива | Мультибренд и каталог BMW | SQLite или PostgreSQL 17 |
| Сканирование чеков и QR ОФД, банковские выписки | 19 валют и курсы обмена | План ТО, визиты и проверка смет | Личный ключ, Telegram или DADG ID |
| Telegram-бот и голосовой ввод, iOS и Apple Watch, шорткаты | Ежемесячные отчёты и годовой итог | Гарантии, документы и симптомы | Роли семьи `owner` / `editor` / `fuel_only` / `viewer` и малый парк |
| Входящие документы | Резерв на 90 дней и прогнозы, «оставить или заменить», штрафы, налоги и оценки | Паспорт без цен и разовая передача владения | `/api/v1/mcp` Streamable HTTP, подписанные webhooks, Home Assistant |

```mermaid
flowchart LR
  In["📥 Текст · Чеки и QR ОФД · Выписки · Telegram · iOS и Watch"] --> App["🚗 Check-in (Go + React)"]
  App --> DB[(SQLite / PostgreSQL 17)]
  App --> Out["📄 Паспорт и PDF · Webhooks · Календарь · MCP"]
```

## Установка

Из каталога релиза запустите `./scripts/install.sh`. [Мастер установки](docs/self-host.md) предложит [личный ключ](docs/auth.md) для одного пользователя или Telegram для нескольких. DADG ID настраивается в `.env` (`DADG_ID_ISSUER`, `DADG_ID_CLIENT_ID`, `DADG_ID_REDIRECT_URL`): подготовьте файл и выполните `./scripts/install.sh --check` или `./scripts/install.sh`. Для Raspberry Pi нужна 64-битная ОС. [Возможности гаража](docs/product.md) включают импорт и экспорт Excel, пересчёт валют, работу без сети и напоминания в календаре. Английский язык включается на экране входа и в профиле.

Для установки нужны Docker Engine 28+, Compose 2.24+, Bash, jq и OpenSSL. После настройки запустите `./scripts/install.sh --check` для проверки конфигурации и `./scripts/health.sh` для [проверки сервиса и резервной копии](docs/health.md).

## Демо без Telegram

Для демо нужны Docker Engine 28+ и Compose 2.24+. Из корня репозитория запустите `docker compose -f deploy/compose.demo.yaml up --build --wait`. В приватном окне откройте [демо-гараж](http://127.0.0.1:18080) и нажмите **Локальный вход (dev)**. Используйте только вымышленные данные. Команда `docker compose -f deploy/compose.demo.yaml down` удалит временный гараж. Пошаговое описание: [демо на русском](docs/demo.ru.md) · [Demo in English](docs/demo.md).

## Self-host и Managed Cloud

| Вариант | Кто обслуживает |
| --- | --- |
| Self-host | Вы управляете сервером, обновлениями и резервными копиями. Вопросы можно обсуждать с сообществом в GitHub Issues. |
| Managed Cloud | Команда сервиса управляет размещением, обновлениями и резервными копиями. Поддержка входит в платный сервис. |

## Готовый образ

[Образ Check-in](https://github.com/dadg-tech/checkin/pkgs/container/checkin) поддерживает Linux на AMD64 и ARM64. В [docker-compose.yml](docker-compose.yml) замените весь блок `build` в `services.app` строкой `image: ghcr.io/dadg-tech/checkin:0.9.0`. Запустите `docker compose -f docker-compose.yml up --wait` и настройте вход по ключу или через Telegram. Порты и том с данными останутся такими же, как при сборке из исходников.

## Запуск из исходников

Понадобится Docker Compose v2.24 или новее. Выполните команды из корня репозитория. Существующий файл `.env` сохранится.

```sh
test -f .env || cp server/.env.example .env
docker compose -f docker-compose.yml up --build --wait
docker compose -f docker-compose.yml ps
```

Интерфейс откроется на [http://127.0.0.1:8080](http://127.0.0.1:8080). По умолчанию используется встроенная SQLite: база и вложения сохраняются в томе `garage`. Для продакшена можно подключить PostgreSQL 17 через переменную `DATABASE_URL=postgres://...` (локальный пример — `docker compose -f docker-compose.yml -f deploy/compose.postgres.yaml up -d`, миграция данных из SQLite — `checkin migrate-db --from <sqlite> --to "$DATABASE_URL"`). При первом запуске Docker скачает зависимости и соберёт приложение. После обновления исходников повторите `docker compose -f docker-compose.yml up --build --wait`. Команда `docker compose -f docker-compose.yml down` останавливает приложение и сохраняет том.

## Вход

- **Личный ключ** — один владелец без Telegram: задайте `LOCAL_LOGIN_KEY` (64 hex-символа). Подробнее: [docs/auth.md](docs/auth.md).
- **Telegram** — веб-вход через OIDC и бот для Mini App, команд и напоминаний. Укажите владельца и зарегистрируйте callback в BotFather.
- **DADG ID** — необязательный третий режим входа через OIDC: `DADG_ID_ISSUER`, `DADG_ID_CLIENT_ID` и `DADG_ID_REDIRECT_URL` (плюс ключ для ссылок и подтверждения). Для монтирования в подпуть задайте `APP_ENTRY_PATH` (по умолчанию `/`).

Для входа через Telegram или DADG ID опубликуйте приложение по HTTPS через обратный прокси. Адрес перенаправления должен совпадать с зарегистрированным у провайдера. После правок примените настройки командой `docker compose -f docker-compose.yml up --wait`.

| Переменная | Назначение |
| --- | --- |
| `LOCAL_LOGIN_KEY` | Личный ключ входа одного владельца. |
| `APP_PUBLIC_URL`, `APP_ENTRY_PATH` | Публичный HTTPS-адрес гаража и путь входа по умолчанию. |
| `OWNER_TELEGRAM_ID` | Числовой Telegram ID владельца и администратора. |
| `TELEGRAM_BOT_TOKEN` | Токен бота для Mini App, команд и напоминаний. |
| `TELEGRAM_OIDC_CLIENT_ID`, `TELEGRAM_OIDC_CLIENT_SECRET` | Данные веб-входа Telegram из BotFather. |
| `TELEGRAM_OIDC_REDIRECT_URL` | Публичный адрес с путём `/api/v1/auth/telegram/callback`. |
| `WHITELIST_TELEGRAM_IDS` | Telegram ID дополнительных пользователей через запятую. |
| `DADG_ID_ISSUER`, `DADG_ID_CLIENT_ID`, `DADG_ID_REDIRECT_URL` | Необязательный вход через DADG ID. |
| `DATABASE_URL` | PostgreSQL 17 вместо SQLite. |
| `TZ`, `REMINDER_SEND_HOURS` | Часовой пояс и окно отправки напоминаний. |

Полный список — в [server/.env.example](server/.env.example).

## MCP

Откройте **Профиль → Помощники в чате**, чтобы подключить клиент и выбрать права доступа. Endpoint `/api/v1/mcp` использует Streamable HTTP. Доступны OAuth и ручные Bearer-токены. Для удалённого доступа нужен HTTPS, а при завершении TLS на прокси приложение должно получать запрос с loopback в своём сетевом пространстве. Обычная публикация порта Docker этого не обеспечивает. Для этой схемы см. [пример Caddy с общей сетью](deploy/selfhost/compose.yaml) и [контракт MCP](shared/api-contract.md#mcp-endpoints). Отдельный read-only MCP-сервер для stdio: [dadg-tech/checkin-mcp](https://github.com/dadg-tech/checkin-mcp).

## Экосистема

| Проект | Назначение |
| --- | --- |
| [dadg-tech/checkin](https://github.com/dadg-tech/checkin) | Веб/PWA, Telegram Mini App и бот, API и MCP. |
| [dadg-tech/checkin-apple](https://github.com/dadg-tech/checkin-apple) | Нативное приложение для macOS, iOS и watchOS. |
| [dadg-tech/checkin-site](https://github.com/dadg-tech/checkin-site) | Публичный сайт и документация. |
| [dadg-tech/checkin-mcp](https://github.com/dadg-tech/checkin-mcp) | Read-only MCP-сервер для stdio. |

---

Код распространяется по [AGPLv3](LICENSE). См. [участие в проекте](CONTRIBUTING.md), [сообщения об уязвимостях](SECURITY.md), [кодекс поведения](CODE_OF_CONDUCT.md) и [сторонние материалы](THIRD_PARTY_NOTICES.md).
