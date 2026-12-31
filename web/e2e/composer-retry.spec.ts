import type { FileChooser, Page } from "@playwright/test";
import type { AttachmentListResponse, ExpenseListResponse, MobileRecords, OdometerListResponse, ServiceLogListResponse, Trip } from "../../shared/types.ts";
import { expect, getActiveCar, test } from "./garage.ts";

const mileage = 84312;
const image = "public/icons/icon-192.png";
const disconnected = /Нет связи с сервером/;

test.use({ timezoneId: "UTC" });

async function setup(page: Page, user: number) {
  await page.route("https://telegram.org/**", route => route.abort());
  await page.clock.setFixedTime(new Date());
  await expect(await page.request.post("/api/v1/auth/dev-login", { data: { telegramId: user + page.viewportSize()!.width } })).toBeOK();
  const { path } = await getActiveCar(page.request);
  await expect(await page.request.put(path + "/onboarding", { data: { name: "BMW 530i", odometerKm: mileage } })).toBeOK();
  return path;
}

async function read<T>(page: Page, path: string): Promise<T> {
  const response = await page.request.get(path);
  await expect(response).toBeOK();
  return response.json();
}

// Route.fetch omits disk-backed file bytes. Let the browser upload, then lose just the response.
async function forwardPosts(page: Page, path: string, loseFirst = false) {
  return page.evaluateHandle(({ path, loseFirst }) => {
    const requests: { key: string | null; body: Record<string, string>; file?: { name: string; type: string; bytes: number[] } }[] = [];
    const statuses: number[] = [];
    const send = window.fetch;
    window.fetch = async (input, options) => {
      const result = await send(input, options);
      if (options?.method !== "POST" || new URL(result.url).pathname !== path) return result;
      const key = new Headers(options.headers).get("Idempotency-Key");
      const body = options.body;
      if (body instanceof FormData) {
        const file = body.get("file");
        if (!(file instanceof File)) throw new Error("Expected an attachment");
        requests.push({ key, body: JSON.parse(String(body.get("payload"))),
          file: { name: file.name, type: file.type, bytes: Array.from(new Uint8Array(await file.arrayBuffer())) } });
      } else requests.push({ key, body: JSON.parse(String(body)) });
      statuses.push(result.status);
      if (loseFirst && statuses.length === 1) throw new TypeError("Connection reset");
      return result;
    };
    return { requests, statuses };
  }, { path, loseFirst });
}

async function openComposer(page: Page, action: "Создать запись" | "Новая запись" = "Создать запись") {
  await page.goto("/");
  await expect(page.locator(".auto-mileage")).toContainText(/84\s312/);
  await page.getByRole("button", { name: action, exact: true }).click();
  const editor = page.getByRole("dialog", { name: "Новая запись" });
  const review = page.getByRole("dialog", { name: "Проверка" });
  type Attachment = Parameters<FileChooser["setFiles"]>[0];
  return {
    attach: async (file: Attachment = image, dialog = editor) => {
      const picker = page.waitForEvent("filechooser");
      await dialog.getByRole("button", { name: "Прикрепить фото или PDF" }).click();
      await (await picker).setFiles(file);
    },
    choose: (kind: string) => editor.getByRole("combobox", { name: "Выбрать категорию" }).selectOption(kind),
    review,
    comment: review.getByRole("textbox", { name: "Комментарий", exact: true }),
    save: review.getByRole("button", { name: "Сохранить", exact: true }),
    retry: review.getByRole("button", { name: "Повторить", exact: true }),
    remove: review.getByRole("button", { name: "Убрать вложение", exact: true }),
  };
}

async function refreshFromServer(page: Page, elapsed = 60_000) {
  await page.clock.setFixedTime(new Date(await page.evaluate(() => Date.now()) + elapsed));
  await page.evaluate(() => window.dispatchEvent(new Event("visibilitychange")));
}

