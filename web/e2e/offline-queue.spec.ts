import type { BrowserContext, Page } from "@playwright/test";
import { closeProfile, expect, expenseAmount, expenseSave, getActiveCar, openExpense, openProfile, openServiceSection, test } from "./garage.ts";

const fixedTime = new Date("2026-12-12T12:00:00Z");

async function openGarage(page: Page, account: number, odometerKm = 0, waitForServiceWorker = false) {
  await page.route("https://telegram.org/**", route => route.abort());
  await page.clock.setFixedTime(fixedTime);
  const telegramId = account + page.viewportSize()!.width;
  await expect(await page.request.post("/api/v1/auth/dev-login", { data: { telegramId } })).toBeOK();
  const { path, car } = await getActiveCar(page.request);
  if (odometerKm > 0) {
    await expect(await page.request.post(`${path}/odometer`, {
      data: { odometerKm, recordedDate: "2026-12-01" },
    })).toBeOK();
  }
  await page.goto("/");
  await expect(page.getByRole("tabpanel", { name: "Авто", exact: true })).toBeVisible();
  if (waitForServiceWorker) {
    await page.waitForFunction(() => navigator.serviceWorker.controller !== null);
  }
  await page.waitForFunction((expected) => {
    const raw = localStorage.getItem("checkin:offline-envelope:v1");
    if (!raw) return false;
    try {
      const envelope = JSON.parse(raw);
      return envelope.car && envelope.cars?.length > 0 && envelope.car.odometerKm === expected;
    } catch {
      return false;
    }
  }, odometerKm);
  return { path, car };
}

async function goOffline(page: Page, context: BrowserContext) {
  await context.setOffline(true);
  await page.evaluate(() => window.dispatchEvent(new Event("offline")));
  await expect(page.locator(".app-canvas")).toHaveAttribute("data-has-offline", "true");
}

async function goOnline(page: Page, context: BrowserContext) {
  await context.setOffline(false);
  await page.evaluate(() => window.dispatchEvent(new Event("online")));
}

async function openQueue(page: Page) {
  await page.locator(".offline-banner").getByRole("button", { name: "Очередь" }).click();
  const dialog = page.getByRole("dialog", { name: "Очередь отправки" });
  await expect(dialog).toBeVisible();
  return dialog;
}

test("offline status leaves More reachable at twice the text size", async ({ page, context }) => {
  test.skip(page.viewportSize()!.width >= 768, "Compact navigation");
  await page.setViewportSize({ width: 320, height: 568 });
  await openGarage(page, 742636000);
  const more = page.getByRole("tab", { name: "Ещё", exact: true });
  await more.click();
  await expect(page.locator(".more-grid")).toBeVisible();
  await page.getByRole("tab", { name: "Авто", exact: true }).click();
  await page.evaluate(() => { document.documentElement.style.fontSize = "200%"; });
  await goOffline(page, context);
  const summary = page.locator(".offline-banner summary");
  await expect(summary).toBeInViewport();
  await summary.click();
  await expect(more).toBeInViewport();
  await more.click();
  await expect(more).toHaveAttribute("aria-selected", "true");
});

