import type { CreateAutomationTokenResponse, WatchDraftResponse, WatchPrepareRequest } from "../../shared/types.ts";
import { expect, getActiveCar, openProfile, test } from "./garage.ts";

test("команда Apple Watch привязана к машине и добавляет записи в гараж", async ({ page, request, baseURL }, testInfo) => {
  await page.route("https://telegram.org/**", (route) => route.abort());
  await expect(await page.request.post("/api/v1/auth/dev-login", {
    data: { telegramId: 987654323, displayName: "Apple Watch" },
  })).toBeOK();
  const { car, path } = await getActiveCar(page.request);
  await page.goto("/");
  const settings = await openProfile(page);
  await settings.getByRole("button", { name: "Для продвинутых" }).click();
  await settings.getByRole("button", { name: "Быстрые команды и умный дом" }).click();
  const panel = settings.getByRole("region", { name: "Быстрые команды и умный дом" });
  await panel.getByRole("button", { name: "Apple Watch", exact: true }).click();
  await expect(panel).toContainText(car.name);
  const link = panel.getByRole("link", { name: "Скачать «Записать в Чек-ин»" });
  await expect(link).toHaveAttribute("href", "/checkin-watch.shortcut");
  if (testInfo.project.name === "chromium-320") {
    const [download] = await Promise.all([page.waitForEvent("download"), link.click()]);
    expect(download.suggestedFilename()).toBe("Записать в Чек-ин.shortcut");
    expect(await download.failure()).toBeNull();
  }
  const file = await request.get("/checkin-watch.shortcut");
  expect(file.headers()["content-disposition"]).toContain("attachment");
  expect((await file.body()).subarray(0, 4).toString()).toBe("AEA1");

  const issuedResponse = page.waitForResponse((r) => r.url().endsWith(path + "/automation-tokens") && r.request().method() === "POST");
  await panel.getByRole("button", { name: "Создать ключ для Apple Watch" }).click();
  const issued = await issuedResponse;
  expect(issued.status()).toBe(201);
  const { token, item } = await issued.json() as CreateAutomationTokenResponse;
  expect(item.scope).toBe("watch");
  const hook = "/api/v1/hooks/watch";
  await expect(panel.getByRole("textbox", { name: "Настройка для Apple Watch" }))
    .toHaveValue(`${new URL(hook, baseURL).href} ${token}`);

  const authorization = { Authorization: `Bearer ${token}` };
  const cases = [
    ["Мойка шестьсот", "expense", { amountRub: "650" }],
    ["Пробег 84 720", "odometer", {}],
    ["Залил 45 литров на 2800, пробег 91 200", "fuel", { tank: "Полный бак" }],
    ["Справа стучит на кочках", "symptom", {}],
  ] as const;
  for (const [text, kind, edits] of cases) {
    const parsed = await request.post(`${hook}/parse`, { headers: authorization, data: { text } });
    await expect(parsed).toBeOK();
    const draft = await parsed.json() as WatchDraftResponse;
    expect(draft).toMatchObject({ carName: car.name, kind });
    const headers = { ...authorization, "Idempotency-Key": draft.idempotencyKey };
    const data: WatchPrepareRequest = {
      kind, date: draft.date,
      fields: { ...Object.fromEntries(draft.fields.map(({ key, value }) => [key, value])), ...edits },
    };
    await expect(await request.post(`${hook}/prepare`, { headers, data })).toBeOK();
    const saved = await request.post(`${hook}/confirm`, { headers, data: {} });
    expect(saved.status()).toBe(201);
    expect(await saved.json()).toMatchObject({ message: "Записано", created: true });
    await expect(await request.post(`${hook}/close`, { headers, data: {} })).toBeOK();
  }

  await page.goto("/");
  await expect(page.getByRole("button", { name: /Пробег 91\s200 км/ })).toBeVisible();
  await page.getByRole("tab", { name: "Расходы" }).click();
  const garage = page.getByRole("main");
  await expect(garage.getByText(/650\s?₽/).first()).toBeVisible();
  await expect(garage.getByText(/2\s800\s?₽/).first()).toBeVisible();
  await page.goto(`/?tab=maintenance&symptoms=1&car=${car.id}`);
  await expect(page.getByRole("dialog", { name: "Симптомы" }).getByText("Справа стучит на кочках")).toBeVisible();
});

