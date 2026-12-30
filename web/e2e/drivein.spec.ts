import type { Page } from "@playwright/test";
import type { SessionResponse } from "../../shared/types.ts";
import { closeProfile, expect, getActiveCar, openCarTab, openProfile, openServiceSection, test } from "./garage.ts";

const tribute = "https://t.me/tribute/app?startapp=test_garage";
const checkout = "/api/v1/access/subscribe";
const channel = "https://t.me/checkin_test_channel";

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

for (const communityUrl of [channel, undefined]) {
  test(`ссылка на канал Check-in ${communityUrl ? "настроена" : "не настроена"}`, async ({ page }) => {
    const info = page.waitForResponse("**/api/v1/info");
    await page.route("**/api/v1/info", route => route.fulfill({ json: { version: "test", communityUrl } }));
    await page.goto("/");
    await info;

    const link = page.getByRole("link", { name: "Канал Check-in", exact: true });
    if (communityUrl) await expect(link).toHaveAttribute("href", communityUrl);
    else await expect(link).toHaveCount(0);
    await expectNoCheckout(page);

    const telegramId = communityUrl ? 708310031 : 708310032;
    await expect(await page.request.post("/api/v1/auth/dev-login", { data: { telegramId } })).toBeOK();
    const { path } = await getActiveCar(page.request);
    await expect(await page.request.put(path + "/onboarding", { data: { name: "BMW 320Li", odometerKm: 84000 } })).toBeOK();
    await page.route("**/api/v1/auth/session", async route => {
      const session: SessionResponse = await (await route.fetch()).json();
      await route.fulfill({ json: { ...session, features: { bmw: true, club: true, pilot: false } } });
    });
    await page.reload();
    await openCarTab(page);
    await expect(page.locator(".ownership-entry")).toBeVisible();
    await expect(page.getByRole("button", { name: "BMW Club", exact: true })).toHaveCount(0);

    const profile = await openProfile(page);
    await expect(profile.getByRole("region", { name: "Аккаунт и помощь" })).toBeVisible();
    const profileLink = profile.getByRole("link", { name: "Канал Check-in", exact: true });
    if (communityUrl) await expect(profileLink).toHaveAttribute("href", communityUrl);
    else await expect(profileLink).toHaveCount(0);

    await profile.getByRole("button", { name: "Закрыть", exact: true }).click();
    await expect(profile).toBeHidden();
    await expect(page.getByRole("button", { name: "Вход и сессии", exact: true })).toBeVisible();
    const settingsLink = link.and(page.locator(".settings-group a"));
    if (communityUrl) await expect(settingsLink).toHaveAttribute("href", communityUrl);
    else await expect(settingsLink).toHaveCount(0);
  });
}

async function miniApp(page: Page) {
  await page.addInitScript(() => {
    window.Telegram = { WebApp: { initData: "", version: "8.0", platform: "ios", colorScheme: "dark",
      ready() {}, expand() {},
      openTelegramLink(url) { document.documentElement.dataset.openedTelegram = url; },
    } };
  });
}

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
  await expect(page.locator(".access-banner")).toContainText("проверьте подписку или приглашение");
  await expect(page.locator(".access-banner").getByRole("button", { name: "Проверить доступ" })).toBeEnabled();
  await expectNoCheckout(page);
  await openProfile(page);
  await expectNoCheckout(page);
});