test.describe("офлайн-очередь с service worker", () => {
  test.use({ serviceWorkers: "allow" });

  test("четыре операции копятся офлайн, переживают перезагрузку и уходят по порядку с сохранёнными датой и пробегом", async ({ page, context }) => {
  const { path } = await openGarage(page, 742600000, 84_000, true);
  await page.getByRole("tab", { name: "Расходы", exact: true }).click();
  const noServerExpenses = page.getByText("В этом месяце пока нет расходов", { exact: true });
  await expect(noServerExpenses).toBeVisible();
  await goOffline(page, context);

  const fuelForm = await openExpense(page);
  await expect(fuelForm.getByRole("button", { name: "Топливо", exact: true })).toHaveAttribute("aria-pressed", "true");
  await expenseAmount(page).fill("1500");
  await expenseSave(page).click();
  await expect(fuelForm).toBeHidden();
  await expect(page.locator(".toast-pill")).toContainText("Сохранено на устройстве");

  const washForm = await openExpense(page);
  await washForm.getByRole("button", { name: "Мойка", exact: true }).click();
  await expenseAmount(page).fill("800");
  await expenseSave(page).click();
  await expect(washForm).toBeHidden();

  await page.getByRole("tab", { name: "Авто", exact: true }).click();
  await page.getByRole("button", { name: /^Пробег/ }).click();
  const carSheet = page.getByRole("dialog", { name: "Автомобиль" });
  await carSheet.getByLabel("Текущий пробег в километрах").fill("85500");
  await carSheet.getByRole("button", { name: "Обновить", exact: true }).click();
  await expect(carSheet.getByText("Пробег сохранён на устройстве", { exact: false })).toBeVisible();
  await expect(carSheet.getByText(/Ждёт отправки/)).toBeVisible();
  await carSheet.getByRole("button", { name: page.viewportSize()!.width < 768 ? "Закрыть без сохранения" : "Готово", exact: true }).click();
  await expect(carSheet).toBeHidden();

  await openServiceSection(page, "Проблемы");
  await page.getByRole("button", { name: "Инструменты сервиса" }).click();
  await page.getByRole("button", { name: /Симптомы и записи/ }).click();
  const symptoms = page.getByRole("dialog", { name: "Симптомы" });
  await symptoms.getByRole("button", { name: "+ Запись" }).click();
  const symptomForm = page.getByRole("dialog", { name: "Новая запись" });
  await symptomForm.getByLabel("Что происходит и когда").fill("Стук на холодную");
  await symptomForm.getByRole("button", { name: "Сохранить", exact: true }).click();
  await expect(symptomForm).toBeHidden();
  await expect(symptoms.getByText("Стук на холодную")).toBeVisible();
  await expect(symptoms.getByText("Ждёт отправки")).toBeVisible();
  await symptoms.getByRole("button", { name: "Закрыть" }).click();
  await expect(symptoms).toBeHidden();

  await expect(page.locator(".offline-banner")).toContainText("Ждёт отправки · 4");
  const queue = await openQueue(page);
  await expect(queue.locator(".offline-queue-row")).toHaveCount(4);
  for (const label of ["Заправка", "Расход", "Пробег", "Симптом"]) {
    await expect(queue.getByText(label, { exact: true })).toBeVisible();
  }
  await queue.getByRole("button", { name: "Закрыть" }).click();
  await expect(queue).toBeHidden();

  // Pending expenses do not change the server-backed overview, but appear in the journal.
  await page.getByRole("tab", { name: "Расходы", exact: true }).click();
  await expect(noServerExpenses).toBeVisible();
  await page.getByRole("button", { name: "Журнал операций", exact: true }).click();
  const operations = page.getByRole("region", { name: "Список операций" });
  await expect(operations.locator("time")).toHaveAttribute("datetime", "2026-12-12");
  await expect(operations.getByRole("button", { name: /Мойка.*Ждёт отправки/ })).toBeVisible();
  await expect(operations.getByRole("button", { name: /Топливо.*Ждёт отправки/ })).toBeVisible();

  // Queue and minimal garage survive a cold offline reload.
  const reloaded = await page.goto("/");
  expect(reloaded?.ok()).toBe(true);
  await expect(page.getByRole("tabpanel", { name: "Авто", exact: true })).toBeVisible();
  await expect(page.locator(".offline-banner")).toContainText("Ждёт отправки · 4");
  const queueAfterReload = await openQueue(page);
  await expect(queueAfterReload.locator(".offline-queue-row")).toHaveCount(4);
  await expect(queueAfterReload.locator(".offline-queue-status[data-status=\"pending\"]")).toHaveCount(4);
  await queueAfterReload.getByRole("button", { name: "Закрыть" }).click();

  const posts: Array<{ endpoint: string; key: string | null }> = [];
  page.on("request", request => {
    if (request.method() !== "POST") return;
    const pathname = new URL(request.url()).pathname;
    const match = /^\/api\/v1\/cars\/\d+\/(expenses|odometer|symptoms)$/.exec(pathname);
    if (match) posts.push({ endpoint: match[1]!, key: request.headers()["idempotency-key"] ?? null });
  });
  await goOnline(page, context);
  await expect.poll(() => posts.length, { timeout: 10_000 }).toBe(4);
  await expect(page.locator(".offline-banner")).toContainText("Сохранено на сервере", { timeout: 10_000 });
  expect(posts.map(item => item.endpoint)).toEqual(["expenses", "expenses", "odometer", "symptoms"]);
  const keys = posts.map(item => item.key);
  expect(keys.every(Boolean)).toBe(true);
  expect(new Set(keys).size).toBe(4);

  const expenses = await (await page.request.get(`${path}/expenses?month=2026-12`)).json();
  expect(expenses.items).toHaveLength(2);
  expect(expenses.items).toEqual(expect.arrayContaining([
    expect.objectContaining({ category: "fuel", amountKopecks: 150_000, date: "2026-12-12" }),
    expect.objectContaining({ category: "wash", amountKopecks: 80_000, date: "2026-12-12" }),
  ]));
  const readings = await (await page.request.get(`${path}/odometer`)).json();
  expect(readings.items.filter((item: { odometerKm: number }) => item.odometerKm === 85_500)).toMatchObject([
    { odometerKm: 85_500, recordedDate: "2026-12-12" },
  ]);
  const symptomsList = await (await page.request.get(`${path}/symptoms`)).json();
  expect(symptomsList.items).toHaveLength(1);
  expect(symptomsList.items[0]).toMatchObject({
    note: "Стук на холодную",
    date: "2026-12-12",
    odometerKm: 84_000,
  });

  const syncedQueue = await openQueue(page);
  await expect(syncedQueue.locator(".offline-queue-status[data-status=\"synced\"]")).toHaveCount(4);
  await syncedQueue.getByRole("button", { name: "Закрыть" }).click();
  });
});