test("выдаёт файлы и отдельные ключи для заправки и пробега выбранной машины", async ({
  page, request, baseURL,
}, testInfo) => {
  await page.route("https://telegram.org/**", (route) => route.abort());
  await expect(await page.request.post("/api/v1/auth/dev-login", {
    data: { telegramId: 987654322, displayName: "Автоматизация" },
  })).toBeOK();
  const { car, path } = await getActiveCar(page.request);
  await page.goto("/");
  const settings = await openProfile(page);
  await settings.getByRole("button", { name: "Для продвинутых" }).click();
  const toggle = settings.getByRole("button", { name: "Быстрые команды и умный дом" });
  const panel = settings.getByRole("region", { name: "Быстрые команды и умный дом" });
  await toggle.click();
  await expect(panel).toContainText(car.name);
  await expect(panel.getByText("Активных подключений пока нет.")).toBeVisible();

  const shortcut = panel.getByRole("link", { name: "Добавить команду iOS" });
  await expect(shortcut).toHaveAttribute("href", "/checkin-fuel.shortcut");
  await expect(shortcut).toBeInViewport();
  if (testInfo.project.name === "chromium-320") {
    const [download] = await Promise.all([page.waitForEvent("download"), shortcut.click()]);
    expect(download.suggestedFilename()).toMatch(/\.shortcut$/);
    expect(await download.failure()).toBeNull();
  }
  const file = await request.get("/checkin-fuel.shortcut");
  expect(file.headers()["content-disposition"]).toContain("attachment");
  expect((await file.body()).subarray(0, 4).toString()).toBe("AEA1");

  const name = panel.getByLabel("Название подключения");
  const issue = panel.getByRole("button", { name: "Создать ключ для заправок" });
  await expect(name).toHaveValue("Команда iOS");
  await name.fill("   ");
  await issue.click();
  await expect(panel.getByRole("alert")).toHaveText("Введите название подключения.");
  await expect(name).toBeFocused();
  await name.fill("iPhone");
  const issued = page.waitForResponse((r) => r.url().endsWith(path + "/automation-tokens") && r.request().method() === "POST");
  await issue.click();
  const { token, item } = await (await issued).json() as CreateAutomationTokenResponse;
  expect(item.scope).toBe("fuel");
  const endpoint = new URL("/api/v1/hooks/fuel", baseURL).href;
  const setup = panel.getByRole("textbox", { name: "Настройка для команды iOS" });
  await expect(setup).toHaveValue(`${endpoint} ${token}`);
  expect(page.url()).not.toContain(token);
  expect(await page.evaluate((secret) => [localStorage, sessionStorage].some(
    (storage) => JSON.stringify(storage).includes(secret),
  ), token)).toBe(false);
  if (testInfo.project.name === "chromium-320") {
    await page.context().grantPermissions(["clipboard-read", "clipboard-write"]);
    await panel.getByRole("button", { name: "Копировать: Настройка для команды iOS" }).click();
    await expect(panel.getByText("Скопировано")).toBeVisible();
    expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(`${endpoint} ${token}`);
  }
  const fill = {
    headers: { Authorization: `Bearer ${token}`, "Idempotency-Key": "fill-1" },
    data: { amountRub: "1500,25", liters: "24.5", odometerKm: "84720", tank: "partial" },
  };
  expect((await request.post(endpoint, fill)).status()).toBe(201);
  expect((await request.post(endpoint, fill)).status()).toBe(200);
  const expenses = await (await page.request.get(path + "/expenses")).json();
  expect(expenses.items).toMatchObject([{ amountKopecks: 150025, liters: 24.5, odometerKm: 84720, isFullTank: false }]);
  expect(await panel.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);

  await toggle.click();
  await toggle.click();
  await expect(setup).toHaveCount(0);
  await expect(panel.getByText("iPhone", { exact: true })).toBeVisible();
  await panel.getByRole("button", { name: "Home Assistant" }).click();
  const yaml = panel.getByRole("link", { name: "Скачать настройку Home Assistant" });
  await expect(yaml).toHaveAttribute("href", "/checkin-odometer.yaml");
  if (testInfo.project.name === "chromium-320") {
    const [download] = await Promise.all([page.waitForEvent("download"), yaml.click()]);
    expect(download.suggestedFilename()).toBe("checkin-odometer.yaml");
    expect(await download.failure()).toBeNull();
  }
  const example = await (await request.get("/checkin-odometer.yaml")).text();
  expect(example).toContain("!secret checkin_odometer_auth");
  expect(example).not.toContain(token);
  const odometer = new URL("/api/v1/hooks/odometer", baseURL).href;
  await panel.getByText("Настройка Home Assistant вручную").click();
  await expect(panel.getByRole("textbox", { name: "Адрес для передачи пробега" })).toHaveValue(odometer);
  await expect(name).toHaveValue("Home Assistant");
  await panel.getByRole("button", { name: "Создать ключ для пробега" }).click();
  const key = await panel.getByLabel("Ключ пробега", { exact: true }).inputValue();
  const reading = {
    headers: { Authorization: `Bearer ${key}`, "Idempotency-Key": "ha-1" },
    data: { odometerKm: "84730" },
  };
  expect((await request.post(odometer, reading)).status()).toBe(201);
  expect((await request.post(endpoint, reading)).status()).toBe(403);
  await page.reload();
  await openProfile(page);
  await settings.getByRole("button", { name: "Для продвинутых" }).click();
  await toggle.click();
  await expect(setup).toHaveCount(0);
  await expect(panel.getByRole("button", { name: "Отключить «Home Assistant»" })).toBeVisible();
  await expect(panel.getByText("iPhone", { exact: true })).toBeVisible();
  await panel.getByRole("button", { name: "Отключить «iPhone»" }).click();
  await expect(panel.getByRole("button", { name: "Отмена", exact: true })).toBeFocused();
  await panel.getByRole("button", { name: "Подтвердить отключение" }).click();
  await expect(panel.getByText("iPhone", { exact: true })).toHaveCount(0);
  expect((await request.post(endpoint, fill)).status()).toBe(401);

  await page.context().setOffline(true);
  await expect(panel.getByText(/Нет интернета/)).toBeVisible();
  await expect(issue).toBeDisabled();
  await page.context().setOffline(false);
  await expect(issue).toBeEnabled();

  await settings.getByLabel("Название новой машины").fill("Вторая машина");
  await settings.getByRole("button", { name: "Добавить машину" }).click();
  await expect(settings).toBeHidden();
  await openProfile(page);
  await settings.getByRole("button", { name: "Для продвинутых" }).click();
  await toggle.click();
  await expect(panel).toContainText("Вторая машина");
  await expect(panel.getByText("Активных подключений пока нет.")).toBeVisible();
});

