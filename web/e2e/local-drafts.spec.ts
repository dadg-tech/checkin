import type { Page } from "@playwright/test";
import type { SessionResponse } from "../../shared/types.ts";
import { expect, getActiveCar, openCompactMore, openProfile, test } from "./garage.ts";

const time = new Date("2026-12-12T12:00:00Z");

async function setup(page: Page, account: number, enabled = true) {
  await page.route("https://telegram.org/**", route => route.abort());
  await page.clock.install({ time });
  const telegramId = account === 987654322 ? account : account + page.viewportSize()!.width;
  await expect(await page.request.post("/api/v1/auth/dev-login", { data: { telegramId } })).toBeOK();
  const { path, car } = await getActiveCar(page.request);
  await page.goto("/");
  const add = page.getByRole("button", { name: "Заправка", exact: true });
  const form = page.getByRole("dialog", { name: "Новый расход" });
  const offer = form.getByRole("region", { name: "Незавершённый расход" });
  const resume = offer.getByRole("button", { name: "Продолжить" });
  const amount = form.getByLabel(/Сумма в рублях/);
  const liters = form.getByLabel("Литры", { exact: true });
  const odometer = form.getByLabel("Пробег, км");
  const save = form.getByRole("button", { name: "Сохранить", exact: true });
  const toggle = page.getByRole("switch", { name: /Сохранять незавершённые расходы на этом устройстве в течение 30 минут/ });
  if (enabled) {
    const profile = await openProfile(page);
    await toggle.click();
    await profile.getByRole("button", { name: "Готово" }).click();
  }
  async function fuel() {
    await add.click();
    await amount.fill("2520");
    await liters.fill("40");
    await odometer.fill("84720");
  }
  async function records() {
    const response = await page.request.get(`${path}/expenses?month=2026-12`);
    await expect(response).toBeOK();
    return (await response.json()).items;
  }
  return { path, car, add, form, amount, liters, odometer, offer, resume, save, fuel, records };
}

function drafts(page: Page) {
  return page.evaluate(() => Object.keys(localStorage)
    .filter(key => key.startsWith("checkin:expense:add:")).map(key => localStorage.getItem(key)));
}

test("после перезагрузки только Продолжить возвращает показания, флаги, дату и цену", async ({ page }) => {
  const { add, form, amount, liters, odometer, offer, resume, save, fuel, records } = await setup(page, 752010000);
  await fuel();
  await openCompactMore(page);
  await form.getByLabel("Цена, ₽/л").fill("63");
  await form.getByLabel("Полный бак").uncheck();
  await form.getByLabel("Предыдущая заправка пропущена").check();
  await form.getByRole("button", { name: "Вчера" }).click();
  await form.getByLabel("Заметка").fill("АИ-95");
  await expect.poll(() => drafts(page)).toHaveLength(1);
  await page.reload();
  await expect(add).toBeEnabled();
  await page.clock.fastForward(5 * 60_000);
  await add.click();
  await expect(offer).toContainText(/Заправка · 2\s520\s₽ · 5 минут назад/);
  await expect(amount).toHaveValue("");
  await expect(liters).toHaveValue("");
  await expect(odometer).toHaveValue("");
  await expect(form.getByLabel("Полный бак")).toBeChecked();
  await openCompactMore(page);
  await expect(form.getByLabel("Заметка")).toHaveValue("");
  await expect(form.getByLabel("Дата расхода")).toHaveValue("2026-12-12");
  expect(await records()).toEqual([]);
  await resume.click();
  await expect(offer).toHaveCount(0);
  await expect(amount).toHaveValue("2520");
  await expect(liters).toHaveValue("40");
  await expect(odometer).toHaveValue("84720");
  await openCompactMore(page);
  await expect(form.getByLabel("Цена, ₽/л")).toHaveValue("63");
  await expect(form.getByLabel("Заметка")).toHaveValue("АИ-95");
  await expect(form.getByLabel("Дата расхода")).toHaveValue("2026-12-11");
  await expect(form.getByLabel("Полный бак")).not.toBeChecked();
  await expect(form.getByLabel("Предыдущая заправка пропущена")).toBeChecked();
  await save.click();
  await expect(form).toBeHidden();
  expect(await records()).toMatchObject([{
    amountKopecks: 252000, liters: 40, odometerKm: 84720, isFullTank: false,
    missedPrevious: true, date: "2026-12-11", comment: "АИ-95",
  }]);
  await page.reload();
  await add.click();
  await expect(offer).toHaveCount(0);
  expect(await drafts(page)).toEqual([]);
});