test("review and save a backdated oil change with one payment and one mileage reading", async ({ page }) => {
  const path = await setup(page, 797200000);
  const { review } = await openComposer(page);
  const yesterday = await page.evaluate(() => new Date(Date.now() - 86_400_000).toISOString().slice(0, 10));
  const next = page.getByRole("button", { name: "Далее", exact: true });
  await expect(next).toBeDisabled();
  await page.getByLabel("Текст записи").fill("   ");
  await expect(next).toBeDisabled();
  const muted = await next.evaluate(el => getComputedStyle(el).color);
  await page.getByLabel("Текст записи").fill("вчера поменял масло 6500 на 84700");
  await expect(next).toBeEnabled();
  await expect(next).not.toHaveCSS("color", muted);
  await next.click();
  await expect(review.getByLabel("Сумма, ₽")).toHaveValue("6500");
  await expect(review.getByLabel("Дата")).toHaveValue(yesterday);
  const reading = review.getByLabel("Пробег, км");
  await expect(reading).toHaveValue("84700");
  await reading.fill("84000");
  await review.getByLabel("Дата").fill(await page.evaluate(() => new Date().toISOString().slice(0, 10)));
  const continueToWork = review.getByRole("button", { name: "Далее", exact: true });
  await continueToWork.click();
  await expect(review.getByRole("alert")).toContainText("Допустимые показания");
  // The same reading is valid for an earlier day.
  await review.getByLabel("Дата").fill(yesterday);
  await continueToWork.click();
  const work = page.getByRole("dialog", { name: "Записать работу" });
  await work.getByRole("combobox", { name: "Расход", exact: true }).selectOption("new");
  await work.getByRole("button", { name: "Сохранить работу" }).click();
  await expect(work).toBeHidden();
  const { items } = await read<ExpenseListResponse>(page, path + "/expenses?month=" + yesterday.slice(0, 7));
  expect(items).toMatchObject([{ category: "service", amountKopecks: 650000, date: yesterday, odometerKm: 84000 }]);
  expect((await read<ServiceLogListResponse>(page, path + "/service-logs")).items).toMatchObject([{
    title: "поменял масло", doneDate: yesterday, odometerKm: 84000, expenseId: items[0]!.id,
  }]);
  const readings = await read<OdometerListResponse>(page, path + "/odometer");
  expect(readings.items.filter(item => item.odometerKm === 84000)).toHaveLength(1);
});

test("a quick expense with a receipt can be confirmed after a lost response and reload", async ({ page }) => {
  const path = await setup(page, 797211000);
  const { attach, choose, review, save, retry } = await openComposer(page);
  await attach();
  await choose("wash");
  await review.getByLabel("Сумма, ₽").fill("547");
  const attempts = await forwardPosts(page, path + "/expenses", true);
  await save.click();
  await expect(review.getByRole("alert")).toContainText(disconnected);
  await expect(retry).toBeVisible();
  expect((await attempts.jsonValue()).statuses).toEqual([201]);
  await page.reload();

  const toast = page.locator(".toast-pill");
  await toast.getByRole("button", { name: "Проверить расход" }).click();
  await expect(toast.getByRole("button", { name: "Изменить" })).toBeVisible();
  const list = await read<ExpenseListResponse>(page, path + "/expenses");
  expect(list.items).toHaveLength(1);
  expect(list.items[0]).toMatchObject({ amountKopecks: 54700, attachmentCount: 1 });
  await page.reload();
  await expect(page.locator(".auto-mileage")).toContainText(/84\s312/);
  await expect(toast.getByRole("button", { name: "Проверить расход" })).toHaveCount(0);
});

