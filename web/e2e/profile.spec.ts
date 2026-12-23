import { expect, installTelegramBackButton, openProfile, test } from "./garage.ts";

test.beforeEach(async ({ page }) => {
  await page.route("https://telegram.org/**", (route) => route.abort());
});

test("профиль сохраняет настройки аккаунта, показывает ошибку и возвращает фокус", async ({ page }) => {
  const displayName = "Александра Воронцова";
  const login = await page.request.post("/api/v1/auth/dev-login", { data: { telegramId: 743210001, displayName } });
  await expect(login).toBeOK();
  await page.goto("/");
  const opener = page.getByRole("button", { name: "Профиль", exact: true });
  await expect(opener).toContainText("АВ");
  await opener.press("Enter");
  const profile = page.getByRole("dialog", { name: "Профиль", exact: true });
  await expect(profile).toBeFocused();
  await expect(profile).toContainText(displayName);
  await expect(profile).toContainText("Telegram ID 743210001");
  await expect(profile).toContainText("По приглашению");
  await expect(profile.getByRole("button", { name: "Для продвинутых" })).toBeVisible();
  await expect(profile.getByRole("button", { name: "Создать приглашение" })).toHaveCount(0);
  await expect(profile.getByRole("region", { name: "Машины в гараже" })).toBeVisible();
  expect(await profile.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);

  const soon = profile.getByRole("switch", { name: "Ближайшие сроки" });
  const overdue = profile.getByRole("switch", { name: "Просроченные дела" });
  const missedFuel = profile.getByRole("switch", { name: "Пропущенные заправки" });
  const monthly = profile.getByRole("switch", { name: "Ежемесячный отчёт" });
  await expect(soon).toBeChecked();
  await expect(overdue).toBeChecked();
  await expect(missedFuel).toBeChecked();
  await expect(monthly).toBeChecked();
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
  await expect(monthly).not.toBeChecked();
  await expect(missedFuel).toBeChecked();
  await missedFuel.press("Space");
  await expect(missedFuel).not.toBeChecked();
  await page.keyboard.press("Escape");
  await expect(opener).toBeFocused();
  await page.reload();
  await openProfile(page);
  await expect(monthly).not.toBeChecked();
  await expect(missedFuel).not.toBeChecked();
  await expect(soon).not.toBeChecked();
  await expect(overdue).toBeChecked();
  const disabled = page.waitForResponse("**/api/v1/settings/notifications");
  await overdue.click();
  expect((await disabled).status()).toBe(200);
  await expect(overdue).not.toBeChecked();
  await profile.getByRole("button", { name: "Готово" }).click();
  await page.getByRole("tab", { name: "Сервис", exact: true }).click();
  await expect(page.getByText(/Напоминания о сроках выключены/)).toBeVisible();
  await openProfile(page);
  await profile.getByRole("button", { name: "Выйти", exact: true }).click();
  await page.getByRole("button", { name: "Локальный вход (dev)" }).click();
  await openProfile(page);
  await expect(profile).not.toContainText(displayName);
  await expect(soon).toBeChecked();
  await expect(overdue).toBeChecked();
  await expect(missedFuel).toBeChecked();
  await expect(monthly).toBeChecked();
});

test("в Mini App без сети переключатели недоступны, кнопка Telegram возвращает в гараж", async ({ page }) => {
  await installTelegramBackButton(page);
  await expect(await page.request.post("/api/v1/auth/dev-login", {
    data: { telegramId: 743210003, displayName: "Александр Константинопольский" },
  })).toBeOK();
  await page.goto("/");
  const profile = await openProfile(page);
  const soon = profile.getByRole("switch", { name: "Ближайшие сроки" });
  await expect(soon).toBeChecked();
  await expect(profile.getByRole("button", { name: "Для продвинутых" })).toBeVisible();
  await page.context().setOffline(true);
  await expect(soon).toBeDisabled();
  await expect(profile.getByRole("switch", { name: "Пропущенные заправки" })).toBeDisabled();
  await expect(profile.getByText("Для изменения настроек нужен интернет.")).toBeVisible();
  await page.context().setOffline(false);
  await expect(soon).toBeEnabled();
  expect(await page.evaluate(() => window.Telegram?.WebApp?.BackButton?.isVisible)).toBe(true);
  await page.evaluate(() => window.dispatchEvent(new Event("telegram-back")));
  await expect(profile).toBeHidden();
  await expect(page.getByRole("button", { name: "Добавить расход" })).toBeEnabled();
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
  await expect(page.getByRole("button", { name: "Локальный вход (dev)" })).toBeVisible();
  for (const device of [page.request, request]) {
    expect(await (await device.get("/api/v1/auth/session")).json()).toMatchObject({ authenticated: false });
  }
});
