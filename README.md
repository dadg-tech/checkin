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

<a id="установка"></a>
## Быстрый старт

```mermaid
flowchart TD
  Start["Нужно запустить Check-in"] --> Demo{"Нужен только локальный демо-режим без Telegram?"}
  Demo -- "Да" --> DemoRun["Демо: deploy/compose.demo.yaml · http://127.0.0.1:18080"]
  Demo -- "Нет" --> Release{"Установить на своём сервере через мастер?"}
  Release -- "Да" --> Install["Релизный установщик: ./scripts/install.sh"]
  Release -- "Нет" --> Image{"Нужен готовый образ без сборки?"}
  Image -- "Да" --> Prebuilt["Образ: ghcr.io/dadg-tech/checkin:0.9.0"]
  Image -- "Нет" --> Source["Из исходников: docker compose -f docker-compose.yml up --build --wait"]
```

| Сценарий | Что запускать | Подробности |
| --- | --- | --- |
| 🧪 Демо без Telegram | `docker compose -f deploy/compose.demo.yaml up --build --wait` | [Демо без Telegram](#демо-без-telegram) |
| 📦 Установка из релиза | `./scripts/install.sh` | [Установка из релиза](#установка-из-релиза) |
| 🐳 Готовый образ | `docker compose -f docker-compose.yml up --wait` (после замены блока `build` на `image: ghcr.io/dadg-tech/checkin:0.9.0`) | [Готовый образ](#готовый-образ) |
| 🛠️ Запуск из исходников | `docker compose -f docker-compose.yml up --build --wait` | [Запуск из исходников](#запуск-из-исходников) |

### Демо без Telegram

- Нужны Docker Engine 28+ и Compose 2.24+.
- Из корня репозитория запустите:
  ```sh
  docker compose -f deploy/compose.demo.yaml up --build --wait
  ```
- В приватном окне откройте [демо-гараж](http://127.0.0.1:18080) и нажмите **Локальный вход (dev)**.
- Используйте только вымышленные данные.
- Команда `docker compose -f deploy/compose.demo.yaml down` удалит временный гараж.

> [!NOTE]
> Пошаговое описание: [демо на русском](docs/demo.ru.md) · [Demo in English](docs/demo.md).

### Установка из релиза

- Запустите `./scripts/install.sh` из каталога релиза.
- [Мастер установки](docs/self-host.md) предложит [личный ключ](docs/auth.md) для одного пользователя или Telegram для нескольких.
- DADG ID настраивается в `.env` (`DADG_ID_ISSUER`, `DADG_ID_CLIENT_ID`, `DADG_ID_REDIRECT_URL`): подготовьте файл и выполните `./scripts/install.sh --check` или `./scripts/install.sh`.
- [Возможности гаража](docs/product.md) включают импорт и экспорт Excel, пересчёт валют, работу без сети и напоминания в календаре.
- Английский язык включается на экране входа и в профиле.

**Что понадобится:**

- Docker Engine 28+
- Compose 2.24+
- Bash
- jq
- OpenSSL

После настройки запустите `./scripts/install.sh --check` для проверки конфигурации и `./scripts/health.sh` для [проверки сервиса и резервной копии](docs/health.md).

> [!TIP]
> Для Raspberry Pi нужна 64-битная ОС.

### Готовый образ

[Образ Check-in](https://github.com/dadg-tech/checkin/pkgs/container/checkin) поддерживает Linux на AMD64 и ARM64.

1. В [docker-compose.yml](docker-compose.yml) замените весь блок `build` в `services.app` строкой `image: ghcr.io/dadg-tech/checkin:0.9.0`.
2. Запустите `docker compose -f docker-compose.yml up --wait`.
3. Настройте вход по ключу или через Telegram.

Порты и том с данными останутся такими же, как при сборке из исходников.

### Запуск из исходников

Понадобится Docker Compose v2.24 или новее. Выполните команды из корня репозитория. Существующий файл `.env` сохранится.

```sh
test -f .env || cp server/.env.example .env
docker compose -f docker-compose.yml up --build --wait
docker compose -f docker-compose.yml ps
```

- Интерфейс откроется на [http://127.0.0.1:8080](http://127.0.0.1:8080).
- По умолчанию используется встроенная SQLite: база и вложения сохраняются в томе `garage`.
- При первом запуске Docker скачает зависимости и соберёт приложение.
- После обновления исходников повторите `docker compose -f docker-compose.yml up --build --wait`.
- Команда `docker compose -f docker-compose.yml down` останавливает приложение и сохраняет том.

<details>
<summary>PostgreSQL 17 вместо SQLite</summary>

Для продакшена подключите PostgreSQL 17 через переменную `DATABASE_URL=postgres://...`.

Локальный пример:

```sh
docker compose -f docker-compose.yml -f deploy/compose.postgres.yaml up -d
```

Миграция данных из SQLite (укажите путь к файлу базы в `SQLITE_PATH`):

```sh
SQLITE_PATH=/path/to/checkin.db
checkin migrate-db --from "$SQLITE_PATH" --to "$DATABASE_URL"
```

</details>

## Self-host и Managed Cloud

| Критерий | Self-host | Managed Cloud |
| --- | --- | --- |
| Размещение | Вы управляете сервером. | Команда сервиса управляет размещением. |
| Обновления | Вы обновляете приложение самостоятельно. | Команда сервиса обновляет приложение. |
| Резервные копии | Вы отвечаете за резервные копии. | Команда сервиса управляет резервными копиями. |
| Поддержка | Вопросы можно обсуждать с сообществом в GitHub Issues. | Поддержка входит в платный сервис. |

## Вход

| Режим | Кому подходит | Ключевые переменные | Документация |
| --- | --- | --- | --- |
| **Личный ключ** | Один владелец без Telegram | `LOCAL_LOGIN_KEY` (64 hex-символа) | [docs/auth.md](docs/auth.md) |
| **Telegram** | Веб-вход через OIDC и бот для Mini App, команд и напоминаний | 1) `OWNER_TELEGRAM_ID` владельца; 2) OIDC callback `TELEGRAM_OIDC_REDIRECT_URL`, зарегистрированный в BotFather | [docs/auth.md](docs/auth.md) |
| **DADG ID** | Необязательный третий режим входа через OIDC | `DADG_ID_ISSUER`, `DADG_ID_CLIENT_ID`, `DADG_ID_REDIRECT_URL` (плюс ключ для ссылок и подтверждения) | [docs/auth.md](docs/auth.md) |

- Для монтирования в подпуть задайте `APP_ENTRY_PATH` (по умолчанию `/`).

> [!IMPORTANT]
> Для входа через Telegram или DADG ID опубликуйте приложение по HTTPS через обратный прокси. Адрес перенаправления должен совпадать с зарегистрированным у провайдера. После правок примените настройки командой `docker compose -f docker-compose.yml up --wait`.

<details>
<summary>Переменные окружения</summary>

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

</details>

## MCP

```mermaid
flowchart LR
  Client["AI-клиент"] --> Proxy["HTTPS обратный прокси (TLS)"]
  Proxy --> Loopback["Loopback"]
  Loopback --> App["Check-in (/api/v1/mcp)"]
  Local["Локальный AI-клиент"] --> Stdio["stdio"]
  Stdio --> Server["dadg-tech/checkin-mcp"]
```

- Откройте **Профиль → Помощники в чате**, чтобы подключить клиент и выбрать права доступа.
- Endpoint `/api/v1/mcp` использует Streamable HTTP.
- Доступны OAuth и ручные Bearer-токены.
- Отдельный read-only MCP-сервер для stdio: [dadg-tech/checkin-mcp](https://github.com/dadg-tech/checkin-mcp).

> [!IMPORTANT]
> Для удалённого доступа нужен HTTPS, а при завершении TLS на прокси приложение должно получать запрос с loopback в своём сетевом пространстве. Обычная публикация порта Docker этого не обеспечивает. Для этой схемы см. [пример Caddy с общей сетью](deploy/selfhost/compose.yaml) и [контракт MCP](shared/api-contract.md#mcp-endpoints).

## Экосистема

| Проект | Назначение |
| --- | --- |
| [dadg-tech/checkin](https://github.com/dadg-tech/checkin) | Веб/PWA, Telegram Mini App и бот, API и MCP. |
| [dadg-tech/checkin-apple](https://github.com/dadg-tech/checkin-apple) | Нативное приложение для macOS, iOS и watchOS. |
| [dadg-tech/checkin-mcp](https://github.com/dadg-tech/checkin-mcp) | Read-only MCP-сервер для stdio. |

---

[AGPLv3](LICENSE) · [Участие в проекте](CONTRIBUTING.md) · [Безопасность](SECURITY.md) · [Кодекс поведения](CODE_OF_CONDUCT.md) · [Сторонние материалы](THIRD_PARTY_NOTICES.md)
