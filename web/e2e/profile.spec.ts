import { closeProfile, expect, installTelegramBackButton, isMobileGarage, openProfile, openServiceSection, openSettings, test } from "./garage.ts";

test.beforeEach(async ({ page }) => {
  await page.route("https://telegram.org/**", (route) => route.abort());
});

test("family code and submit stay together above the phone keyboard", async ({ page }) => {
  test.skip(page.viewportSize()!.width >= 768, "Mobile keyboard");
  await expect(await page.request.post("/api/v1/auth/dev-login", { data: { telegramId: 743210091 } })).toBeOK();
  await page.goto("/");
  const family = await openProfile(page, "family");
  await expect(family.getByRole("status")).toContainText("Для приглашений на сервере нужно настроить Telegram-бота.");
  await expect(family.getByLabel("Машина для приглашения")).toHaveCount(0);
  await expect(family.getByLabel("Роль по приглашению")).toHaveCount(0);
  await expect(family.getByRole("button", { name: "Ссылка для семьи" })).toHaveCount(0);
  const form = family.getByRole("form", { name: "Принять приглашение" });
  await form.getByRole("textbox").fill("sample");
  const height = Math.min(480, page.viewportSize()!.height - 200);
  await page.evaluate((height) => {
    const viewport = window.visualViewport!;
    Object.defineProperty(viewport, "height", { value: height, configurable: true });
    viewport.dispatchEvent(new Event("resize"));
  }, height);
  await expect(page.locator("html")).toHaveAttribute("data-keyboard-open", "true");
  await expect.poll(() => form.evaluate(el => el.getBoundingClientRect().bottom)).toBeLessThanOrEqual(height);
  await expect(form.getByRole("button", { name: "Принять" })).toBeEnabled();
  await form.getByRole("button", { name: "Очистить поле приглашения" }).tap();
  await expect(form.getByRole("textbox")).toBeFocused();
  await expect(form.getByRole("textbox")).toHaveValue("");
  await expect(form.getByRole("button", { name: "Принять" })).toBeDisabled();
  await page.keyboard.type("replacement");
  await expect(form.getByRole("textbox")).toHaveValue("replacement");
  await expect(form.getByRole("button", { name: "Принять" })).toBeEnabled();
});

