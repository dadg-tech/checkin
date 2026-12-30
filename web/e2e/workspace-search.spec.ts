import { expect, test } from "./garage.ts";

test("keyboard search keeps early input while its results load and on reopen", async ({ page }) => {
  test.skip(page.viewportSize()!.width < 768, "Desktop shortcuts");
  await page.route("https://telegram.org/**", route => route.abort());
  await expect(await page.request.post("/api/v1/auth/dev-login", { data: { telegramId: 747537983 } })).toBeOK();
  let resume!: () => void;
  const loading = new Promise<void>(resolve => { resume = resolve; });
  await page.route("**/CommandSearch-*.js", async route => { await loading; await route.continue(); });
  await page.goto("/");
  const trigger = page.locator(".workspace-find");
  const shortcut = await trigger.getAttribute("aria-keyshortcuts");
  const dialog = page.locator(".workspace-search");
  const input = dialog.getByRole("combobox");
  for (let attempt = 0; attempt < 2; attempt++) {
    await page.keyboard.press(shortcut!);
    await page.keyboard.type("BMW");
    try {
      await expect(input).toBeFocused();
      await expect(input).toHaveValue("BMW");
      expect(await dialog.evaluate(el => el.getAnimations().length)).toBe(0);
    } finally {
      resume();
    }
    await expect(dialog.getByRole("listbox")).toBeAttached();
    await expect(input).toHaveValue("BMW");
    await expect(input).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(dialog).toBeHidden();
  }
});

test("browser Back closes the active settings sheet before restoring the More opener", async ({ page }) => {
  await page.route("https://telegram.org/**", route => route.abort());
  await page.goto("/");
  await page.getByRole("button", { name: "Открыть демогараж" }).click();
  await page.getByRole("tab", { name: "Ещё", exact: true }).click();
  const settings = page.locator(".more-grid [data-route=profile]");
  await settings.click();
  const language = page.locator(".settings-groups [data-report=language]");
  await language.press("Enter");
  const dialog = page.getByRole("dialog", { name: "Язык" });
  await expect(dialog).toBeVisible();
  await page.goBack();
  await expect(dialog).toBeHidden();
  await expect(language).toBeVisible();
  await page.goBack();
  await expect(settings).toBeFocused();
  await page.goForward();
  await expect(language).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(settings).toBeFocused();
});

test("short search explains the minimum and configured support is searchable", async ({ page }) => {
  await page.route("https://telegram.org/**", route => route.abort());
  await page.route("**/api/v1/info", route => route.fulfill({ json: { version: "test", supportBotUrl: "https://t.me/example_bot" } }));
  await page.goto("/");
  await page.getByRole("button", { name: "Открыть демогараж" }).click();
  await page.getByRole("button", { name: "Поиск по приложению" }).first().click();
  const search = page.getByRole("dialog", { name: "Поиск по приложению" });
  await search.getByRole("combobox").fill("Я");
  await expect(search.getByRole("status")).toContainText("хотя бы два символа");
  await expect(search.getByRole("option", { name: "Язык", exact: true })).toBeVisible();
  await search.getByRole("combobox").fill("помощь");
  await expect(search.getByRole("option", { name: /Написать в поддержку.*Telegram/ })).toBeVisible();
});

test("search opens family, goals, data and connection settings on both layouts", async ({ page }) => {
  await page.route("https://telegram.org/**", route => route.abort());
  const telegramId = 747543000 + page.viewportSize()!.width;
  await expect(await page.request.post("/api/v1/auth/dev-login", { data: { telegramId } })).toBeOK();
  const search = page.getByRole("dialog", { name: "Поиск по приложению" });
  const input = search.getByRole("combobox");
  for (const [query, name] of [
    ["Семья", "Семья"], ["CSV", "Перенос данных"], ["Excel", "Перенос данных"],
    ["Цель", "Выбрать цель"], ["Установка", "Установка и офлайн-режим"], ["Календарь", "Календарь"],
  ] as const) {
    await page.goto("/");
    await page.getByRole("button", { name: "Поиск по приложению" }).first().click();
    await input.fill(query);
    expect(await input.evaluate(element => Number.parseFloat(getComputedStyle(element).fontSize))).toBeGreaterThanOrEqual(16);
    await search.getByRole("option", { name, exact: true }).click();
    await expect(page.getByRole("dialog", { name, exact: true })).toBeVisible();
    await expect(search).toBeHidden();
  }
  await page.goto("/");
  await page.getByRole("tab", { name: "Ещё", exact: true }).click();
  await page.locator(".more-grid").getByRole("button", { name: "С чего начать", exact: true }).click();
  await expect(page.getByRole("dialog", { name: "Выбрать цель" })).toBeVisible();
});