test("a fuel-only actor can enter a fill-up from Assistant without opening offline attachment pickers", async ({ page, context }) => {
  await setup(page, 797254000);
  for (const endpoint of ["/api/v1/cars", "/api/v1/auth/session"]) {
    await page.route(`**${endpoint}`, async route => {
      const response = await route.fetch();
      const body = await response.json();
      for (const car of body.cars ?? []) {
        car.accessRole = "fuel_only";
        car.writesAllowed = true;
      }
      await route.fulfill({ response, json: body });
    });
  }
  await page.goto("/");
  await page.getByRole("tab", { name: "Помощник", exact: true }).click();
  const add = page.getByRole("button", { name: "Добавить запись в журнал" });
  await add.click();
  const panel = page.getByRole("dialog", { name: "Добавить в журнал" });
  const manual = panel.getByRole("button", { name: "Новая запись" });
  await manual.click();
  const editor = page.getByRole("dialog", { name: "Новая запись" });
  await expect(editor.getByRole("group", { name: "Частые категории" }).getByRole("button", { name: "Мойка" })).toHaveCount(0);
  await expect(editor.getByRole("combobox", { name: "Выбрать категорию" }).locator("option:not([disabled])")).toHaveText(["Заправка"]);
  await editor.getByRole("button", { name: "Отмена", exact: true }).click();
  await add.click();
  await context.setOffline(true);
  await page.evaluate(() => window.dispatchEvent(new Event("offline")));
  await expect(panel.getByRole("button", { name: "Сфотографировать чек" })).toBeDisabled();
  await expect(panel.getByRole("button", { name: "Выбрать файл" })).toBeDisabled();
  await manual.click();
  await expect(editor.getByRole("button", { name: /Прикрепить фото или PDF/ })).toBeDisabled();
  const input = editor.getByRole("textbox", { name: "Текст записи" });
  await input.fill("Мойка 900");
  await editor.getByRole("button", { name: "Далее" }).click();
  await expect(editor.getByRole("alert")).toContainText("Не удалось распознать заправку");
  await input.fill("Заправил 30 л за 1800 ₽");
  await editor.getByRole("button", { name: "Далее" }).click();
  const review = page.getByRole("dialog", { name: "Проверка" });
  await expect(review.locator("select[name=kind] option")).toHaveText(["Заправка"]);
  await expect(review.getByLabel("Сумма, ₽")).toHaveValue("1800");
  await review.getByRole("button", { name: "Сохранить", exact: true }).click();
  await expect(review).toBeHidden();
  await expect(page.locator(".offline-banner")).toContainText("Ждёт отправки · 1");
});

test.describe("offline quick entry", () => {
  test.use({ serviceWorkers: "allow" });

  test("an expense with a 500-character Unicode comment saves offline and syncs", async ({ page, context }) => {
    const path = await setup(page, 797212000);
    const { choose, review, comment, save } = await openComposer(page);
    await page.waitForFunction(() => navigator.serviceWorker.controller !== null);
    await choose("wash");
    await review.getByLabel("Сумма, ₽").fill("537");
    const text = "а".repeat(498) + "🚗🧾";
    await comment.fill(text);
    await context.setOffline(true);
    await page.evaluate(() => window.dispatchEvent(new Event("offline")));
    await expect(page.locator(".app-canvas")).toHaveAttribute("data-has-offline", "true");
    await save.click();
    await expect(review).toBeHidden();
    await expect(page.locator(".offline-banner").getByRole("button", { name: "Очередь", exact: true })).toBeVisible();

    await context.setOffline(false);
    await page.evaluate(() => window.dispatchEvent(new Event("online")));
    await expect.poll(async () => (await read<ExpenseListResponse>(page, path + "/expenses")).items.map(item => item.comment))
      .toEqual([text]);
  });
});

test("a partial fill in quick entry is counted between the two full tanks", async ({ page }) => {
  const path = await setup(page, 797213000);
  await page.clock.setFixedTime(new Date("2026-12-15T12:00:00Z"));
  const addFullFill = async (date: string, odometerKm: number, liters: number) => {
    await expect(await page.request.post(path + "/expenses", {
      data: { category: "fuel", date, odometerKm, liters, amountKopecks: liters * 6000, isFullTank: true },
    })).toBeOK();
  };
  await addFullFill("2026-12-11", mileage, 45);
  const { review, choose, save } = await openComposer(page, "Новая запись");
  await choose("fuel");
  await review.getByLabel("Сумма, ₽").fill("900");
  await review.getByLabel("Объём, л").fill("15");
  await review.getByLabel("Пробег, км").fill("84562");
  await review.getByLabel("Дата").fill("2026-12-12");
  const tank = review.getByLabel("Бак после заправки");
  await expect(tank).toHaveValue("unknown");
  await tank.selectOption("partial");
  await save.click();
  await expect(review).toBeHidden();
  const { items } = await read<ExpenseListResponse>(page, path + "/expenses?month=2026-12");
  expect(items.find(item => item.liters === 15)).toMatchObject({ isFullTank: false, odometerKm: 84562 });

  await addFullFill("2026-12-13", 84812, 35);
  const history = await read<{ consumption: { litersPer100Km: number | null }[] }>(
    page, path + "/analytics/fuel?month=2026-12",
  );
  expect(history.consumption.filter(point => point.litersPer100Km !== null).map(point => point.litersPer100Km)).toEqual([10]);
});