test("профиль сохраняет настройки аккаунта, показывает ошибку и возвращает фокус", async ({ page }) => {
  const displayName = "Александра Воронцова";
  const login = await page.request.post("/api/v1/auth/dev-login", { data: { telegramId: 743210001, displayName } });
  await expect(login).toBeOK();
  await page.goto("/");
  const wide = (page.viewportSize()?.width ?? 0) >= 768;
  await expect(page.locator(".app-viewport")).toHaveAttribute("data-layout", wide ? "wide" : "compact");
  if (wide) {
    await expect(page.getByRole("tablist", { name: "Разделы гаража" })).toHaveAttribute("aria-orientation", "vertical");
  }
  if (wide) await expect(page.locator(".rail-profile")).toContainText("А");
  else await expect(page.locator(".mobile-scroll .avatar, .garage-bar, .mobile-scroll [data-route-opener=search]")).toHaveCount(0);
  await openSettings(page);
  const profile = page.getByRole("dialog", { name: "Напоминания", exact: true });
  const reminders = page.getByRole("button", { name: /^Напоминания(?: |$)/ });
  const security = page.getByRole("dialog", { name: "Вход и сессии", exact: true });
  await expect(page.getByRole("heading", { name: "Настройки" })).toBeVisible();
  const groups = page.locator(".settings-groups");
  await expect(groups.getByRole("heading", { level: 2 })).toHaveText(["Приложение", "Подключения", "Данные", "Вход"]);
  await expect(groups.getByRole("button", { name: "Поделиться приложением" })).toBeVisible();
  await expect(groups.getByRole("button", { name: /^Перенос данных/ })).toBeVisible();
  await expect(groups.getByRole("button", { name: /^(Резервная копия|Экспорт|Напоминания)/ })).toHaveCount(0);
  await expect(page.getByRole("button", { name: /^Приложения и помощники/ })).toBeVisible();
  await page.getByRole("button", { name: "Вход и сессии", exact: true }).press("Enter");
  await expect(security).toBeFocused();
  await expect(security).toContainText(displayName);
  await expect(security).toContainText("Telegram ID 743210001");
  await expect(security).toContainText("По приглашению");
  expect(await security.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
  const invitation = await openProfile(page, "invite");
  await expect(invitation.getByText(/Приглашения в приложение недоступны/)).toBeVisible();
  await expect(invitation.getByRole("button", { name: "Создать приглашение" })).toHaveCount(0);
  const garage = await openProfile(page, "garage");
  await expect(garage.getByRole("region", { name: "Машины в гараже" })).toBeVisible();
  await closeProfile(page);
  await expect(page.getByRole("tabpanel", { name: "Авто", exact: true })).toBeVisible();
  await page.getByRole("tab", { name: "Ещё", exact: true }).click();
  await reminders.press("Enter");
  await expect(profile).toBeFocused();
  expect(await profile.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);

  const soon = profile.getByRole("switch", { name: "Ближайшие сроки" });
  const overdue = profile.getByRole("switch", { name: "Просроченные дела" });
  const missedFuel = profile.getByRole("switch", { name: "Пропущенные заправки" });
  const monthly = profile.getByRole("switch", { name: "Ежемесячный отчёт" });
  await expect(soon).toBeChecked();
  await expect(overdue).toBeChecked();
  await expect(missedFuel).toBeChecked();
  await expect(monthly).not.toBeChecked();
  await page.route("**/api/v1/settings/notifications", (route) => route.fulfill({
    status: 503, json: { error: { code: "unavailable", message: "Unavailable" } },
  }), { times: 1 });
  await soon.press("Space");
  await expect(profile.getByRole("alert")).toContainText("Сервер временно не отвечает");
  await expect(soon).toBeChecked();
  await expect(soon).toBeFocused();

  const saved = page.waitForResponse("**/api/v1/settings/notifications");
  await soon.press("Space");
  expect((await saved).status()).toBe(200);
  await expect(soon).not.toBeChecked();
  await expect(overdue).toBeChecked();
  await expect(profile.getByRole("alert")).toHaveCount(0);
  await monthly.press("Space");
  await expect(monthly).toBeChecked();
  await expect(missedFuel).toBeChecked();
  await missedFuel.press("Space");
  await expect(missedFuel).not.toBeChecked();
  await page.keyboard.press("Escape");
  await expect(reminders).toBeFocused();
  await page.getByRole("tab", { name: "Авто", exact: true }).click();
  await expect(page.locator(".auto-head")).toBeVisible();
  await opener.press("Enter");
  await expect(groups).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(opener).toBeVisible();
  await expect(opener).toBeFocused();
  await page.reload();
  await openProfile(page, "reminders");
  await expect(monthly).toBeChecked();
  await expect(missedFuel).not.toBeChecked();
  await expect(soon).not.toBeChecked();
  await expect(overdue).toBeChecked();
  const disabled = page.waitForResponse("**/api/v1/settings/notifications");
  await overdue.click();
  expect((await disabled).status()).toBe(200);
  await expect(overdue).not.toBeChecked();
  await closeProfile(page);
  await expect(page.getByRole("tabpanel", { name: "Авто", exact: true })).toBeVisible();
  await openServiceSection(page);
  await expect(page.getByText(/Напоминания о сроках выключены/)).toBeVisible();
  await page.getByRole("button", { name: "Назад", exact: true }).click();
  await openProfile(page, "security");
  await security.getByRole("button", { name: "Выйти", exact: true }).click();
  await page.getByRole("button", { name: "Открыть демогараж" }).click();
  await openProfile(page, "security");
  await expect(security).not.toContainText(displayName);
  await openProfile(page, "reminders");
  await expect(soon).toBeChecked();
  await expect(overdue).toBeChecked();
  await expect(missedFuel).toBeChecked();
  await expect(monthly).not.toBeChecked();
});

test("settings hide unconfigured connections and give an administrator receipt email setup steps", async ({ page }) => {
  const telegramId = 743219000 + page.viewportSize()!.width;
  await expect(await page.request.post("/api/v1/auth/dev-login", { data: { telegramId } })).toBeOK();
  let isAdmin = false;
  await page.route("**/api/v1/auth/session", async route => {
    const response = await route.fetch();
    await route.fulfill({ response, json: { ...await response.json(), isAdmin, botUsername: "" } });
  });
  await page.route("**/api/v1/cars/*/inbound-email", route => route.fulfill({
    json: { available: false, address: "", pendingDrafts: [], lastReceivedAt: null },
  }));
  await page.goto("/");
  const loaded = page.waitForResponse("**/api/v1/cars/*/inbound-email");
  await openSettings(page);
  await loaded;
  const groups = page.locator(".settings-groups");
  await expect(groups.getByRole("button", { name: /^Календарь/ })).toBeVisible();
  await expect(groups.getByRole("button", { name: /^(Почта для чеков|Telegram-бот)/ })).toHaveCount(0);
  isAdmin = true;
  await page.reload();
  const sheet = await openProfile(page, "mail");
  await expect(sheet).toContainText("INBOUND_EMAIL_DOMAIN");
  await expect(sheet).toContainText("INBOUND_EMAIL_WEBHOOK_SECRET");
  await expect(sheet).toContainText("/api/v1/hooks/inbound-email");
});

test("в Mini App без сети переключатели недоступны, кнопка Telegram возвращает в гараж", async ({ page }) => {
  await installTelegramBackButton(page);
  await expect(await page.request.post("/api/v1/auth/dev-login", {
    data: { telegramId: 743210003, displayName: "Александр Константинопольский" },
  })).toBeOK();
  await page.goto("/");
  await page.getByRole("tab", { name: "Ещё", exact: true }).click();
  await page.getByRole("button", { name: /^Напоминания(?: |$)/ }).press("Enter");
  const profile = page.getByRole("dialog", { name: "Напоминания", exact: true });
  const soon = profile.getByRole("switch", { name: "Ближайшие сроки" });
  await expect(soon).toBeChecked();
  await page.context().setOffline(true);
  await expect(soon).toBeDisabled();
  await expect(profile.getByRole("switch", { name: "Пропущенные заправки" })).toBeDisabled();
  await expect(profile.getByText("Для изменения настроек нужен интернет.")).toBeVisible();
  await page.context().setOffline(false);
  await expect(soon).toBeEnabled();
  expect(await page.evaluate(() => window.Telegram?.WebApp?.BackButton?.isVisible)).toBe(true);
  const telegramBack = () => page.evaluate(() => window.dispatchEvent(new Event("telegram-back")));
  await telegramBack();
  await expect(profile).toBeHidden();
  await expect(page.getByRole("tab", { name: "Ещё", exact: true })).toHaveAttribute("aria-selected", "true");
  await page.getByRole("tab", { name: "Авто", exact: true }).click();
  await openSettings(page);
  await expect(page.getByRole("heading", { name: "Настройки" })).toBeVisible();
  await telegramBack();
  const origin = await isMobileGarage(page) ? "Ещё" : "Авто";
  await expect(page.getByRole("tab", { name: origin, exact: true })).toHaveAttribute("aria-selected", "true");
  await page.getByRole("tab", { name: "Авто", exact: true }).click();
  await expect(page.getByRole("button", { name: "Создать запись", exact: true })).toBeEnabled();
});

test("выход на всех устройствах завершает обе сессии", async ({ page, request }) => {
  const data = { telegramId: 743211183 };
  for (const device of [page.request, request]) {
    await expect(await device.post("/api/v1/auth/dev-login", { data })).toBeOK();
    expect(await (await device.get("/api/v1/auth/session")).json()).toMatchObject({ authenticated: true });
  }
  await page.goto("/");
  await openProfile(page);
  await page.getByRole("button", { name: "Выйти на всех устройствах" }).click();
  await expect(page.getByRole("alert")).toContainText("на этом и всех остальных устройствах");
  await page.getByRole("button", { name: "Отменить выход" }).click();
  for (const device of [page.request, request]) {
    expect(await (await device.get("/api/v1/auth/session")).json()).toMatchObject({ authenticated: true });
  }
  await page.getByRole("button", { name: "Выйти на всех устройствах" }).click();
  await expect(page.getByRole("alert")).toContainText("на этом и всех остальных устройствах");
  await page.getByRole("button", { name: "Завершить все сеансы" }).click();
  await expect(page.getByRole("button", { name: "Открыть демогараж" })).toBeVisible();
  for (const device of [page.request, request]) {
    expect(await (await device.get("/api/v1/auth/session")).json()).toMatchObject({ authenticated: false });
  }
});

test("a subscription exposes its personal end date and removes it after status refresh", async ({ page }) => {
  const telegramId = 743215000 + page.viewportSize()!.width;
  await expect(await page.request.post("/api/v1/auth/dev-login", { data: { telegramId } })).toBeOK();
  await page.route("**/api/v1/auth/session", async route => {
    const response = await route.fetch();
    await route.fulfill({ response, json: { ...await response.json(), billingEnabled: true } });
  });
  let active = true;
  await page.route("**/api/v1/billing", route => route.fulfill({
    json: { linked: true, premiumUntil: active ? "2099-06-16T14:00:00Z" : undefined },
  }));
  await page.goto("/");
  const profile = await openProfile(page, "subscription");
  await expect(profile).toHaveAccessibleName("Подписка");
  const status = profile.getByRole("region", { name: "DADG Pay" }).getByRole("status");
  await expect(status).toHaveText(/активен до .*2099/);
  active = false;
  await profile.getByRole("button", { name: "Проверить цены и доступ Pro" }).click();
  await expect(status).toHaveText("Check-in Pro");
});


test("subscription status checks can be retried without starting a checkout", async ({ page }) => {
  await expect(await page.request.post("/api/v1/auth/dev-login", { data: { telegramId: 743211194 } })).toBeOK();
  await page.route("**/api/v1/auth/session", async route => {
    const response = await route.fetch();
    await route.fulfill({ response, json: { ...await response.json(), billingEnabled: true } });
  });
  let available = false;
  const calls: string[] = [];
  await page.route("**/api/v1/billing", route => {
    calls.push(route.request().method());
    return available ? route.fulfill({ json: { linked: true } }) : route.fulfill({
      status: 503, json: { error: { code: "unavailable", message: "Unavailable" } },
    });
  });
  await page.goto("/");
  const profile = await openProfile(page, "subscription");
  const billing = profile.getByRole("region", { name: "DADG Pay" });
  await expect(billing.getByText("Статус подписки неизвестен")).toBeVisible();
  await expect(billing.getByText("Не удалось проверить подписку.")).toBeVisible();
  available = true;
  await billing.getByRole("button", { name: "Повторить" }).click();
  await expect(billing.getByText("Check-in Pro", { exact: true })).toBeVisible();
  expect(calls).toEqual(["GET", "GET"]);
});

test("calendar reauthentication without a sign-in method offers recovery", async ({ page }) => {
  await expect(await page.request.post("/api/v1/auth/dev-login", { data: { telegramId: 743211195 } })).toBeOK();
  await page.route("**/api/v1/auth/session", async route => {
    const response = await route.fetch();
    await route.fulfill({ response, json: { ...await response.json(), dadgLinked: false,
      authModes: { dadgId: true, localKey: false, telegramOidc: false, telegramMiniApp: false, devBypass: false },
    } });
  });
  await page.route("**/api/v1/calendar/feed", route => route.request().method() === "POST"
    ? route.fulfill({ status: 403, json: { error: { code: "reauth_required", message: "Sign in again" } } })
    : route.fulfill({ json: { active: false } }));
  await page.goto("/");
  const profile = await openProfile(page, "calendar");
  await profile.getByRole("button", { name: "Подключить календарь", exact: true }).click();
  await expect(profile.getByRole("alert")).toContainText("Войдите заново");
  await expect(profile.getByText(/Обратитесь в поддержку или к администратору сервера/)).toBeVisible();
  await expect(profile.getByRole("button", { name: "Подключить календарь", exact: true })).toBeDisabled();
});