test("другая покупка на 1 800 ₽ не наследует данные и не затирает черновик", async ({ page }) => {
  const { add, form, fuel, amount, liters, odometer, offer, resume, save, records } = await setup(page, 752012000);
  await fuel();
  await page.reload();
  await add.click();
  await amount.fill("1800");
  await expect.poll(() => drafts(page)).toHaveLength(2);
  await resume.click();
  await expect(offer).toContainText("Заменить текущий ввод?");
  await expect(amount).toHaveValue("1800");
  await expect(liters).toHaveValue("");
  await offer.getByRole("button", { name: "Назад" }).click();
  await save.click();
  await expect(form).toBeHidden();
  expect(await records()).toMatchObject([{ amountKopecks: 180000, liters: null, odometerKm: null }]);
  await page.reload();
  await add.click();
  await amount.fill("2520");
  await resume.click();
  await offer.getByRole("button", { name: "Заменить" }).click();
  await expect(liters).toHaveValue("40");
  await expect(odometer).toHaveValue("84720");
  await save.click();
  await expect(form).toBeHidden();
  expect(await records()).toMatchObject([{ amountKopecks: 252000, liters: 40, odometerKm: 84720 }, { amountKopecks: 180000 }]);
  expect(await drafts(page)).toEqual([]);
});

test("потерянный после записи ответ простой формы уходит в очередь без черновика", async ({ page }) => {
  const { path, form, fuel, save, records } = await setup(page, 752014000);
  const attempts: { key: string | undefined; body: string | null }[] = [];
  await page.route(`${path}/expenses`, async route => {
    const request = route.request();
    if (request.method() !== "POST") return route.continue();
    attempts.push({ key: request.headers()["idempotency-key"], body: request.postData() });
    if (attempts.length > 1) return route.continue();
    expect((await route.fetch()).status()).toBe(201);
    await route.abort("connectionreset");
  });
  await fuel();
  await save.click();
  await expect(form).toBeHidden();
  await expect(page.locator(".toast-pill")).toContainText("Сохранено на устройстве");
  await expect.poll(() => attempts.length).toBe(2);
  expect(attempts[0]?.key).toBeTruthy();
  expect(attempts.map(item => item.key)).toEqual([attempts[0]?.key, attempts[0]?.key]);
  expect(JSON.parse(attempts[1]!.body!)).toEqual(JSON.parse(attempts[0]!.body!));
  await expect.poll(records).toHaveLength(1);
  expect(await drafts(page)).toEqual([]);
});

test("скрытие страницы сбрасывает debounce, заметки и вложения остаются вне хранилища", async ({ page }) => {
  const { form, add, amount, resume, offer, records } = await setup(page, 752018000);
  await add.click();
  await openCompactMore(page);
  await form.getByLabel("Чек или смета").setInputFiles({
    name: "private-document.pdf", mimeType: "application/pdf", buffer: Buffer.from("%PDF-1.5\n%%EOF"),
  });
  await expect(form.getByRole("button", { name: "Отправить чек" })).toBeVisible();
  await form.getByLabel("Заметка").fill("Номер карты 1234");
  await form.getByRole("button", { name: "Изменить", exact: true }).click();
  await form.getByRole("button", { name: "Мойка" }).click();
  await amount.fill("780,");
  await page.evaluate(() => {
    Object.defineProperty(document, "hidden", { configurable: true, value: true });
    document.dispatchEvent(new Event("visibilitychange"));
    Reflect.deleteProperty(document, "hidden");
  });
  const saved = await drafts(page);
  expect(saved).toHaveLength(1);
  expect(saved[0]).toContain("780,");
  expect(saved[0]).not.toMatch(/Номер карты|comment|file|token|private-document|pdf/i);
  await page.reload();
  await add.click();
  await expect(offer).toContainText("Мойка");
  await resume.click();
  await expect(amount).toHaveValue("780,");
  await openCompactMore(page);
  await expect(form.getByLabel("Заметка")).toHaveValue("");
  await expect(form.getByRole("button", { name: "Отправить чек" })).toHaveCount(0);
  await expect(form.getByRole("button", { name: "Мойка" })).toHaveAttribute("aria-pressed", "true");
  expect(await records()).toEqual([]);
});

test("первый запуск после обновления сохраняет только данные активного аккаунта", async ({ page }) => {
  const { car, fuel } = await setup(page, 752024000);
  const session: SessionResponse = await (await page.request.get("/api/v1/auth/session")).json();
  const userId = session.user!.id;
  const oldId = userId + 1;
  await fuel();
  await expect.poll(() => drafts(page)).toHaveLength(1);
  const original = await drafts(page);
  await page.evaluate(({ userId, oldId, carId }) => {
    const activeKey = Object.keys(localStorage).find(key => key.startsWith(`checkin:expense:add:${userId}:`))!;
    const oldKey = activeKey.replace(`checkin:expense:add:${userId}:`, `checkin:expense:add:${oldId}:`);
    const activeDraft = JSON.parse(localStorage.getItem(activeKey)!);
    localStorage.setItem(oldKey, JSON.stringify({ ...activeDraft, userId: oldId }));
    localStorage.setItem(`checkin:expense-drafts:${oldId}`, "1");
    localStorage.setItem(`checkin:car:${oldId}`, String(carId + 1));
    localStorage.removeItem("checkin:browser-account");
    sessionStorage.removeItem("checkin:browser-account");
    sessionStorage.setItem("checkin:pending-transfer", "a".repeat(43));
  }, { userId, oldId, carId: car.id });

  await page.goto("/?transfer=1");
  await expect(page.getByRole("tab", { name: "Расходы" })).toBeVisible();
  await expect(page).toHaveURL(/\/$/);
  expect(await drafts(page)).toEqual(original);
  expect(await page.evaluate(({ userId, oldId }) => ({
    consent: localStorage.getItem(`checkin:expense-drafts:${userId}`),
    car: localStorage.getItem(`checkin:car:${userId}`),
    oldConsent: localStorage.getItem(`checkin:expense-drafts:${oldId}`),
    oldCar: localStorage.getItem(`checkin:car:${oldId}`),
    transfer: sessionStorage.getItem("checkin:pending-transfer"),
  }), { userId, oldId })).toEqual({ consent: "1", car: String(car.id), oldConsent: null, oldCar: null, transfer: null });
});