test("расход с чеком повторяется с исходной поездкой и датой после потери ответа", async ({ page }) => {
  const path = await setup(page, 797210000);
  const start = async (name: string): Promise<Trip> => {
    const response = await page.request.post(path + "/trips", {
      headers: { "Idempotency-Key": name }, data: { name, odometerKm: mileage, budgetKopecks: 100000 },
    });
    await expect(response).toBeOK();
    return response.json();
  };
  const originalTrip = await start("first-drive");
  const { attach, choose, review, save, retry, remove } = await openComposer(page);
  await attach();
  await choose("wash");
  const membership = review.getByRole("checkbox", { name: "Добавить к активной поездке" });
  await membership.check();
  await review.getByLabel("Сумма, ₽").fill("500");
  await review.getByLabel("Пробег, км").fill(String(mileage));
  const expenseLog = await forwardPosts(page, path + "/expenses", true);
  await save.click();
  await expect(review.getByRole("alert")).toContainText(disconnected);
  await expect(remove).toBeDisabled();

  await expect(await page.request.post(path + "/trips/" + originalTrip.id + "/finish", { data: { odometerKm: mileage } })).toBeOK();
  const replacementTrip = await start("next-drive");
  await refreshFromServer(page, 86_400_000);
  await expect(page.locator(".road-now")).toContainText(replacementTrip.name);
  await expect(membership).toBeDisabled();
  await expect(membership).toBeChecked();
  await retry.click();
  await expect(review).toBeHidden();

  const expense = await expenseLog.jsonValue();
  expect(expense.statuses).toEqual([201, 200]);
  const [initial, repeated] = expense.requests;
  expect(initial).toMatchObject({ key: expect.any(String), body: { tripId: originalTrip.id }, file: { name: "icon-192.png" } });
  expect(repeated).toEqual(initial);
  const { items } = await read<ExpenseListResponse>(page, path + "/expenses?month=" + initial!.body.date!.slice(0, 7));
  expect(items).toMatchObject([{
    amountKopecks: 50000, tripId: originalTrip.id, odometerKm: mileage, date: initial!.body.date, attachmentCount: 1,
  }]);
  const receipts = await read<AttachmentListResponse>(page, path + "/attachments?expenseId=" + items[0]!.id);
  expect(receipts.items).toMatchObject([{ originalName: "icon-192.png" }]);
});

test("потерянный старт повторяется при уже активной поездке и не дублирует заметку с файлом", async ({ page }) => {
  const path = await setup(page, 797220000);
  const { attach, choose, review, comment, save, retry, remove } = await openComposer(page);
  await attach();
  await choose("trip");
  const name = "Казань — Уфа";
  const text = "Бронь гостиницы";
  await review.getByLabel("Маршрут").fill(name);
  await review.getByLabel("Бюджет, ₽").fill("4000");
  await comment.fill(text);
  const tripLog = await forwardPosts(page, path + "/trips", true);
  const noteLog = await forwardPosts(page, path + "/mobile-records/notes", true);
  await save.click();
  await expect(review.getByRole("alert")).toContainText(disconnected);
  await expect(page.locator(".road-now")).toContainText(name);
  expect((await noteLog.jsonValue()).requests).toHaveLength(0);
  await expect(await page.request.post(path + "/odometer", { data: { odometerKm: 84500 } })).toBeOK();
  await refreshFromServer(page);
  await expect(page.locator(".auto-mileage")).toContainText(/84\s500/);
  await expect(retry).toBeEnabled();
  await retry.click();
  await expect(review.getByRole("alert")).toContainText("Не удалось сохранить связанную заметку");
  await expect(comment).not.toBeEditable();
  await expect(remove).toBeDisabled();
  await retry.click();
  await expect(review).toBeHidden();

  const trip = await tripLog.jsonValue();
  const note = await noteLog.jsonValue();
  expect(trip.statuses).toEqual([201, 200]);
  expect(trip.requests[0]).toMatchObject({ key: expect.any(String), body: { name, odometerKm: mileage, budgetKopecks: 400000 } });
  expect(trip.requests[1]).toEqual(trip.requests[0]);
  expect(note.statuses).toEqual([201, 200]);
  expect(note.requests[0]).toMatchObject({ key: expect.any(String), body: { text }, file: { name: "icon-192.png" } });
  expect(note.requests[1]).toEqual(note.requests[0]);
  expect((await read<{ items: Trip[] }>(page, path + "/trips")).items).toMatchObject([{ name, startOdometerKm: mileage }]);
  const { notes } = await read<MobileRecords>(page, path + "/mobile-records");
  expect(notes).toMatchObject([{ text, fileName: "icon-192.png" }]);
  await expect(await page.request.get(path + "/mobile-records/notes/" + notes[0]!.id + "/file?download=1")).toBeOK();
});

