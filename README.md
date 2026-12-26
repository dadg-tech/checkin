# Check-in

[![CI](https://github.com/dadg-tech/checkin/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/dadg-tech/checkin/actions/workflows/ci.yml)
[![AGPLv3](https://img.shields.io/badge/license-AGPLv3-blue)](LICENSE)
[![Release](https://img.shields.io/github/v/release/dadg-tech/checkin?include_prereleases)](https://github.com/dadg-tech/checkin/releases)

Check-in — личный гараж для учёта расходов, обслуживания и истории автомобиля. Работает в браузере, Telegram Mini App и через бота.

- Заправки, расход топлива, чеки и аналитика стоимости владения.
- План ТО, напоминания, пробег, документы и история ремонтов.
- Семейный доступ к отдельным машинам и ссылки на историю для сервиса или покупателя.
- Справочник BMW, поиск запчастей и проверка смет. В открытой версии без данных BimmerArchive доступно меньше комплектаций и подсказок по VIN.

[Демо без Telegram](docs/demo.md) · [Карта мобильного приложения](docs/mobile-map.md) · [Архитектура](docs/architecture.md) · [Разработка](CONTRIBUTING.md) · [История версий](CHANGELOG.md)

![Гараж, добавление расхода и аналитика на демонстрационных данных](docs/demo.gif)

[Гараж](web/e2e/visual/interface.spec.ts/1280-dark-garage.png) · [Расходы](web/e2e/visual/interface.spec.ts/430-dark-expenses.png) · [Обслуживание](web/e2e/visual/interface.spec.ts/430-light-maintenance.png)

[Сайт](https://drivein.dadg.ru/) · [Живой пример](https://drivein.dadg.ru/demo) · [Обсуждения](https://github.com/dadg-tech/checkin/discussions)

## Установка

Из каталога релиза запустите `./scripts/install.sh`. [Мастер установки](docs/self-host.md) предложит [личный ключ](docs/auth.md) для одного пользователя или Telegram для нескольких. Для Raspberry Pi нужна 64-битная ОС. [Возможности гаража](docs/product.md) включают импорт и экспорт Excel, пересчёт валют, работу без сети и напоминания в календаре. На экране входа и в профиле можно включить английский язык (бета).

Для установки нужны Docker Engine 28+, Compose 2.24+, Bash, jq и OpenSSL. После настройки запустите `./scripts/install.sh --check` для проверки конфигурации и `./scripts/health.sh` для [проверки сервиса и резервной копии](docs/health.md).

## Демо без Telegram

Для демо нужны Docker Engine 28+ и Compose 2.24+. Из корня репозитория запустите `docker compose -f deploy/compose.demo.yaml up --build --wait`. В приватном окне откройте [демо-гараж](http://127.0.0.1:18080) и нажмите **Локальный вход (dev)**. Используйте только вымышленные данные. Команда `docker compose -f deploy/compose.demo.yaml down` удалит временный гараж.

## Self-host и Managed Cloud

| Вариант | Кто обслуживает |
| --- | --- |
| Self-host | Вы управляете сервером, обновлениями и резервными копиями. Вопросы можно обсуждать с сообществом в GitHub Issues. |
| Managed Cloud | Команда сервиса управляет размещением, обновлениями и резервными копиями. Поддержка входит в платный сервис. |

## Готовый образ

[Образ Check-in](https://github.com/dadg-tech/checkin/pkgs/container/checkin) поддерживает Linux на AMD64 и ARM64. В [deploy/docker-compose.yml](deploy/docker-compose.yml) замените весь блок `build` в `services.app` строкой `image: ghcr.io/dadg-tech/checkin:0.7.2`. Запустите `docker compose -f deploy/docker-compose.yml up --wait` и настройте вход по ключу или через Telegram. Порты и том с данными останутся такими же, как при сборке из исходников.

## Запуск из исходников

Понадобится Docker Compose v2.24 или новее. Выполните команды из корня репозитория. Существующий файл `.env` сохранится.

```sh
test -f .env || cp server/.env.example .env
docker compose -f deploy/docker-compose.yml up --build --wait
docker compose -f deploy/docker-compose.yml ps
```

Интерфейс откроется на [http://127.0.0.1:8080](http://127.0.0.1:8080). По умолчанию используется встроенная SQLite: база и вложения сохраняются в томе `garage`. Для продакшена можно подключить PostgreSQL 17 через переменную `DATABASE_URL=postgres://...` (локальный пример — `docker compose -f deploy/docker-compose.yml -f deploy/compose.postgres.yaml up -d`, миграция данных из SQLite — `checkin migrate-db --from <sqlite> --to "$DATABASE_URL"`). При первом запуске Docker скачает зависимости и соберёт приложение. После обновления исходников повторите `docker compose -f deploy/docker-compose.yml up --build --wait`. Команда `docker compose -f deploy/docker-compose.yml down` останавливает приложение и сохраняет том.

Для входа через Telegram настройте бота и веб-вход в BotFather, заполните `.env` и опубликуйте приложение по HTTPS через обратный прокси. Адрес перенаправления должен совпадать с зарегистрированным в BotFather. После правок примените настройки командой `docker compose -f deploy/docker-compose.yml up --wait`.

| Переменная | Назначение |
| --- | --- |
| `APP_PUBLIC_URL` | Публичный HTTPS-адрес гаража. |
| `OWNER_TELEGRAM_ID` | Числовой Telegram ID владельца и администратора. |
| `TELEGRAM_BOT_TOKEN` | Токен бота для Mini App, команд и напоминаний. |
| `TELEGRAM_OIDC_CLIENT_ID`, `TELEGRAM_OIDC_CLIENT_SECRET` | Данные веб-входа Telegram из BotFather. |
| `TELEGRAM_OIDC_REDIRECT_URL` | Публичный адрес с путём `/api/v1/auth/telegram/callback`. |
| `WHITELIST_TELEGRAM_IDS` | Telegram ID дополнительных пользователей через запятую. |
| `TZ`, `REMINDER_SEND_HOURS` | Часовой пояс и окно отправки напоминаний. |

## MCP

Откройте **Профиль → Помощники в чате**, чтобы подключить клиент и выбрать права доступа. Endpoint `/api/v1/mcp` использует Streamable HTTP. Доступны OAuth и ручные Bearer-токены. Для удалённого доступа нужен HTTPS, а при завершении TLS на прокси приложение должно получать запрос с loopback в своём сетевом пространстве. Обычная публикация порта Docker этого не обеспечивает. Для этой схемы см. [пример Caddy с общей сетью](deploy/selfhost/compose.yaml) и [контракт MCP](shared/api-contract.md#mcp-endpoints).

## Участие в проекте

Код распространяется по [AGPLv3](LICENSE). См. [сторонние материалы](THIRD_PARTY_NOTICES.md), [правила участия](CONTRIBUTING.md) и [сообщения об уязвимостях](SECURITY.md).
