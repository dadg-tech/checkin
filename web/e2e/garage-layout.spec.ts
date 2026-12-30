import { expect, getActiveCar, test, withGarageServer } from "./garage.ts";

test("светлая тема открывается по умолчанию, выбор темы сохраняется", async ({ page }) => {
  await page.route("https://telegram.org/**", (route) => route.abort());
  await page.emulateMedia({ colorScheme: "light" });
  await expect(await page.request.post("/api/v1/auth/dev-login", { data: { telegramId: 739321003 } })).toBeOK();
  const { path } = await getActiveCar(page.request);
  await expect(await page.request.put(`${path}/onboarding`, {
    data: { name: "BMW 320Li", odometerKm: 42100 },
  })).toBeOK();
  await page.goto("/");
  const root = page.locator("html");
  const avatar = page.getByRole("button", { name: "Профиль и настройки", exact: true });
  await expect(page.locator(".auto-id")).toContainText("BMW 320Li");
  await expect(root).toHaveAttribute("data-theme", "light");
  await avatar.click();
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Настройки");
  await expect(page.locator(".theme-toggle, .workspace-theme")).toHaveCount(1);
  await page.locator(".theme-toggle").click();
  await expect(page.getByRole("menuitemradio", { name: "Система" })).toBeVisible();
  await page.locator(".appearance").getByRole("menuitemradio", { name: "Тёмная" }).click();
  await expect(root).toHaveAttribute("data-theme", "dark");
  await page.reload();
  await expect(avatar).toBeVisible();
  await expect(root).toHaveAttribute("data-theme", "dark");
  await avatar.click();
  await page.locator(".theme-toggle").click();
  await page.locator(".appearance").getByRole("menuitemradio", { name: "Светлая" }).click();
  await expect(root).toHaveAttribute("data-theme", "light");
});

const familyTest = test.extend<{}, { garage: { baseURL: string } }>({
  garage: [
    async ({}, use, info) => {
      const port = Number(process.env.CHECKIN_E2E_BASE_PORT ?? 16739) + info.workerIndex;
      await withGarageServer(port, "admin", use);
    },
    { scope: "worker" },
  ],
});

familyTest("shared car settings explain owner access, vehicle currency and offline use", async ({ page }) => {
  await page.route("https://telegram.org/**", route => route.abort());
  const width = page.viewportSize()!.width;
  const login = (telegramId: number) => page.request.post("/api/v1/auth/dev-login", { data: { telegramId } });
  await expect(await login(987654321)).toBeOK();
  const { car, path } = await getActiveCar(page.request);
  const invite = await page.request.post(path + "/family/invites", {
    headers: { "Idempotency-Key": "settings-family-" + car.id },
  });
  await expect(invite).toBeOK();
  const { url } = await invite.json();
  await expect(await login(987654322)).toBeOK();
  await expect(await page.request.post("/api/v1/family/redeem", { data: { code: url } })).toBeOK();
  await page.goto("/?car=" + car.id);
  await page.locator("#tab-more").click();
  await page.locator(".more-grid").getByRole("button", { name: /^Настройки/ }).click();
  const shortcuts = page.getByRole("button", { name: /^Команды iOS/ });
  await expect(shortcuts).toContainText("Только владелец");
  await shortcuts.click();
  const dialog = page.getByRole("dialog");
  await expect(dialog).toContainText("подключает владелец машины");
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  await page.getByRole("button", { name: /^Регион и единицы/ }).click();
  await expect(dialog).toContainText("Валюта выбранной машины · " + (car.currency ?? "RUB"));
  await expect(dialog.getByRole("combobox", { name: "Даты и числа" })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  await page.getByRole("button", { name: "Установка и офлайн-режим" }).click();
  await expect(dialog).toContainText("Для запуска гаража сейчас нужен интернет");
  await expect(dialog).toContainText("В открытом гараже можно без сети сохранить");
  if (width >= 768) await expect(dialog).toContainText("В этом браузере установка сейчас недоступна");
});