test("потерянный ответ не дублирует запись: очередь повторяет тот же ключ", async ({ page }) => {
  const { path } = await openGarage(page, 742610000);
  const endpoint = `${path}/expenses`;
  const keys: string[] = [];
  const bodies: string[] = [];
  const statuses: number[] = [];
  page.on("request", request => {
    if (request.method() === "POST" && new URL(request.url()).pathname === endpoint) {
      keys.push(request.headers()["idempotency-key"] ?? "");
      bodies.push(request.postData() ?? "");
    }
  });
  page.on("response", response => {
    if (response.request().method() === "POST" && new URL(response.url()).pathname === endpoint) {
      statuses.push(response.status());
    }
  });
  await page.evaluate(endpoint => {
    const original = window.fetch;
    let dropped = false;
    window.fetch = async (input, options) => {
      const url = typeof input === "string" ? input : input instanceof Request ? input.url : String(input);
      const method = options?.method ?? (input instanceof Request ? input.method : "GET");
      if (!dropped && method === "POST" && new URL(url, location.href).pathname === endpoint) {
        dropped = true;
        const response = await original(input, options);
        if (response.status === 201) throw new TypeError("Connection reset");
        return response;
      }
      return original(input, options);
    };
  }, endpoint);
  const form = await openExpense(page);
  await form.getByRole("button", { name: "Мойка", exact: true }).click();
  await expenseAmount(page).fill("640");
  await expenseSave(page).click();
  await expect(form).toBeHidden();
  await expect(page.locator(".toast-pill")).toContainText("Сохранено на устройстве");
  const queue = await openQueue(page);
  const sendAll = queue.getByRole("button", { name: "Отправить все" });
  await expect(queue.locator(".offline-queue-row").getByRole("button", { name: /^Отправить/ })).toHaveCount(0);
  if (await sendAll.isVisible().catch(() => false)) await sendAll.click();
  await expect.poll(() => keys.length, { timeout: 8_000 }).toBe(2);
  await expect.poll(() => statuses.at(-1), { timeout: 8_000 }).toBe(200);
  expect(keys[0]).toBeTruthy();
  expect(keys).toEqual([keys[0], keys[0]]);
  expect(JSON.parse(bodies[1]!)).toEqual(JSON.parse(bodies[0]!));
  await expect(page.locator(".offline-banner")).toContainText("Сохранено на сервере", { timeout: 8_000 });
  const expenses = await (await page.request.get(`${path}/expenses?month=2026-12`)).json();
  expect(expenses.items).toMatchObject([{ category: "wash", amountKopecks: 64_000, date: "2026-12-12" }]);
  expect(expenses.items).toHaveLength(1);
});