test("search opens calendar and reminders and both can recover from a read failure", async ({ page }) => {
  await page.route("https://telegram.org/**", route => route.abort());
  const telegramId = 747541000 + page.viewportSize()!.width;
  await expect(await page.request.post("/api/v1/auth/dev-login", { data: { telegramId } })).toBeOK();
  const search = page.getByRole("dialog", { name: "Поиск по приложению" });
  for (const [title, path, ready] of [
    ["Календарь", "calendar/feed", "Подключить календарь"],
    ["Напоминания", "notifications/channels", "Уведомления в браузере и на телефоне"],
    ["Почта для чеков", "cars/*/inbound-email", "Приём чеков по почте на сервере не настроен."],
  ] as const) {
    let failed = true;
    await page.route("**/api/v1/" + path, route => failed ? route.fulfill({
      status: 503, json: { error: { code: "unavailable", message: "Unavailable" } },
    }) : route.continue());
    await page.goto("/");
    await page.getByRole("button", { name: "Поиск по приложению" }).first().click();
    await search.getByRole("combobox").fill(title);
    await search.getByRole("option", { name: title, exact: true }).click();
    const sheet = page.getByRole("dialog", { name: title, exact: true });
    await expect(sheet.getByRole("alert")).toContainText("Не удалось загрузить");
    await expect(sheet.getByRole("alert")).not.toContainText("введённые данные");
    failed = false;
    await sheet.getByRole("button", { name: "Повторить" }).click();
    await expect(sheet.getByRole("alert")).toHaveCount(0);
    await expect(sheet).toContainText(ready);
    await page.keyboard.press("Escape");
    await expect(page.getByRole("heading", { name: "Настройки", exact: true })).toBeVisible();
  }
});

test("desktop command results scroll independently of the search field", async ({ page }) => {
  test.skip(page.viewportSize()!.width < 768, "Wide workspace");
  await page.route("https://telegram.org/**", route => route.abort());
  await expect(await page.request.post("/api/v1/auth/dev-login", { data: { telegramId: 747537982 } })).toBeOK();
  await page.goto("/");
  await page.locator(".workspace-find").press("Enter");
  const dialog = page.locator(".workspace-search");
  const input = dialog.getByRole("combobox");
  await dialog.getByRole("option", { name: "Все действия" }).click();
  await expect(input).toBeFocused();
  await page.keyboard.insertText("авто");
  await expect(input).toHaveValue("авто");
  await input.clear();
  await expect(dialog.getByRole("option").nth(6)).toBeVisible();
  await input.press("End");
  await expect.poll(() => dialog.getByRole("listbox").evaluate(el => el.scrollTop)).toBeGreaterThan(0);
  await expect(input).toBeInViewport({ ratio: 1 });
  await expect(dialog.getByRole("heading", { level: 2 })).toBeInViewport({ ratio: 1 });
});

test("compact search keeps its heading and input in place as results change and scroll", async ({ page }) => {
  test.skip(page.viewportSize()!.width >= 768, "Compact search only");
  await page.route("https://telegram.org/**", route => route.abort());
  const telegramId = 747537000 + page.viewportSize()!.width;
  await expect(await page.request.post("/api/v1/auth/dev-login", { data: { telegramId } })).toBeOK();
  await page.setViewportSize({ width: 393, height: 852 });
  await page.goto("/");
  await page.getByRole("button", { name: "Поиск по приложению" }).click();
  const dialog = page.getByRole("dialog", { name: "Поиск по приложению" });
  const input = dialog.getByRole("combobox");
  const results = dialog.getByRole("listbox");
  const positions = async () => Promise.all([dialog.getByRole("heading", { level: 2 }), input].map(async element =>
    Math.round((await element.boundingBox())!.y)));
  await expect(input).toBeFocused();
  await expect(results.getByRole("option").first()).toBeInViewport();
  await expect(results.getByRole("option")).toHaveCount(5);
  await results.getByRole("option", { name: "Все действия" }).click();
  await expect(results.getByRole("option", { name: "Все действия" })).toBeHidden();
  await expect(input).toBeFocused();
  const original = await positions();
  for (const height of [852, 480]) {
    await page.setViewportSize({ width: 393, height });
    await input.fill("авто");
    await expect(results.getByRole("option", { name: "Сменить автомобиль" })).toBeInViewport({ ratio: 1 });
    await expect(results.getByRole("option", { name: "Открыть гараж" })).toBeInViewport({ ratio: 1 });
    await expect.poll(positions).toEqual(original);
    await input.clear();
    const last = results.getByRole("option").last();
    await last.scrollIntoViewIfNeeded();
    await expect(last).toBeInViewport({ ratio: 1 });
    expect(await results.evaluate(element => element.scrollTop)).toBeGreaterThan(0);
    expect(await positions()).toEqual(original);
    await expect(input).toBeFocused();
  }
});

test("search keeps commands and query available on failure, retries and opens inbox", async ({ page }) => {
  await page.route("https://telegram.org/**", route => route.abort());
  const telegramId = 747539000 + page.viewportSize()!.width;
  await expect(await page.request.post("/api/v1/auth/dev-login", { data: { telegramId } })).toBeOK();
  let online = false;
  await page.route("**/search?*", route => online ? route.continue() : route.fulfill({
    status: 503, json: { error: { code: "unavailable", message: "Unavailable" } },
  }));
  await page.goto("/");
  await page.getByRole("button", { name: "Поиск по приложению" }).first().click();
  const dialog = page.getByRole("dialog", { name: "Поиск по приложению" });
  const input = dialog.getByRole("combobox");
  await input.fill("Чеки и черновики");
  const inbox = dialog.getByRole("option", { name: "Чеки и черновики" });
  await expect(inbox).toBeVisible();
  const retry = dialog.getByRole("button", { name: "Повторить" });
  await expect(retry).toBeVisible({ timeout: 10000 });
  await expect(dialog.getByText("Ничего не найдено")).toBeHidden();
  online = true;
  const loaded = page.waitForResponse(response => response.url().includes("/search?") && response.ok());
  await retry.click();
  await loaded;
  await expect(retry).toBeHidden();
  await expect(input).toHaveValue("Чеки и черновики");
  await inbox.click();
  await expect(page.getByRole("dialog", { name: "Чеки и черновики" })).toBeVisible();
});
