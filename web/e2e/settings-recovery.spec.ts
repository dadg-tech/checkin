import { expect, openProfile, test } from "./garage.ts";

test.beforeEach(async ({ page }) => {
  await page.route("https://telegram.org/**", route => route.abort());
});

test("manual sharing selects only the public app URL after clipboard refusal", async ({ page }) => {
  await page.addInitScript(() => {
    localStorage.setItem("checkin.language", "en");
    Object.defineProperty(navigator, "share", { value: undefined });
    Object.defineProperty(navigator, "clipboard", { value: { writeText: async () => { throw new Error("Denied"); } } });
  });
  await page.goto("/?tab=overview#private");
  await page.getByRole("button", { name: "Open demo garage" }).click();
  const sheet = await openProfile(page, "invite");
  const button = sheet.getByRole("button", { name: /^Share link/ });
  await button.press("Enter");
  const field = sheet.getByRole("textbox", { name: "App link" });
  await expect(sheet.getByRole("status")).toHaveText("Copy the link manually");
  await expect(field).toBeFocused();
  expect(await field.evaluate((input: HTMLInputElement) => {
    const url = new URL(input.value);
    return input.readOnly && input.selectionStart === 0 && input.selectionEnd === input.value.length &&
      (input.value === location.origin || (url.origin === "https://t.me" && /^\/[\w]+$/.test(url.pathname) && !url.search && !url.hash));
  })).toBe(true);
});

test("setup names survive disclosure and a webhook draft requires an explicit discard", async ({ page }) => {
  await page.goto("/");
  await page.getByRole("button", { name: "Открыть демогараж" }).click();
  const sheet = await openProfile(page, "shortcuts");
  const shortcuts = sheet.getByRole("button", { name: "Быстрые команды и умный дом" });
  const name = sheet.getByLabel("Название подключения");
  await shortcuts.click();
  await name.fill("Weekend routine");
  await shortcuts.click();
  await expect(name).toBeHidden();
  await shortcuts.click();
  await expect(name).toHaveValue("Weekend routine");
  await page.keyboard.press("Escape");
  await expect(sheet).toBeHidden();
  await page.locator('button[data-report="mcp"]').click();
  const chat = sheet.getByRole("button", { name: "Помощники в чате" });
  await chat.click();
  const assistant = sheet.getByRole("button", { name: "ГигаЧат", exact: true });
  await assistant.click();
  await name.fill("Trips");
  await chat.click();
  await chat.click();
  await expect(assistant).toHaveAttribute("aria-pressed", "true");
  await expect(name).toHaveValue("Trips");
  await sheet.getByRole("button", { name: "Отправка событий в приложения" }).click();
  const endpoint = sheet.getByLabel("HTTPS-адрес");
  const expense = sheet.getByRole("checkbox", { name: /expense.created/ });
  await endpoint.fill("https://example.org/events");
  await expense.check();
  await page.keyboard.press("Escape");
  const confirmation = page.getByRole("alertdialog", { name: "Закрыть без сохранения?" });
  await confirmation.getByRole("button", { name: "Продолжить ввод" }).click();
  await expect(endpoint).toHaveValue("https://example.org/events");
  await expect(expense).toBeChecked();
  await page.goBack();
  await expect(confirmation).toBeVisible();
  await confirmation.getByRole("button", { name: "Продолжить ввод" }).click();
  await expect(endpoint).toHaveValue("https://example.org/events");
  await expect(expense).toBeChecked();
  await sheet.getByRole("button", { name: "Закрыть", exact: true }).click();
  await confirmation.getByRole("button", { name: "Не сохранять" }).click();
  await expect(sheet).toBeHidden();
  await page.locator('button[data-report="mcp"]').click();
  await sheet.getByRole("button", { name: "Отправка событий в приложения" }).click();
  await expect(endpoint).toHaveValue("");
  await expect(expense).not.toBeChecked();
});

test("local sign-in flags an incorrect key separately from connection failures", async ({ page }) => {
  await page.route("**/api/v1/auth/session", async route => {
    const response = await route.fetch();
    const session = await response.json();
    await route.fulfill({ response, json: { ...session, authModes: { ...session.authModes, localKey: true, devBypass: false } } });
  });
  let status = 401;
  await page.route("**/api/v1/auth/local-login", route => route.fulfill({ status, json: { error: { code: "test" } } }));
  await page.goto("/");
  const field = page.getByLabel("Ключ входа");
  await field.fill("test");
  await field.press("Enter");
  await expect(field).toHaveAttribute("aria-invalid", "true");
  await expect(field).toHaveAccessibleDescription("Неверный ключ входа.");
  await expect(field).toBeFocused();
  status = 503;
  await field.fill("retry");
  await field.press("Enter");
  await expect(page.getByRole("alert")).toHaveText("Не удалось войти. Повторите попытку.");
  await expect(field).not.toHaveAttribute("aria-invalid", "true");
});
