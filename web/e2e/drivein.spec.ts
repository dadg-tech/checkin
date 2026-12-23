import type { Page } from "@playwright/test";
import type { SessionResponse } from "../../shared/types.ts";
import { expect, openProfile, test } from "./garage.ts";

const tribute = "https://t.me/tribute/app?startapp=test_garage";
const checkout = "/api/v1/access/subscribe";
const channel = "https://t.me/checkin_test_channel";
const poll = "/api/v1/club/poll";

test.beforeEach(async ({ page }) => {
  await page.route("https://telegram.org/**", route => route.abort());
  await page.route("**/api/v1/auth/session", async route => {
    const response = await route.fetch();
    const session: SessionResponse = await response.json();
    if (session.access) session.access.subscribe_url = tribute;
    await route.fulfill({ json: { ...session, tributeUrl: tribute } });
  });
});

async function expectNoCheckout(page: Page) {
  await expect(page.locator('a[href*="t.me/tribute"], a[href="/api/v1/access/subscribe"]')).toHaveCount(0);
  await expect(page.locator("body")).not.toContainText(/149 ₽|Tribute|оформить подписку|продлить подписку|продлите подписку/i);
}

async function enterClub(page: Page, telegramId: number) {
  await expect(await page.request.post("/api/v1/auth/dev-login", { data: { telegramId } })).toBeOK();
  await page.goto("/");
  const profile = await openProfile(page);
  await expect(profile.getByRole("link", { name: "Канал Чек-ин" })).toHaveAttribute("href", channel);
  await profile.getByRole("button", { name: "Клуб Чек-ин" }).click();
  const panel = page.getByRole("dialog", { name: "Клуб Чек-ин" });
  await expect(panel).toBeVisible();
  return panel;
}