test.describe("отказ сервера с service worker", () => {
  test.use({ serviceWorkers: "allow" });

  test("ошибка сервера показывает статус «Не отправлено» с повтором и удалением без записи", async ({ page, context }) => {
  const { path } = await openGarage(page, 742620000, 0, true);
  const other = await context.newPage();
  await other.addInitScript(() => { Reflect.deleteProperty(window, "BroadcastChannel"); });
  await other.route("https://telegram.org/**", route => route.abort());
  await other.goto("/");
  const otherProfile = await openProfile(other);
  await goOffline(page, context);
  const form = await openExpense(page);
  await form.getByRole("button", { name: "Мойка", exact: true }).click();
  await expenseAmount(page).fill("700");
  await expenseSave(page).click();
  await expect(form).toBeHidden();
  await expect(page.locator(".offline-banner")).toContainText("Ждёт отправки · 1");

  const endpoint = `${path}/expenses`;
  for (const label of ["Выйти", "Выйти на всех устройствах"]) {
    await otherProfile.getByRole("button", { name: label, exact: true }).click();
    await expect(otherProfile.getByRole("alert")).toContainText("неотправленные записи");
    await otherProfile.getByRole("button", { name: "Отменить выход" }).click();
  }
  await other.close();
  // WebKit can bypass context.route on a service-worker-controlled page.
  const rejected = await page.evaluateHandle(endpoint => {
    const original = window.fetch;
    let count = 0;
    window.fetch = async (input, options) => {
      const url = new URL(input instanceof Request ? input.url : input, location.href);
      const method = options?.method ?? (input instanceof Request ? input.method : "GET");
      if (method !== "POST" || url.origin !== location.origin || url.pathname !== endpoint) return original(input, options);
      count++;
      return Response.json({ error: { code: "validation_error", message: "Проверьте сумму", field: "amountKopecks" } }, { status: 400 });
    };
    return () => count;
  }, endpoint);
  await goOnline(page, context);
  await expect(page.locator(".offline-banner")).toContainText("Не отправлено · 1 · Проверьте сумму", { timeout: 8_000 });
  expect(await rejected.evaluate(count => count())).toBe(1);
  let expenses = await (await page.request.get(`${path}/expenses?month=2026-12`)).json();
  expect(expenses.items).toEqual([]);

  const profile = await openProfile(page);
  for (const label of ["Выйти", "Выйти на всех устройствах"]) {
    await profile.getByRole("button", { name: label, exact: true }).click();
    await expect(profile.getByRole("alert")).toContainText("неотправленные записи");
    await profile.getByRole("button", { name: "Отменить выход" }).click();
  }
  await closeProfile(page);
  await expect(profile).toBeHidden();

  const queue = await openQueue(page);
  const row = queue.locator(".offline-queue-row");
  await expect(row).toHaveCount(1);
  await expect(row.locator(".offline-queue-status")).toHaveText("Не отправлено");
  await expect(row).toContainText("Проверьте сумму");
  await expect(row.getByRole("button", { name: /^Повторить.*Мойка.*700\s*₽/ })).toBeVisible();
  await expect(row.getByRole("button", { name: /^Удалить.*Мойка.*700\s*₽/ })).toBeVisible();

  const repair = row.getByRole("button", { name: /^Исправить.*Мойка.*700\s*₽/ });
  await repair.click();
  const correction = page.getByRole("dialog", { name: "Исправить запись" });
  await expect(correction).toBeVisible();
  await expect(expenseAmount(page)).toHaveValue("700");
  await expenseAmount(page).fill("740");
  await page.keyboard.press("Escape");
  await page.getByRole("dialog", { name: "Закрыть без сохранения?" }).getByRole("button", { name: "Не сохранять" }).click();
  await expect(correction).toBeHidden();
  await openQueue(page);
  await expect(repair).toBeVisible();
  expect(await rejected.evaluate(count => count())).toBe(1);

  await row.getByRole("button", { name: "Повторить" }).click();
  await expect.poll(() => rejected.evaluate(count => count()), { timeout: 8_000 }).toBe(2);
  await expect(row.locator(".offline-queue-status")).toHaveText("Не отправлено", { timeout: 8_000 });
  expenses = await (await page.request.get(`${path}/expenses?month=2026-12`)).json();
  expect(expenses.items).toEqual([]);

  await repair.click();
  await expenseAmount(page).fill("740");
  await expenseSave(page).click();
  await expect(correction).toBeHidden();
  await expect.poll(() => rejected.evaluate(count => count()), { timeout: 8_000 }).toBe(3);
  await openQueue(page);
  await expect(row).toHaveCount(1);
  await expect(row).toContainText(/Мойка.*740\s*₽/);
  await row.getByRole("button", { name: "Удалить" }).click();
  const confirmation = page.getByRole("alertdialog", { name: /Удалить неотправленную запись.*Мойка.*740\s*₽/ });
  await expect(confirmation).toBeVisible();
  await confirmation.getByRole("button", { name: "Оставить запись" }).click();
  await expect(row).toHaveCount(1);
  await row.getByRole("button", { name: "Удалить" }).click();
  await confirmation.getByRole("button", { name: "Удалить" }).click();
  await expect(queue.locator(".offline-queue-row")).toHaveCount(0);
  await expect(queue.getByText(/Очередь пуста/)).toBeVisible();
  expenses = await (await page.request.get(`${path}/expenses?month=2026-12`)).json();
  expect(expenses.items).toEqual([]);
  });
});