for (const transition of ["выходе", "смене аккаунта"] as const) {
  test(`при ${transition} удаляются черновики и секрет передачи истории`, async ({ page }) => {
    const { car, form, fuel } = await setup(page, 752020000);
    const session: SessionResponse = await (await page.request.get("/api/v1/auth/session")).json();
    const userId = session.user!.id;
    await fuel();
    await expect.poll(() => drafts(page)).toHaveLength(1);
    await page.keyboard.press("Escape");
    await expect(form).toBeHidden();
    await page.evaluate(({ userId, carId }) => {
      localStorage.setItem(`checkin:car:${userId}`, String(carId));
      localStorage.setItem("checkin_theme_pref", "light");
      sessionStorage.setItem("checkin:pending-transfer", "a".repeat(43));
    }, { userId, carId: car.id });

    if (transition === "выходе") {
      const otherTab = await page.context().newPage();
      try {
        await otherTab.route("https://telegram.org/**", route => route.abort());
        await otherTab.goto("/");
        await expect(otherTab.getByRole("tab", { name: "Расходы" })).toBeVisible();
        await otherTab.evaluate(() => sessionStorage.setItem("checkin:pending-transfer", "a".repeat(43)));
        const profile = await openProfile(page);
        await profile.getByRole("button", { name: "Выйти", exact: true }).click();
        await expect(page.getByRole("button", { name: "Локальный вход (dev)" })).toBeVisible();
        await expect(otherTab.getByRole("button", { name: "Локальный вход (dev)" })).toBeVisible();
        expect(await otherTab.evaluate(() => sessionStorage.getItem("checkin:pending-transfer"))).toBeNull();
      } finally {
        await otherTab.close();
      }
    } else {
      let transferRequests = 0;
      page.on("request", request => {
        if (request.url().endsWith("/api/v1/history-transfers/preview")) transferRequests++;
      });
      await page.goto("/robots.txt");
      await expect(await page.request.post("/api/v1/auth/dev-login", {
        data: { telegramId: 752022000 + page.viewportSize()!.width },
      })).toBeOK();
      const otherTab = await page.context().newPage();
      try {
        await otherTab.route("https://telegram.org/**", route => route.abort());
        await otherTab.goto("/");
        await expect(otherTab.getByRole("tab", { name: "Расходы" })).toBeVisible();
      } finally {
        await otherTab.close();
      }
      await page.goto("/?transfer=1");
      await expect(page.getByRole("tab", { name: "Расходы" })).toBeVisible();
      await expect(page).toHaveURL(/\/$/);
      expect(transferRequests).toBe(0);
    }

    expect(await drafts(page)).toEqual([]);
    expect(await page.evaluate(userId => ({
      consent: localStorage.getItem(`checkin:expense-drafts:${userId}`),
      car: localStorage.getItem(`checkin:car:${userId}`),
      theme: localStorage.getItem("checkin_theme_pref"),
      transfer: sessionStorage.getItem("checkin:pending-transfer"),
    }), userId)).toEqual({ consent: null, car: null, theme: "light", transfer: null });
  });
}

test("выход в другой вкладке во время загрузки интерфейса отменяет ранний ответ сессии", async ({ page }) => {
  await page.route("https://telegram.org/**", route => route.abort());
  await expect(await page.request.post("/api/v1/auth/dev-login", { data: { telegramId: 752025001 } })).toBeOK();
  const reads: string[] = [];
  page.on("request", request => {
    const path = new URL(request.url()).pathname;
    if (path.startsWith("/api/v1/cars")) reads.push(path);
  });
  let release!: () => void;
  const hold = new Promise<void>(resolve => { release = resolve; });
  await page.route("**/assets/SessionGate-*.js", async route => {
    await hold;
    await route.continue();
  });
  const session = page.waitForResponse("**/api/v1/auth/session");
  const gate = page.waitForRequest("**/assets/SessionGate-*.js");
  try {
    await page.goto("/", { waitUntil: "commit" });
    await gate;
    expect((await (await session).json()).authenticated).toBe(true);
    await expect(await page.request.post("/api/v1/auth/logout")).toBeOK();
    await page.evaluate(() => window.dispatchEvent(new StorageEvent("storage", {
      key: "checkin:browser-account", oldValue: "1", newValue: null,
    })));
  } finally {
    release();
  }
  await expect(page.getByRole("button", { name: "Локальный вход (dev)" })).toBeVisible();
  expect(reads).toEqual([]);
});