test("после повтора пробега можно исправить отклонённую заметку и заменить её файл", async ({ page }) => {
  const path = await setup(page, 797230000);
  const { attach, choose, review, comment, save, retry, remove } = await openComposer(page);
  await attach({ name: "broken.png", mimeType: "image/png", buffer: Buffer.from("not an image") });
  await choose("odometer");
  const km = review.getByLabel("Пробег, км");
  await km.fill("84500");
  await comment.fill("Снимок одометра");
  const odometerLog = await forwardPosts(page, path + "/odometer", true);
  const noteLog = await forwardPosts(page, path + "/mobile-records/notes");
  await save.click();
  await expect(review.getByRole("alert")).toContainText(disconnected);
  await expect(comment).not.toBeEditable();
  await expect(remove).toBeDisabled();
  await expect(await page.request.post(path + "/odometer", { data: { odometerKm: 84700 } })).toBeOK();
  await refreshFromServer(page);
  await expect(page.locator(".auto-mileage")).toContainText(/84\s700/);
  await retry.click();
  await expect(review.getByRole("alert")).toContainText(/Не удалось сохранить связанную заметку.*Поддерживаются JPEG/);
  await expect(km).toHaveValue("84500");
  await expect(km).not.toBeEditable();
  await expect(review.getByLabel("Категория")).toBeDisabled();
  const corrected = "Снимок после поездки";
  await comment.fill(corrected);
  await remove.click();
  await attach(image, review);
  await save.click();
  await expect(review).toBeHidden();

  const odometer = await odometerLog.jsonValue();
  const note = await noteLog.jsonValue();
  expect(odometer.statuses).toEqual([201, 200]);
  expect(odometer.requests[0]).toMatchObject({ key: expect.any(String), body: { odometerKm: 84500 } });
  expect(odometer.requests[1]).toEqual(odometer.requests[0]);
  expect(note.statuses).toEqual([415, 201]);
  expect(note.requests[0]).toMatchObject({ file: { name: "broken.png" } });
  expect(note.requests[1]).toMatchObject({ body: { text: corrected }, file: { name: "icon-192.png" } });
  const readings = await read<OdometerListResponse>(page, path + "/odometer");
  expect(readings.items.filter(item => item.odometerKm === 84500)).toHaveLength(1);
  expect((await read<MobileRecords>(page, path + "/mobile-records")).notes).toMatchObject([{ text: corrected, fileName: "icon-192.png" }]);
});

test("быстрые категории и повтор используют только безопасные поля расхода", async ({ page }) => {
  const path = await setup(page, 797290000);
  const date = new Date().toISOString().slice(0, 10);
  await expect(await page.request.post(path + "/expenses", {
    data: { category: "service", amountKopecks: 85575, odometerKm: mileage, date, comment: "Полировка", source: "manual" },
  })).toBeOK();
  const { review, save, comment } = await openComposer(page, "Новая запись");
  const editor = page.getByRole("dialog", { name: "Новая запись" });
  const choices = editor.getByRole("group", { name: "Частые категории" });
  await expect(choices.getByRole("button", { name: "Сервис" })).toBeVisible();
  await choices.getByRole("button", { name: "Повторить последний расход" }).click();
  await expect(review.getByRole("spinbutton")).toHaveValue("855.75");
  await expect(comment).toHaveValue("Полировка");
  await save.click();
  const confirmDuplicate = review.getByRole("button", { name: "Всё верно, сохранить" });
  await expect(confirmDuplicate).toBeVisible();
  await confirmDuplicate.click();
  await expect(review).toBeHidden();
  const latest = (await read<ExpenseListResponse>(page, path + "/expenses")).items;
  expect(latest).toMatchObject([
    { category: "service", amountKopecks: 85575, odometerKm: null, attachmentCount: 0, date },
    { category: "service", amountKopecks: 85575, odometerKm: mileage, date },
  ]);
  expect(latest[0]?.id).not.toBe(latest[1]?.id);
});