test("Mini App передаёт в браузер только ссылку на общий файл", async ({ page, baseURL }) => {
  await page.route("https://telegram.org/**", (route) => route.abort());
  await page.addInitScript(() => {
    window.Telegram = {
      WebApp: {
        initData: "", platform: "ios", version: "8.0",
        ready() {}, expand() {},
        openLink(url) { document.body.dataset.openedLink = url; },
      },
    };
  });
  await expect(await page.request.post("/api/v1/auth/dev-login", {
    data: { telegramId: 743210011 },
  })).toBeOK();
  await page.goto("/");
  const settings = await openProfile(page);
  await settings.getByRole("button", { name: "Для продвинутых" }).click();
  await settings.getByRole("button", { name: "Быстрые команды и умный дом" }).click();
  await settings.getByRole("button", { name: "Создать ключ для заправок" }).click();
  await expect(settings.getByRole("textbox", { name: "Настройка для команды iOS" })).toBeVisible();
  await settings.getByRole("link", { name: "Добавить команду iOS" }).click();
  await expect(page.locator("body")).toHaveAttribute("data-opened-link", new URL("/checkin-fuel.shortcut", baseURL).href);
  await settings.getByRole("button", { name: "Apple Watch", exact: true }).click();
  await expect(settings.getByRole("textbox", { name: "Настройка для команды iOS" })).toHaveCount(0);
  await settings.getByRole("button", { name: "Создать ключ для Apple Watch" }).click();
  await expect(settings.getByRole("textbox", { name: "Настройка для Apple Watch" })).toBeVisible();
  await settings.getByRole("link", { name: "Скачать «Записать в Чек-ин»" }).click();
  await expect(page.locator("body")).toHaveAttribute("data-opened-link", new URL("/checkin-watch.shortcut", baseURL).href);
  await settings.getByRole("button", { name: "Home Assistant" }).click();
  await expect(settings.getByRole("textbox", { name: "Настройка для Apple Watch" })).toHaveCount(0);
  await settings.getByRole("link", { name: "Скачать настройку Home Assistant" }).click();
  await expect(page.locator("body")).toHaveAttribute("data-opened-link", new URL("/checkin-odometer.yaml", baseURL).href);
});