test("после отказа Telegram можно повторить вход с исходными параметрами", async ({ page }) => {
  await page.route("**/api/v1/auth/session", route => route.fulfill({
    json: {
      authenticated: false, isAdmin: false, user: null, tributeUrl: tribute,
      authModes: { telegramOidc: true, telegramMiniApp: false, devBypass: false },
    } satisfies SessionResponse,
  }));
  await page.route("**/api/v1/auth/telegram/login**", route => route.fulfill({ body: "Telegram" }));
  await page.goto("/?auth=access_required&tab=journal");
  const notice = page.getByRole("alert");
  await expect(notice).toContainText("Войдите по приглашению или оформите подписку через Tribute");
  await expect(notice).toContainText("149 ₽ в месяц плюс сбор Tribute");
  await expect(notice.getByRole("link", { name: "Оформить подписку" })).toHaveAttribute("href", checkout);
  await notice.getByRole("button", { name: "Проверить доступ" }).click();
  await expect(page).toHaveURL(url => url.pathname === "/api/v1/auth/telegram/login"
    && url.searchParams.get("tab") === "journal"
    && url.searchParams.get("return_to") === "/"
    && !url.searchParams.has("auth"));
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

test("Mini App повторно проверяет подписанный запуск", async ({ page }) => {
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
  await expect(page.getByRole("alert")).toContainText("Если подписка уже есть, проверьте доступ");
  await expectNoCheckout(page);
  await expect(page.getByRole("link", { name: /поддержку/ })).toHaveAttribute("href", "https://t.me/checkin_test_support_bot?start=login");
  await page.getByRole("button", { name: "Проверить доступ" }).click();
  await expect(page.getByRole("tab", { name: "Авто" })).toBeVisible();
  expect(requests).toEqual(["hash=signed", "hash=signed"]);
});

test("режим просмотра сохраняет все машины и экспорт, проверка подписки возвращает запись", async ({ page }) => {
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
  await expect(page.locator(".access-banner")).toContainText("проверьте подписку или приглашение");
  await expect(page.locator(".access-banner")).toContainText("149 ₽ в месяц плюс сбор Tribute");
  const add = page.getByRole("button", { name: "Новый расход", exact: true });
  await page.getByRole("tab", { name: "Расходы", exact: true }).click();
  await expect(add).toHaveCount(0);
  await page.getByRole("tab", { name: "Авто", exact: true }).click();
  await page.getByRole("button", { name: /^Пробег/ }).click();
  const readings = page.getByRole("dialog", { name: "Автомобиль" });
  await expect(readings.getByLabel("Текущий пробег в километрах")).toBeDisabled();
  await readings.getByRole("button", { name: page.viewportSize()!.width < 768 ? "Закрыть без сохранения" : "Готово" }).click();
  await page.getByRole("tab", { name: "Ещё", exact: true }).click();
  await page.getByRole("button", { name: /^Мои авто/ }).click();
  const picker = page.getByRole("dialog", { name: "Автомобили", exact: true });
  for (const car of session.cars!) await expect(picker.getByRole("button").filter({ hasText: car.name })).toBeVisible();
  await picker.getByRole("button", { name: /^Второй автомобиль/ }).click();
  await expect(page.getByRole("heading", { name: "Второй автомобиль", exact: true })).toBeVisible();
  const garage = await openProfile(page, "garage");
  const secondCar = garage.getByRole("listitem").filter({ hasText: "Второй автомобиль" });
  await expect(secondCar.getByText("Только просмотр", { exact: true })).toBeVisible();
  await expect(secondCar.getByRole("button", { name: "Архивировать «Второй автомобиль»" })).toHaveCount(0);
  await page.keyboard.press("Escape");
  await expect(picker).toBeVisible();
  await expect(picker.getByRole("button", { name: /^Добавление и архив машин/ })).toBeFocused();
  await picker.getByRole("button", { name: "Закрыть", exact: true }).click();
  await expect(picker).toBeHidden();
  const invite = await openProfile(page, "invite");
  await expect(invite.getByText(/Приглашения в приложение недоступны/)).toBeVisible();
  await expect(invite.getByRole("button", { name: /^Отправить ссылку/ })).toBeVisible();
  await expect(invite.getByLabel("Роль по приглашению")).toHaveCount(0);
  await expect(invite.getByRole("region", { name: "Пригласить друга" })).toHaveCount(0);
  await closeProfile(page);
  await page.getByRole("button", { name: "Профиль и настройки", exact: true }).click();
  await page.getByRole("button", { name: /^Экспорт/ }).click();
  const settings = page.getByRole("dialog", { name: "Экспорт", exact: true });
  await expect(settings.getByRole("link", { name: /Скачать расходы таблицей/ })).toHaveAttribute("href", /\/expenses\/csv\/export$/);
  await expect(settings.getByRole("button", { name: /Загрузить расходы из таблицы/ })).toHaveCount(0);
  await closeProfile(page);
  await openServiceSection(page);
  const addService = page.getByRole("button", { name: "Добавить · Регламент ТО" });
  const addIssue = page.getByRole("button", { name: "+ Проблема" });
  const serviceSections = page.getByRole("group", { name: "Разделы сервиса" });
  await expect(addService).toHaveCount(0);
  await serviceSections.getByRole("button", { name: "Проблемы", exact: true }).click();
  await expect(addIssue).toHaveCount(0);
  await serviceSections.getByRole("button", { name: "История", exact: true }).click();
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
  await page.getByRole("tab", { name: "Расходы", exact: true }).click();
  await expect(add).toBeEnabled();
  await openServiceSection(page);
  await serviceSections.getByRole("button", { name: /^(Регламент ТО|План)$/ }).click();
  await expect(addService).toBeEnabled();
  await page.getByRole("button", { name: "Назад", exact: true }).click();
  await page.route("**/api/v1/invites", route => route.fulfill({ json: { quota: 2, remaining: 0 } }));
  const renewed = await openProfile(page, "garage");
  await expect(renewed.getByText(/из 5 активных/)).toBeVisible();
  const invitations = await openProfile(page, "invite");
  await expect(invitations.getByRole("region", { name: "Пригласить друга" })).toContainText("Осталось приглашений: 0 из 2");
});


test("unavailable checkout can recheck access and report the result without reopening payment", async ({ page }) => {
  await expect(await page.request.post("/api/v1/auth/dev-login", { data: { telegramId: 987654325 } })).toBeOK();
  await page.route("**/api/v1/access/recheck", route => route.fulfill({
    status: 503, json: { error: { code: "access_unavailable", message: "Unavailable" } },
  }));
  await page.goto("/?auth=access_unavailable");
  const banner = page.locator(".access-banner");
  await expect(banner).toContainText("Оформление подписки временно недоступно");
  await banner.getByRole("button", { name: "Проверить доступ" }).click();
  await expect(banner.getByRole("status")).toContainText(/Не удалось проверить/);
  await expect(banner.getByRole("button", { name: "Проверить доступ" })).toBeEnabled();
  await expect(banner.getByRole("link")).toHaveCount(0);
  await banner.getByRole("button", { name: "Понятно" }).click();
  await expect(banner).toBeHidden();
});

test("startup session failure presents one retry and recovers to sign-in", async ({ page }) => {
  await page.route("**/api/v1/auth/session", route => route.fulfill({
    status: 503, json: { error: { code: "unavailable", message: "Unavailable" } },
  }), { times: 1 });
  await page.goto("/");
  await expect(page.getByText(/Не удалось связаться с сервером гаража/)).toBeVisible();
  await expect(page.getByRole("button", { name: "Обновить", exact: true })).toHaveCount(0);
  await expect(page.getByRole("link", { name: /поддержку/ })).toBeVisible();
  await page.getByRole("button", { name: "Повторить", exact: true }).click();
  await expect(page.getByRole("button", { name: "Открыть демогараж" })).toBeVisible();
});


test("the English access gate shows the Tribute price and fee in English", async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem("checkin.language", "en"));
  await page.route("**/api/v1/auth/session", route => route.fulfill({
    json: {
      authenticated: false, isAdmin: false, user: null, tributeUrl: tribute,
      authModes: { telegramOidc: true, telegramMiniApp: false, devBypass: false },
    } satisfies SessionResponse,
  }));
  await page.goto("/?auth=access_required");
  const notice = page.getByRole("alert");
  await expect(notice).toContainText(/RUB\s*149 per month plus any applicable Tribute fee/);
  await expect(notice.getByRole("link", { name: "Subscribe" })).toHaveAttribute("href", checkout);
});