test("фото одометра распознаётся локально и требует подтверждения", async ({ page }) => {
  const path = await setup(page, 797300000);
  const { choose, review, save } = await openComposer(page);
  await choose("odometer");
  const uploaded: string[] = [];
  page.on("request", request => {
    if (request.method() === "POST") uploaded.push(new URL(request.url()).pathname);
  });
  const imageData = await page.evaluate(() => {
    const canvas = document.createElement("canvas");
    canvas.width = 850;
    canvas.height = 236;
    const ctx = canvas.getContext("2d")!;
    ctx.fillStyle = "white";
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.fillStyle = "black";
    ctx.font = "bold 76px Arial";
    ctx.fillText("ODO 52414", 30, 95);
    ctx.fillText("mi", 30, 190);
    return canvas.toDataURL("image/png").split(",")[1]!;
  });
  const picker = page.waitForEvent("filechooser");
  await review.getByRole("button", { name: "Фото приборной панели" }).click();
  await (await picker).setFiles({ name: "dashboard.png", mimeType: "image/png", buffer: Buffer.from(imageData, "base64") });
  const confirm = review.getByRole("button", { name: "Подтвердить показание" });
  await expect(confirm).toBeVisible({ timeout: 25_000 });
  const input = review.getByRole("spinbutton", { name: "Пробег, км" });
  await expect(input).toHaveValue("");
  await confirm.click();
  await expect(input).toHaveValue("84352");
  await save.click();
  await expect(review).toBeHidden();
  const readings = await read<OdometerListResponse>(page, path + "/odometer");
  expect(readings.items[0]?.odometerKm).toBe(84352);
  expect(uploaded).toEqual([path + "/odometer"]);
});

test("после возврата из заметки можно дополнить её текст и сохранить одну запись", async ({ page }) => {
  const path = await setup(page, 797330000);
  const { choose, review, save } = await openComposer(page);
  await choose("note");
  const note = review.getByRole("textbox", { name: "Текст", exact: true });
  await note.fill("Запасной ключ");
  await review.getByRole("button", { name: "Назад", exact: true }).click();
  const editor = page.getByRole("dialog", { name: "Новая запись" });
  const entry = editor.getByRole("textbox", { name: "Текст записи" });
  await expect(entry).toHaveValue("Запасной ключ");
  const next = editor.getByRole("button", { name: "Далее", exact: true });
  await expect(next).toBeEnabled();
  await next.click();
  await expect(note).toHaveValue("Запасной ключ");
  await note.fill("Запасной ключ в гараже");
  await page.keyboard.press("Escape");
  await expect(entry).toHaveValue("Запасной ключ в гараже");
  await entry.press("End");
  await page.keyboard.insertText(", ящик 5");
  await next.click();
  await expect(note).toHaveValue("Запасной ключ в гараже, ящик 5");
  await save.click();
  await expect(review).toBeHidden();
  expect((await read<MobileRecords>(page, path + "/mobile-records")).notes).toMatchObject([{ text: "Запасной ключ в гараже, ящик 5" }]);
});