test.describe("офлайн-симптомы с service worker", () => {
  test.use({ serviceWorkers: "allow" });

  test("офлайн симптом с аудио не теряет файл и просит подключение", async ({ page, context }) => {
  await openGarage(page, 742630000, 0, true);
  await goOffline(page, context);
  const offline = page.locator(".offline-banner");
  await offline.locator("summary").click();
  await expect(offline.getByText(/Заправку, расход, пробег и симптом можно сохранить на устройстве/)).toBeVisible();
  await expect(offline.getByRole("button", { name: "Обновить" })).toBeVisible();
  await offline.locator("summary").click();
  await openServiceSection(page, "Проблемы");
  await page.getByRole("button", { name: "Инструменты сервиса" }).click();
  await page.getByRole("button", { name: /Симптомы и записи/ }).click();
  const symptoms = page.getByRole("dialog", { name: "Симптомы" });
  await symptoms.getByRole("button", { name: "+ Запись" }).click();
  const form = page.getByRole("dialog", { name: "Новая запись" });
  await form.getByLabel("Что происходит и когда").fill("Шум при разгоне");
  await form.getByLabel("Аудио или видео").setInputFiles({
    name: "voice.wav",
    mimeType: "audio/wav",
    buffer: Buffer.alloc(64, 128),
  });
  await form.getByRole("button", { name: "Сохранить", exact: true }).click();
  await expect(form.getByRole("alert")).toContainText("только при подключении к интернету");
  await expect(form.getByText("voice.wav")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(form).toBeHidden();
  await expect(page.locator(".offline-banner")).not.toContainText("Ждёт отправки");
  });
});

test("sign-out requires confirmation when the queue cannot be read", async ({ page }) => {
  await openGarage(page, 742625000);
  const profile = await openProfile(page);
  await page.evaluate(() => {
    IDBObjectStore.prototype.getAll = () => { throw new DOMException("Storage unavailable", "InvalidStateError"); };
  });
  await profile.getByRole("button", { name: "Выйти", exact: true }).click();
  await expect(profile.getByRole("alert")).toContainText("неотправленные записи");
  await profile.getByRole("button", { name: "Отменить выход" }).click();
  await expect(profile.getByRole("button", { name: "Выйти", exact: true })).toBeVisible();
});

test("records of one account wait while another uses the same browser", async ({ page }) => {
  const account = 742620000;
  const { path } = await openGarage(page, account);
  const endpoint = "**/api/v1/cars/*/expenses";
  const posts: string[] = [];
  await page.route(endpoint, route => {
    if (route.request().method() !== "POST") return route.fallback();
    posts.push(new URL(route.request().url()).pathname);
    return route.abort("connectionreset");
  });
  const form = await openExpense(page);
  await form.getByRole("button", { name: "Мойка", exact: true }).click();
  await expenseAmount(page).fill("640");
  await expenseSave(page).click();
  await expect(page.locator(".toast-pill")).toContainText("Сохранено на устройстве");
  await expect.poll(() => posts.length).toBeGreaterThan(0);

  await openGarage(page, account + 5_000);
  posts.length = 0;
  await page.reload();
  await expect(page.getByRole("tabpanel", { name: "Авто", exact: true })).toBeVisible();
  await expect(page.locator(".offline-banner")).toHaveCount(0);
  expect(posts).toEqual([]);

  await page.unroute(endpoint);
  await openGarage(page, account);
  await expect.poll(async () => {
    const expenses = await (await page.request.get(`${path}/expenses?month=2026-12`)).json();
    return expenses.items.map((item: { amountKopecks: number }) => item.amountKopecks);
  }, { timeout: 15_000 }).toEqual([64_000]);
});

test("a due retry waits quietly after another tab switches the account", async ({ page }) => {
  await openGarage(page, 742630000);
  await page.route("**/api/v1/cars/*/expenses", route =>
    route.request().method() === "POST" ? route.abort("connectionreset") : route.fallback());
  const form = await openExpense(page);
  await form.getByRole("button", { name: "Мойка", exact: true }).click();
  await expenseAmount(page).fill("640");
  await expenseSave(page).click();
  await expect(page.locator(".toast-pill")).toContainText("Сохранено на устройстве");
  // Writing from this tab raises no storage event, like a session refresh that has not finished.
  await page.evaluate(() => {
    localStorage.setItem("checkin:browser-account", "999999999");
    const original = IDBObjectStore.prototype.getAll;
    const counter = window as unknown as { queueReads: number };
    counter.queueReads = 0;
    IDBObjectStore.prototype.getAll = function (...args) {
      counter.queueReads++;
      return original.apply(this, args);
    };
  });
  await page.clock.setFixedTime(new Date(fixedTime.getTime() + 24 * 60 * 60_000));
  await page.evaluate(() => window.dispatchEvent(new Event("pageshow")));
  await page.waitForTimeout(1_500);
  const reads = await page.evaluate(() => (window as unknown as { queueReads: number }).queueReads);
  expect(reads).toBeGreaterThan(0);
  expect(reads).toBeLessThan(20);
});
