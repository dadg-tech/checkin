import { closeProfile, expect, installTelegramBackButton, openProfile, openServiceSection, test } from "./garage.ts";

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
  const opener = page.getByRole("button", { name: "Профиль и настройки", exact: true });
  await expect(opener).toContainText("А");
  await opener.press("Enter");
  const profile = page.getByRole("dialog", { name: "Напоминания", exact: true });
  const reminders = page.getByRole("button", { name: "Напоминания", exact: true });
  const security = page.getByRole("dialog", { name: "Вход и сессии", exact: true });
  await expect(page.getByRole("heading", { name: "Настройки" })).toBeVisible();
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
  await opener.press("Enter");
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
  await page.keyboard.press("Escape");
  await expect(opener).toBeVisible();
  await expect(page.getByRole("main")).toBeFocused();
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

test("в Mini App без сети переключатели недоступны, кнопка Telegram возвращает в гараж", async ({ page }) => {
  await installTelegramBackButton(page);
  await expect(await page.request.post("/api/v1/auth/dev-login", {
    data: { telegramId: 743210003, displayName: "Александр Константинопольский" },
  })).toBeOK();
  await page.goto("/");
  await page.getByRole("button", { name: "Профиль и настройки", exact: true }).press("Enter");
  await expect(page.getByRole("button", { name: /^Приложения и помощники/ })).toBeVisible();
  await page.getByRole("button", { name: "Напоминания", exact: true }).press("Enter");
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
  await expect(page.getByRole("heading", { name: "Настройки" })).toBeVisible();
  await telegramBack();
  await expect(page.getByRole("tab", { name: "Авто", exact: true })).toHaveAttribute("aria-selected", "true");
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
  await expect(page.getByRole("button", { name: "Открыть демогараж" })).toBeVisible();
  for (const device of [page.request, request]) {
    expect(await (await device.get("/api/v1/auth/session")).json()).toMatchObject({ authenticated: false });
  }
});