test("клубный доступ открывает расчёт и один изменяемый голос", async ({ page }) => {
  const panel = await enterClub(page, 987654321);
  const first = panel.getByRole("button", { name: /Карта сервисов/ });
  const second = panel.getByRole("button", { name: /Сравнение цен/ });
  await expect(first).toBeEnabled();
  await expect(panel.locator('a[href*="t.me/c/"]')).toHaveCount(0);
  await expect(panel.getByRole("link", { name: "Оформить подписку" })).toHaveCount(0);
  await first.click();
  await expect(first).toHaveAttribute("aria-pressed", "true");
  await second.click();
  await expect(first).toHaveAttribute("aria-pressed", "false");
  await expect(second).toHaveAttribute("aria-pressed", "true");
  expect((await (await page.request.get(poll)).json()).selectedId).toBe("maintenance");
  await panel.getByRole("button", { name: "Бюджет поездки" }).click();
  await panel.getByLabel("Весь путь, км").fill("250");
  await panel.getByLabel("Расход, л/100 км").fill("8,5");
  await panel.getByLabel("Цена, ₽/л").fill("60");
  await panel.getByLabel("Доплаты, ₽").fill("25");
  await panel.getByLabel("Человек в поездке").fill("2");
  await expect(panel.locator("output")).toContainText("Итого 1 300 ₽");
  await expect(panel.locator("output")).toContainText("На человека ≈ 650 ₽");
  expect(await panel.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
  await panel.getByRole("button", { name: "Назад" }).click();
  await expect(page.getByRole("dialog", { name: "Профиль" })).toBeVisible();
});

test("гость видит канал, после входа доступна подписка и проверка без перезагрузки", async ({ page }) => {
  await page.goto("/");
  await expect(page.getByRole("link", { name: "Канал Чек-ин" })).toHaveAttribute("href", channel);
  await expectNoCheckout(page);
  let polls = 0;
  page.on("request", r => { if (r.url().endsWith(poll)) polls++; });
  const panel = await enterClub(page, 708310011);
  await expect(panel.getByRole("link", { name: "Оформить подписку" })).toHaveAttribute("href", checkout);
  await expect(panel.getByText(/149 ₽/)).toBeVisible();
  await expect(panel.getByText("Бюджет поездки")).toHaveCount(0);
  await expect(panel.locator('a[href*="t.me/c/"]')).toHaveCount(0);
  expect(polls).toBe(0);
  const refresh = panel.getByRole("button", { name: "Проверить доступ" });
  const path = "**/api/v1/access/recheck";
  await page.route(path, route => route.fulfill({
    status: 429, json: { error: { code: "access_refresh_limited", message: "Подождите несколько секунд." } },
  }), { times: 1 });
  await refresh.click();
  await expect(panel.getByText("Подождите несколько секунд.")).toBeVisible();
  await page.route(path, route => route.fulfill({
    status: 503, json: { error: { code: "access_unavailable" } },
  }), { times: 1 });
  await refresh.click();
  await expect(panel.getByRole("status")).toContainText("повторный платёж не нужен");
  await expect(panel.getByRole("link", { name: "Оформить подписку" })).toHaveCount(0);
  await page.route(path, async route => {
    const session = await (await route.fetch()).json();
    await route.fulfill({ json: { ...session, tributeUrl: tribute,
      access: { status: "club_member", role: "club_member", source: "channel", chatMember: true, tier: "club", checkedAt: null } } });
  });
  await page.route("**" + poll, route => route.fulfill({ json: { selectedId: null, options: [
    { id: "services", title: "Карта сервисов по отзывам клуба", votes: 1 },
  ] } }));
  await refresh.click();
  await expect(panel.getByRole("button", { name: "Бюджет поездки" })).toBeVisible();
  await expect(panel.getByRole("button", { name: /Карта сервисов/ })).toBeVisible();
  await expect(panel.locator('a[href*="t.me/c/"]')).toHaveCount(0);
});

async function miniApp(page: Page) {
  await page.addInitScript(() => {
    window.Telegram = { WebApp: { initData: "", version: "8.0", platform: "ios", colorScheme: "dark",
      ready() {}, expand() {},
      openTelegramLink(url) { document.documentElement.dataset.openedTelegram = url; },
    } };
  });
}

test("Mini App сохраняет проверку доступа, поддержку и открытый канал без оплаты", async ({ page }) => {
  await miniApp(page);
  const club = await enterClub(page, 987654322);
  await expect(club.locator('a[href*="t.me/c/"]')).toHaveCount(0);
  await expectNoCheckout(page);
  await page.context().setOffline(true);
  await expect(club.getByText("Для голосования нужен интернет.")).toBeVisible();
  await page.context().setOffline(false);
  const guest = await enterClub(page, 708310012);
  await expect(guest.getByRole("button", { name: "Проверить доступ" })).toBeVisible();
  await expectNoCheckout(page);
  await expect(guest.getByRole("link", { name: /поддержку/ })).toHaveAttribute("href", "https://t.me/checkin_test_support_bot?start=profile");
  await guest.getByRole("link", { name: /Открытый канал/ }).click();
  await expect(page.locator("html")).toHaveAttribute("data-opened-telegram", channel);
});

test("старая вкладка не ведёт гостя на оплату после выключения продаж", async ({ page, context }) => {
  // The page still offers checkout, but the local server has sales switched off.
  await context.route("https://telegram.org/**", route => route.abort());
  const club = await enterClub(page, 708310016);
  const [popup] = await Promise.all([
    context.waitForEvent("page"),
    club.getByRole("link", { name: "Оформить подписку" }).click(),
  ]);
  await expect(popup.getByRole("alert")).toContainText("Оформление подписки временно недоступно");
  await expectNoCheckout(popup);
  await popup.getByRole("button", { name: "Понятно" }).click();
  await expect(popup.locator(".access-banner")).toHaveCount(0);
  await expect(popup.getByRole("tab", { name: "Главная" })).toBeVisible();
});

test("отключённая подписка в правах гостя имеет приоритет над старой ссылкой", async ({ page }) => {
  await page.route("**/api/v1/auth/session", async route => {
    const session: SessionResponse = await (await route.fetch()).json();
    await route.fulfill({ json: { ...session, tributeUrl: tribute, access: { ...session.access, subscribe_url: "" } } });
  });
  const panel = await enterClub(page, 708310014);
  await expect(panel.getByRole("link", { name: /Открытый канал/ })).toHaveAttribute("href", channel);
  await expect(panel.locator('a[href*="t.me/tribute"], a[href="/api/v1/access/subscribe"]')).toHaveCount(0);
});

test("в Mini App после окончания подписки остаются просмотр и восстановление без оплаты", async ({ page }) => {
  await miniApp(page);
  await expect(await page.request.post("/api/v1/auth/dev-login", { data: { telegramId: 708310015 } })).toBeOK();
  await page.route("**/api/v1/auth/session", async route => {
    const session: SessionResponse = await (await route.fetch()).json();
    await route.fulfill({ json: {
      ...session, tributeUrl: tribute,
      access: { status: "read_only", role: "read_only", source: "none", read_only: true, subscribe_url: tribute, tier: "read_only", checkedAt: null },
    } satisfies SessionResponse });
  });
  await page.goto("/");
  await expect(page.locator(".access-banner")).toContainText("DADG Garage");
  await expect(page.locator(".access-banner").getByRole("button", { name: "Проверить доступ" })).toBeEnabled();
  await expectNoCheckout(page);
  const profile = await openProfile(page);
  await expectNoCheckout(page);
  await profile.getByRole("button", { name: "Клуб Чек-ин" }).click();
  const panel = page.getByRole("dialog", { name: "Клуб Чек-ин" });
  await expect(panel.getByRole("button", { name: "Проверить доступ" })).toBeEnabled();
  await expectNoCheckout(page);
});

test("карта СТО использует отзывы клуба и загружает улицы только по запросу", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  let tiles = 0;
  await page.route("https://tile.openstreetmap.org/**", route => {
    tiles++;
    return route.abort();
  });
  const panel = await enterClub(page, 987654322);
  await panel.getByRole("button", { name: "Карта СТО клуба" }).click();
  const map = panel.getByRole("group", { name: "Расположение СТО" });
  const pin = map.getByRole("button", { name: /Второй сервис/ });
  await pin.scrollIntoViewIfNeeded();
  const before = await pin.boundingBox();
  await pin.hover();
  await page.mouse.down();
  const pressed = await pin.boundingBox();
  await page.mouse.up();
  expect(pressed).toEqual(before);
  await expect(panel.getByRole("link", { name: /Маршрут/ })).toHaveAttribute("href", /55.78,49.15/);
  const search = panel.getByRole("searchbox", { name: "Найти СТО" });
  await search.fill("нет такой улицы");
  await expect(panel.getByText("По этому запросу СТО не найдены.")).toBeVisible();
  await search.fill("Примерная");
  await expect(map.getByRole("button")).toHaveCount(1);
  await search.clear();
  await expect(map.getByRole("button")).toHaveCount(2);
  expect(tiles).toBe(0);
  await panel.getByRole("button", { name: "Показать улицы" }).click();
  await expect(panel.getByText(/Карта загрузилась не полностью/)).toBeVisible();
  await panel.getByRole("button", { name: "Оставить отзыв" }).click();
  await panel.getByRole("button", { name: "4 из 5" }).click();
  await panel.getByLabel("Что запомнилось").selectOption("on_time");
  await panel.getByRole("button", { name: "Сохранить", exact: true }).click();
  await expect(panel.getByText("Отзыв сохранён")).toBeVisible();
  await expect(panel.getByText("В срок · 1")).toBeVisible();
  await panel.getByRole("button", { name: /Ваша оценка — 4/ }).click();
  expect(await panel.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
  await panel.getByRole("button", { name: "Удалить отзыв" }).click();
  await expect(panel.getByText("Отзыв удалён")).toBeVisible();
  await expect(panel.getByText("В срок · 1")).toHaveCount(0);
});

test("после отказа Telegram можно вступить в канал и повторить вход с исходными параметрами", async ({ page }) => {
  await page.route("**/api/v1/auth/session", route => route.fulfill({
    json: {
      authenticated: false, isAdmin: false, user: null, tributeUrl: tribute,
      authModes: { telegramOidc: true, telegramMiniApp: false, devBypass: false },
    } satisfies SessionResponse,
  }));
  await page.route("**/api/v1/auth/telegram/login**", route => route.fulfill({ body: "Telegram" }));
  await page.goto("/?auth=access_required&tab=journal");
  const notice = page.getByRole("alert");
  await expect(notice).toContainText("закрытый канал обновлений DADG Garage");
  await expect(notice).toContainText("149 ₽ в месяц плюс сбор Tribute");
  await expect(notice.getByRole("link", { name: "Оформить подписку" })).toHaveAttribute("href", checkout);
  await notice.getByRole("button", { name: "Проверить доступ" }).click();
  await expect(page).toHaveURL(/\/api\/v1\/auth\/telegram\/login\?tab=journal$/);
});

test("отказ Mini App отменяет устаревшую ссылку на оплату из сессии", async ({ page }) => {
  await page.addInitScript(() => {
    window.Telegram = { WebApp: { initData: "hash=signed", version: "8.0", platform: "ios",
      ready() {}, expand() {},
    } };
  });
  await page.route("**/api/v1/auth/session", route => route.fulfill({
    json: {
      authenticated: false, isAdmin: false, user: null, tributeUrl: tribute,
      authModes: { telegramOidc: false, telegramMiniApp: true, devBypass: false },
    } satisfies SessionResponse,
  }));
  await page.route("**/api/v1/auth/telegram/miniapp", route => route.fulfill({
    status: 403, json: { error: { code: "access_required", tributeUrl: "" } },
  }));
  await page.goto("/");
  await expect(page.getByRole("alert")).toContainText("Вход по приглашению");
  await expect(page.locator('a[href*="t.me/tribute"], a[href="/api/v1/access/subscribe"]')).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Проверить доступ" })).toBeEnabled();
});

test("Mini App повторно проверяет подписанный запуск после вступления в канал", async ({ page }) => {
  await page.addInitScript(() => {
    window.Telegram = { WebApp: { initData: "hash=signed", version: "8.0", platform: "ios",
      ready() {}, expand() {},
      openTelegramLink(url) { document.documentElement.dataset.openedTelegram = url; },
    } };
  });
  await page.route("**/api/v1/auth/session", route => route.fulfill({
    json: {
      authenticated: false, isAdmin: false, user: null,
      authModes: { telegramOidc: false, telegramMiniApp: true, devBypass: false },
    } satisfies SessionResponse,
  }));
  const requests: string[] = [];
  await page.route("**/api/v1/auth/telegram/miniapp", async route => {
    requests.push(route.request().postDataJSON().initData);
    if (requests.length === 1) {
      return route.fulfill({ status: 403, json: { error: { code: "access_required", tributeUrl: tribute } } });
    }
    const response = await page.request.post("/api/v1/auth/dev-login", { data: { telegramId: 987654322 } });
    return route.fulfill({ response });
  });
  await page.goto("/");
  await expect(page.getByRole("alert")).toContainText("DADG Garage");
  await expectNoCheckout(page);
  await expect(page.getByRole("link", { name: /поддержку/ })).toHaveAttribute("href", "https://t.me/checkin_test_support_bot?start=login");
  await page.getByRole("button", { name: "Проверить доступ" }).click();
  await expect(page.getByRole("tab", { name: "Главная" })).toBeVisible();
  expect(requests).toEqual(["hash=signed", "hash=signed"]);
});

test("режим просмотра сохраняет все машины и экспорт, проверка подписки возвращает запись", async ({ page, isMobile }) => {
  await expect(await page.request.post("/api/v1/auth/dev-login", { data: { telegramId: 987654323 } })).toBeOK();
  await expect(await page.request.post("/api/v1/cars", { data: { name: "Второй автомобиль" } })).toBeOK();
  const session: SessionResponse = await (await page.request.get("/api/v1/auth/session")).json();
  let expired = true;
  const cars = () => session.cars!.map(car => ({ ...car, writesAllowed: !expired }));
  // Recheck already returned current permissions. A failed background request must not freeze the garage.
  await page.route("**/api/v1/cars", route => expired
    ? route.fulfill({ json: { cars: cars() } }) : route.abort());
  const subscription = (): SessionResponse => ({
    ...session, cars: cars(), authModes: { ...session.authModes, invitations: true },
    user: { ...session.user!, carLimit: expired ? 0 : 5 },
    access: expired
      ? { status: "read_only", role: "read_only", source: "none", read_only: true, subscribe_url: tribute, tier: "read_only", checkedAt: null }
      : { status: "club_member", role: "club_member", source: "channel", read_only: false, subscribe_url: tribute, tier: "club", checkedAt: null },
  });
  await page.route("**/api/v1/auth/session", route => route.fulfill({ json: subscription() }));
  await page.route("**/api/v1/access/recheck", async route => {
    expired = false;
    await route.fulfill({ json: subscription() });
  });
  await page.goto("/");
  await expect(page.getByRole("link", { name: "Продлить подписку" })).toHaveAttribute("href", checkout);
  await expect(page.locator(".access-banner")).toContainText("DADG Garage");
  await expect(page.locator(".access-banner")).toContainText("149 ₽ в месяц плюс сбор Tribute");
  const add = page.getByRole("button", { name: "Добавить расход", exact: true });
  await expect(add).toBeDisabled();
  await page.getByRole("button", { name: /История пробега/ }).click();
  const readings = page.getByRole("dialog", { name: "Автомобиль" });
  await expect(readings.getByLabel("Текущий пробег в километрах")).toBeDisabled();
  await readings.getByRole("button", { name: "Готово" }).click();
  const switcher = page.getByLabel("Выбрать машину");
  await expect(switcher.locator("option")).toHaveCount(session.cars!.length);
  await switcher.selectOption({ label: "Второй автомобиль" });
  const profile = await openProfile(page);
  await expect(profile.getByRole("button", { name: "Архивировать «Второй автомобиль»" })).toBeDisabled();
  await expect(profile.getByRole("region", { name: "Пригласить друга" })).toHaveCount(0);
  await profile.getByRole("button", { name: "Готово" }).click();
  const openSettings = isMobile
    ? page.getByRole("button", { name: "Настройки гаража" })
    : page.locator(".sidebar-car-btn");
  await openSettings.click();
  const settings = page.getByRole("dialog", { name: "Автомобиль" });
  await expect(settings.getByRole("link", { name: /Скачать расходы таблицей/ })).toHaveAttribute("href", /\/expenses\/csv\/export$/);
  await settings.getByRole("button", { name: "Для продвинутых" }).click();
  await expect(settings.getByRole("button", { name: /Загрузить расходы из таблицы/ })).toBeDisabled();
  await settings.getByRole("button", { name: "Готово" }).click();
  await page.getByRole("tab", { name: "Сервис", exact: true }).click();
  await expect(page.getByRole("button", { name: "Добавить · Регламент ТО" })).toBeDisabled();
  await page.getByRole("group", { name: "Разделы сервиса" }).getByRole("button", { name: "Проблемы", exact: true }).click();
  await expect(page.getByRole("button", { name: "+ Проблема" })).toBeDisabled();
  await page.getByRole("group", { name: "Разделы сервиса" }).getByRole("button", { name: "История", exact: true }).click();
  await page.getByRole("button", { name: /^Сервисная книжка/ }).click();
  const popup = page.waitForEvent("popup");
  await page.getByRole("button", { name: "Паспорт для покупателя" }).click();
  const preview = await popup;
  await preview.evaluate(() => { window.print = () => { document.documentElement.dataset.print = "yes"; }; });
  await preview.getByRole("button", { name: "Сохранить в PDF" }).click();
  await expect(preview.locator("html")).toHaveAttribute("data-print", "yes");
  await preview.close();
  await page.getByRole("button", { name: "Назад к Сервису" }).click();
  await page.getByRole("button", { name: "Проверить доступ" }).click();
  await expect(page.getByRole("link", { name: "Продлить подписку" })).toHaveCount(0);
  await expect(add).toBeEnabled();
  await page.getByRole("group", { name: "Разделы сервиса" }).getByRole("button", { name: "План", exact: true }).click();
  await expect(page.getByRole("button", { name: "Добавить · Регламент ТО" })).toBeEnabled();
  await page.route("**/api/v1/invites", route => route.fulfill({ json: { quota: 2, remaining: 0 } }));
  const renewed = await openProfile(page);
  await expect(renewed.getByText(/из 5 активных/)).toBeVisible();
  await expect(renewed.getByRole("region", { name: "Пригласить друга" })).toContainText("Осталось приглашений: 0 из 2");
});
