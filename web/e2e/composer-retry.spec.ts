import type { FileChooser, Page } from "@playwright/test";
import type { AttachmentListResponse, ExpenseListResponse, MobileRecords, OdometerListResponse, Trip } from "../../shared/types.ts";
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

async function openComposer(page: Page) {
  await page.goto("/");
  await expect(page.locator(".auto-mileage")).toContainText(/84\s312/);
  await page.getByRole("button", { name: "Новая запись", exact: true }).click();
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
  const expenseLog = await forwardPosts(page, path + "/expenses", true);
  await save.click();
  await expect(review.getByRole("status")).toContainText(disconnected);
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
    amountKopecks: 50000, tripId: originalTrip.id, date: initial!.body.date, attachmentCount: 1,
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
  await expect(review.getByRole("status")).toContainText(disconnected);
  await expect(page.locator(".road-now")).toContainText(name);
  expect((await noteLog.jsonValue()).requests).toHaveLength(0);
  await expect(await page.request.post(path + "/odometer", { data: { odometerKm: 84500 } })).toBeOK();
  await refreshFromServer(page);
  await expect(page.locator(".auto-mileage")).toContainText(/84\s500/);
  await expect(retry).toBeEnabled();
  await retry.click();
  await expect(review.getByRole("status")).toContainText("Не удалось сохранить связанную заметку");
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
  await expect(review.getByRole("status")).toContainText(disconnected);
  await expect(comment).not.toBeEditable();
  await expect(remove).toBeDisabled();
  await expect(await page.request.post(path + "/odometer", { data: { odometerKm: 84700 } })).toBeOK();
  await refreshFromServer(page);
  await expect(page.locator(".auto-mileage")).toContainText(/84\s700/);
  await retry.click();
  await expect(review.getByRole("status")).toContainText(/Не удалось сохранить связанную заметку.*Поддерживаются JPEG/);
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