test("повтор заправки сохраняет правки и показывает допустимый пробег рядом с полем", async ({ page }) => {
  const path = await setup(page, 797314000);
  await expect(await page.request.post(path + "/expenses", {
    data: { category: "fuel", amountKopecks: 274000, liters: 40, date: new Date().toISOString().slice(0, 10) },
  })).toBeOK();
  const { review, save } = await openComposer(page, "Новая запись");
  await page.evaluate(() => { document.documentElement.style.fontSize = "160%"; });
  const repeat = page.getByRole("button", { name: "Повторить последнюю заправку" });
  await repeat.click();
  const amount = review.getByLabel("Сумма, ₽");
  const station = review.getByLabel("АЗС");
  await amount.fill("4250");
  await station.fill("Северная");
  await review.getByRole("button", { name: "Назад" }).click();
  await repeat.click();
  await expect(amount).toHaveValue("4250");
  await expect(station).toHaveValue("Северная");
  const mileage = review.getByLabel("Пробег, км");
  await mileage.fill("40");
  await save.click();
  await expect(mileage).toBeFocused();
  await expect(mileage).toHaveAccessibleDescription(/Допустимые показания/);
  await expect(mileage).toBeInViewport({ ratio: 1 });
  await expect(review.getByRole("alert")).toBeInViewport({ ratio: 1 });
});

test("при изменении текста подставляется только выбранная правка", async ({ page }) => {
  await setup(page, 797315000);
  const { review } = await openComposer(page);
  const text = page.getByLabel("Текст записи");
  const next = page.getByRole("button", { name: "Далее", exact: true });
  await text.fill("Заправка 2200");
  await next.click();
  const amount = review.getByLabel("Сумма, ₽");
  const station = review.getByLabel("АЗС");
  await amount.fill("2420");
  await station.fill("Северная");
  await review.getByRole("button", { name: "Назад" }).click();
  await text.fill("Заправка 2300 руб 32 л");
  await next.click();
  await expect(amount).toHaveValue("2420");
  await expect(station).toHaveValue("Северная");
  await expect(review.locator('[name="liters"]')).toHaveValue("32");
  await review.getByRole("button", { name: "Подставить «2300» из текста" }).click();
  await expect(amount).toHaveValue("2300");
  await expect(station).toHaveValue("Северная");
});

test("возврат из повтора не переносит старую сумму в новый расход", async ({ page }) => {
  const path = await setup(page, 797310000);
  const date = new Date().toISOString().slice(0, 10);
  await expect(await page.request.post(path + "/expenses", {
    data: { category: "service", amountKopecks: 85575, date, source: "manual" },
  })).toBeOK();
  const { review, save } = await openComposer(page, "Новая запись");
  const editor = page.getByRole("dialog", { name: "Новая запись" });
  await editor.getByRole("button", { name: "Повторить последний расход" }).click();
  await expect(review.getByRole("spinbutton")).toHaveValue("855.75");
  await review.getByRole("button", { name: "Назад", exact: true }).click();
  await editor.getByRole("textbox").fill("Мойка 250");
  await editor.getByRole("button", { name: "Далее", exact: true }).click();
  await expect(review.getByRole("combobox")).toHaveValue("wash");
  await expect(review.getByRole("spinbutton")).toHaveValue("250");
  await save.click();
  await expect(review).toBeHidden();
  expect((await read<ExpenseListResponse>(page, path + "/expenses")).items[0]?.amountKopecks).toBe(25000);
});

test("новый замер Home Assistant не стирает незаписанный пробег", async ({ page }) => {
  const path = await setup(page, 797320000);
  await page.clock.install();
  await page.goto("/");
  await expect(page.locator(".auto-mileage")).toContainText(/84\s312/);
  await page.getByRole("button", { name: /^Пробег/ }).click();
  const sheet = page.getByRole("dialog", { name: "Автомобиль" });
  const input = sheet.getByLabel("Текущий пробег в километрах");
  await expect(input).toBeVisible();
  await input.fill("84600");
  const token = await page.request.post(path + "/automation-tokens", {
    data: { name: "Home Assistant", scope: "odometer" },
  });
  await expect(token).toBeOK();
  const { token: secret } = await token.json();
  const captured = await page.request.post("/api/v1/hooks/odometer", {
    headers: { Authorization: `Bearer ${secret}`, "Idempotency-Key": "draft-poll" },
    data: { odometerKm: "84900", observedAt: new Date(Date.now() + 1000).toISOString() },
  });
  await expect(captured).toBeOK();
  await page.clock.fastForward(61_000);
  await expect(sheet.getByText("Последний замер Home Assistant", { exact: false })).toBeVisible();
  await expect(page.locator(".auto-mileage")).toContainText(/84\s900/);
  await expect(input).toHaveValue("84600");
});
