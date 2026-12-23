import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import type { Page } from "@playwright/test";
import { expect, getActiveCar, test } from "./garage.ts";
import type { AttachmentListResponse, CompleteMaintenanceResponse, Expense, MaintenanceItem, MonthlySummaryResponse } from "../../shared/types.ts";
import { formatKopecks } from "../src/lib/money.ts";

const receiptImage = readFileSync(new URL("../public/icons/icon-192.png", import.meta.url));

async function signIn(page: Page, telegramId: number) {
  await expect(await page.request.post("/api/v1/auth/dev-login", { data: { telegramId } })).toBeOK();
  await page.goto("/");
  await expect(page.getByRole("tab", { name: "Главная" })).toBeVisible();
}

function manageTemplates(page: Page) {
  return page.getByRole("button", { name: "Шаблоны", exact: true });
}

test.beforeEach(async ({ page }) => {
  // The production Go API handles auth and data. No external SDK is needed for dev login.
  await page.route("https://telegram.org/**", (route) => route.abort());
});

test("выбранная обложка уступает место личному фото и возвращается после удаления", async ({ page }) => {
  await expect(await page.request.post("/api/v1/auth/dev-login", {
    data: { telegramId: 743210004 },
  })).toBeOK();
  const { path } = await getActiveCar(page.request);
  await expect(await page.request.patch(path, { data: { coverCatalogId: "3__3-series__g20-g21" } })).toBeOK();
  await page.route("**/assets/bmw-covers/v1/3__3-series__g20-g21/card.webp", route =>
    route.fulfill({ path: "public/icons/icon-192.png", contentType: "image/png" }));
  await page.goto("/");
  const card = page.getByRole("region", { name: "Карточка автомобиля" });
  const photo = card.locator("img");
  const catalogCover = /\/3__3-series__g20-g21\/card\.webp$/;
  const lights = card.getByRole("button", { name: "Подсветка фар на изображении" });
  await expect(photo).toHaveAttribute("src", catalogCover);
  await expect(lights).toHaveCount(0);
  await expect(page.getByRole("heading", { name: /Ваш гараж/ })).toHaveCount(0);
  await expect(page.locator("video")).toHaveCount(0);
  await card.getByRole("button", { name: "Добавить фото" }).click();
  const sheet = page.getByRole("dialog", { name: "Автомобиль" });
  await sheet.getByLabel("Выбрать фото").setInputFiles("public/icons/icon-192.png");
  await expect(sheet.getByText("Заменить фото")).toBeVisible();
  await page.reload();
  await expect(photo).toHaveAttribute("src", /\/api\/v1\/cars\/\d+\/photo\?(?:[^&]+&)*preview=1(?:&|$)/);
  await expect(page.locator("img[src*='/photo?']:not([src*='preview=1'])")).toHaveCount(0);
  await expect(photo).toHaveJSProperty("naturalWidth", 192);
  await expect(lights).toHaveCount(0);

  // Stored legacy photos can still lack a safe preview.
  const photoPreview = (url: URL) =>
    url.pathname === `${path}/photo` && url.searchParams.get("preview") === "1";
  await page.route(photoPreview, route =>
    route.fulfill({ status: 422, json: { error: { code: "preview_unavailable" } } }));
  await page.reload();
  await card.getByRole("button", { name: "Изменить фото" }).click();
  await expect(sheet.getByText("Предпросмотр недоступен. Можно скачать оригинал.")).toBeVisible();
  await expect(sheet.getByRole("link", { name: "Скачать оригинал" })).toHaveAttribute("href", /\/photo\?download=1$/);
  await page.unroute(photoPreview);
  await sheet.getByRole("button", { name: "Вернуть обложку каталога" }).click();
  await expect(sheet.getByText("Выбрать фото")).toBeVisible();
  await sheet.getByRole("button", { name: "Готово" }).click();
  await expect(photo).toHaveAttribute("src", catalogCover);
});

test("мобильная навигация и Telegram держат разделы и быстрый ввод внизу экрана", { tag: "@smoke" }, async ({ page }) => {
  await page.goto("/");
  await page.getByRole("button", { name: "Локальный вход (dev)" }).click();
  await expect(page.getByRole("tab", { name: "Главная" })).toBeVisible();
  const tabs = page.getByRole("tablist", { name: "Разделы гаража" });
  const viewport = page.viewportSize()!;
  if (viewport.width < 768) {
    const mobileTabBox = (await tabs.boundingBox())!;
    const mobileContentBox = (await page.getByRole("main").boundingBox())!;
    expect(mobileTabBox.y).toBeGreaterThanOrEqual(mobileContentBox.y + mobileContentBox.height);
    const mobileAdd = page.getByRole("button", { name: "Добавить расход", exact: true });
    expect((await mobileAdd.boundingBox())!.width).toBeGreaterThanOrEqual(44);
  } else {
    expect((await tabs.boundingBox())!.y).toBeLessThan(viewport.height / 2);
  }

  await page.addInitScript(() => {
    window.Telegram = {
      WebApp: {
        initData: "",
        version: "8.0",
        platform: "ios",
        safeAreaInset: { bottom: 32 },
        ready() {},
        expand() {},
      },
    };
  });
  await page.reload();

  const expenses = tabs.getByRole("tab", { name: "Расходы" });
  await expect(tabs.getByRole("tab")).toHaveText(["Главная", "Авто", /^Сервис/, "Расходы"]);
  await expenses.click();
  await expect(expenses).toHaveAttribute("aria-selected", "true");
  await expect(page.getByRole("tabpanel", { name: "Расходы" })).toBeVisible();

  const add = page.getByRole("contentinfo").getByRole("button", { name: "Добавить расход", exact: true });
  await expect(add).toBeInViewport();
  const tabBox = (await tabs.boundingBox())!;
  const expensesBox = (await expenses.boundingBox())!;
  const addBox = (await add.boundingBox())!;
  const contentBox = (await page.getByRole("main").boundingBox())!;
  expect(tabBox.y).toBeGreaterThanOrEqual(contentBox.y + contentBox.height);
  const tabRight = Math.round(tabBox.x + tabBox.width);
  const expensesRight = Math.round(expensesBox.x + expensesBox.width);
  expect(tabRight - expensesRight).toBe(1);
  expect(addBox.y).toBeGreaterThan(viewport.height - 110);
  expect(addBox.y + addBox.height).toBeLessThanOrEqual(viewport.height - 32);
  expect(addBox.width).toBeGreaterThanOrEqual(44);

  await add.press("Enter");
  const dialog = page.getByRole("dialog", { name: "Новый расход" });
  await expect(dialog.getByLabel(/Сумма в рублях/)).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  await expect(add).toBeFocused();

  const search = page.getByRole("searchbox", { name: "Поиск по расходам и ремонтам" });
  await search.focus();
  await page.evaluate((height) => {
    const viewport = window.visualViewport!;
    Object.defineProperty(viewport, "height", { value: height, configurable: true });
    viewport.dispatchEvent(new Event("resize"));
  }, viewport.height - 240);
  await expect(tabs).toBeHidden();
  await expect(search).toBeFocused();

  await search.blur();
  await expect(tabs).toBeInViewport();
});

test("QR чека заполняет черновик Telegram и сохраняется только после подтверждения", async ({ page }) => {
  await page.addInitScript(() => {
    const scans = [null, "https://example.com/", "t=20261115T2345&s=1233.45&fn=1234567890123456&i=42&fp=1234567890&n=1"];
    window.Telegram = {
      WebApp: {
        initData: "",
        version: "8.0",
        platform: "ios",
        ready() {},
        expand() {},
        isVersionAtLeast: () => true,
        showScanQrPopup(_params, callback) {
          const text = scans.shift();
          if (text) {
            callback(text);
          }
        },
      },
    };
  });
  await signIn(page, 743211000);

  const parsed: string[] = [];
  const posted: string[] = [];
  page.on("request", (request) => {
    if (request.method() !== "POST") {
      return;
    }
    const path = new URL(request.url()).pathname;
    if (path.endsWith("/receipts/parse-qr")) {
      parsed.push(request.postDataJSON().text);
    } else if (/\/cars\/\d+\/expenses$/.test(path)) {
      posted.push(path);
    }
  });

  await page.getByRole("button", { name: "Добавить расход", exact: true }).first().click();
  const dialog = page.getByRole("dialog", { name: "Новый расход" });
  const scan = dialog.getByRole("button", { name: "Сканировать QR чека" });
  const amount = dialog.getByLabel(/Сумма в рублях/);
  const date = dialog.getByLabel("Дата расхода");
  await expect(scan).toBeVisible();
  expect((await scan.boundingBox())!.height).toBeGreaterThanOrEqual(44);

  await amount.fill("19.99");
  const originalDate = await date.inputValue();
  await scan.press("Enter");
  await expect(amount).toHaveValue("19.99");

  const invalid = waitForPost(page, "receipts/parse-qr");
  await scan.click();
  expect((await invalid).status()).toBe(422);
  await expect(dialog.getByText(/введите.*вручную|не.*QR|QR.*не/i)).toBeVisible();
  await expect(amount).toHaveValue("19.99");
  await expect(date).toHaveValue(originalDate);
  expect(parsed).toEqual(["https://example.com/"]);

  await scan.click();
  await expect(amount).toHaveValue("1233.45");
  await expect(date).toHaveValue("2026-11-15");
  expect(parsed).toHaveLength(2);
  expect(posted).toHaveLength(0);

  await dialog.getByRole("button", { name: "ТО и ремонт", exact: true }).click();
  await amount.fill("1200,25");
  const saved = waitForPost(page, "expenses");
  await dialog.getByRole("button", { name: "Сохранить", exact: true }).click();
  const response = await saved;
  expect(response.status()).toBe(201);
  const expense: Expense = await response.json();
  expect(expense).toMatchObject({
    category: "service", amountKopecks: 120025, date: "2026-11-15", source: "qr", attachmentCount: 0,
  });
  await expect(dialog).toBeHidden();
});

test("QR на фото чека сохраняется с источником qr и вложением", async ({ page }) => {
  await signIn(page, 743211001);
  const { path } = await getActiveCar(page.request);
  await page.getByRole("button", { name: "Добавить расход", exact: true }).first().click();
  const dialog = page.getByRole("dialog", { name: "Новый расход" });
  await dialog.getByLabel("Чек или смета", { exact: true }).setInputFiles(
    fileURLToPath(new URL("../../server/internal/receipts/testdata/qr_receipt.jpg", import.meta.url)),
  );
  await expect(dialog.getByLabel(/Сумма в рублях/)).toHaveValue("1234.56");
  await expect(dialog.getByLabel("Дата расхода")).toHaveValue("2026-12-10");

  const saved = waitForPost(page, "expenses");
  await dialog.getByRole("button", { name: "Сохранить", exact: true }).click();
  const response = await saved;
  expect(response.status()).toBe(201);
  const expense: Expense = await response.json();
  expect(expense).toMatchObject({ source: "qr", amountKopecks: 123456, date: "2026-12-10" });
  await expect(dialog).toBeHidden();
  await expect(page.locator(".toast-pill .saved-check")).toBeVisible();
  const attachments = await page.request.get(`${path}/attachments?expenseId=${expense.id}`);
  await expect(attachments).toBeOK();
  const { items }: AttachmentListResponse = await attachments.json();
  expect(items.map(({ originalName }) => originalName)).toEqual(["qr_receipt.jpg"]);
});

test("подставляет данные с фото и сохраняет правки вместе с файлом", async ({ page }) => {
  await signIn(page, 743211002);
  const { path } = await getActiveCar(page.request);
  await page.route("**/api/v1/cars/*/receipts/recognize", (route) =>
    route.fulfill({ json: { amountKopecks: 123345, date: "2026-11-15" } }),
  );
  const created: string[] = [];
  page.on("request", (request) => {
    if (request.method() === "POST" && new URL(request.url()).pathname === `${path}/expenses`) {
      created.push(request.url());
    }
  });

  await page.getByRole("button", { name: "Добавить расход", exact: true }).first().click();
  const dialog = page.getByRole("dialog", { name: "Новый расход" });
  await expect(dialog.getByRole("button", { name: "Сканировать QR чека" })).toHaveCount(0);
  await dialog.getByLabel("Чек или смета", { exact: true }).setInputFiles({
    name: "смета.png", mimeType: "image/png", buffer: receiptImage,
  });
  const amount = dialog.getByLabel(/Сумма в рублях/);
  const date = dialog.getByLabel("Дата расхода");
  await expect(amount).toHaveValue("1233.45");
  await expect(date).toHaveValue("2026-11-15");
  await expect(dialog.getByText("Проверьте сумму, дату и категорию.")).toBeVisible();
  expect(created).toHaveLength(0);

  await dialog.getByRole("button", { name: "ТО и ремонт", exact: true }).click();
  await amount.fill("1200,25");
  await date.fill("2026-11-16");
  const saved = waitForPost(page, "expenses");
  await dialog.getByRole("button", { name: "Сохранить", exact: true }).click();
  const response = await saved;
  expect(response.status()).toBe(201);
  const expense: Expense = await response.json();
  expect(expense).toMatchObject({
    category: "service", amountKopecks: 120025, date: "2026-11-16", source: "photo",
  });
  await expect(dialog).toBeHidden();
  await expect(page.locator(".toast-pill .saved-check")).toBeVisible();
  const attachments = await page.request.get(`${path}/attachments?expenseId=${expense.id}`);
  await expect(attachments).toBeOK();
  const { items }: AttachmentListResponse = await attachments.json();
  expect(items).toHaveLength(1);
  expect(items[0]!.originalName).toBe("смета.png");
  const file = await page.request.get(items[0]!.fileUrl + "?download=1");
  await expect(file).toBeOK();
  expect(file.headers()["content-type"]).toBe("image/png");
});

test("делит чек, исключает личное и повторяет сохранение целиком после потери ответа", async ({ page }) => {
  await expect(await page.request.post("/api/v1/auth/dev-login", {
    data: { telegramId: 743210017 },
  })).toBeOK();
  const { path } = await getActiveCar(page.request);
  await page.goto("/");
  const readExpenses = async () => {
    const response = await page.request.get(`${path}/expenses?month=2026-10`);
    await expect(response).toBeOK();
    const { items }: { items: Expense[] } = await response.json();
    return items;
  };
  const lines = ["Дата 15.10.2026", "Бензин АИ-95 40 л 2400,50", "Кофе 150,00", "Омывайка 350", "Итого 2900,50"];
  const document = `%PDF-1.4\n1 0 obj\nstream\nBT (${lines.join(") Tj\n(")}) Tj ET\nendstream\nendobj\n%%EOF`;
  const uploads: string[] = [];
  page.on("request", (request) => {
    if (request.url().endsWith("/receipts/recognize")) uploads.push(request.url());
  });
  await page.getByLabel("Чек", { exact: true }).setInputFiles({
    name: "АЗС.pdf", mimeType: "application/pdf", buffer: Buffer.from(document),
  });
  const confirm = page.getByRole("button", { name: "Отправить чек" });
  await expect(confirm).toBeVisible();
  expect(uploads).toEqual([]);
  await confirm.click();
  const review = page.getByRole("dialog", { name: "Разбор чека" });
  const save = review.getByRole("button", { name: "Сохранить" });
  await expect(review.getByRole("status")).toContainText(/На машину2\s750,50\s₽/);
  await expect(review.getByText("Личное")).toBeVisible();
  await expect(review.getByLabel("Учесть Кофе")).not.toBeChecked();
  await expect(review.getByLabel("Литры, Бензин")).toHaveValue("40");
  await expect(review.getByLabel("Категория, Омывайка")).toHaveValue("other");
  await expect(review.getByLabel("Дата расхода")).toHaveValue("2026-10-15");
  expect(await review.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
  await review.getByLabel("Учесть Омывайка").press("Space");
  await review.getByLabel("Учесть Бензин").uncheck();
  await expect(save).toBeDisabled();
  await review.getByLabel("Учесть Бензин").check();
  await review.getByLabel("Учесть Омывайка").check();
  await review.getByLabel("Сумма в рублях, Омывайка").fill("349,99");
  await expect(save).toBeDisabled();
  await review.getByLabel(/Не учитывать остаток 0,01/).check();
  await expect(save).toBeEnabled();
  expect(await readExpenses()).toHaveLength(0);

  await loseFirstPostResponse(page, "receipts/expenses");
  await save.click();
  await expect(review.getByRole("alert")).toBeVisible();
  await expect(review.getByLabel("Учесть Кофе")).toBeDisabled();
  const retry = waitForPost(page, "receipts/expenses");
  await review.getByRole("button", { name: "Повторить" }).click();
  expect((await retry).status()).toBe(200);
  await expect(review).toBeHidden();
  await expect(page.locator(".toast-pill .saved-check")).toBeVisible();
  expect(await readExpenses()).toMatchObject([
    { category: "other", amountKopecks: 34999, comment: "Омывайка", attachmentCount: 0 },
    { category: "fuel", amountKopecks: 240050, liters: 40, comment: "Бензин АИ-95", attachmentCount: 1 },
  ]);
});

test("не подставляет весь чек при личных покупках или нечитаемых ценах", async ({ page }) => {
  await signIn(page, 743211003);
  const upload = { name: "АЗС.png", mimeType: "image/png", buffer: receiptImage };
  const responses = [
    { amountKopecks: 15000, date: null, items: [{ name: "Кофе", amountKopecks: 15000, personal: true }] },
    { amountKopecks: 290000, date: null, needsReview: true },
  ];
  await page.route("**/api/v1/cars/*/receipts/recognize", (route) => route.fulfill({ json: responses.shift() }));
  await page.getByLabel("Чек", { exact: true }).setInputFiles(upload);
  const review = page.getByRole("dialog", { name: "Разбор чека" });
  const save = review.getByRole("button", { name: "Сохранить" });
  await expect(review.getByLabel("Учесть Кофе")).not.toBeChecked();
  await expect(save).toBeDisabled();
  await review.getByRole("button", { name: "Назад" }).click();
  const single = page.getByRole("dialog", { name: "Новый расход" });
  await expect(single.getByLabel(/Сумма в рублях/)).toHaveValue("");
  await single.getByLabel("Заменить файл").setInputFiles(upload);
  await expect(review.getByText(/Введите цены покупок/)).toBeVisible();
  await review.getByLabel("Сумма в рублях, Позиция 1").fill("2400");
  await review.getByRole("button", { name: "Добавить позицию" }).click();
  await review.getByLabel("Сумма в рублях, Позиция 2").fill("350");
  await expect(save).toBeDisabled();
  await review.getByLabel(/Не учитывать остаток 150/).check();
  await expect(review.getByRole("status")).toContainText(/Исключено 150\s₽/);
  await expect(save).toBeEnabled();
  await page.keyboard.press("Escape");
  await expect(review).toBeHidden();
});

test("закрывает ТО с заказ-нарядом и повторяет отправку без дубля", async ({ page }, testInfo) => {
  await signIn(page, 743211004);
  const { car, path } = await getActiveCar(page.request);
  const date = "2026-10-15";
  const title = `Замена масла ${testInfo.project.name}`;
  const created = await page.request.post(`${path}/maintenance`, {
    data: { kind: "service", title, intervalMonths: 6, dueDate: date },
  });
  await expect(created).toBeOK();
  const item: MaintenanceItem = await created.json();
  const endpoint = `maintenance/${item.id}/complete`;
  await page.route("**/api/v1/cars/*/receipts/recognize", (route) =>
    route.fulfill({ json: { amountKopecks: 850099, date } }),
  );

  await page.goto(`/?car=${car.id}&tab=maintenance&item=${item.id}`);
  await page.getByRole("button", { name: "Отметить выполненным" }).click();
  const dialog = page.getByRole("dialog", { name: "Отметить работу" });
  await dialog.getByLabel("Заказ-наряд", { exact: true }).setInputFiles({
    name: "заказ-наряд.png", mimeType: "image/png", buffer: receiptImage,
  });
  const amount = dialog.getByLabel("Стоимость, ₽");
  const workDate = dialog.getByLabel("Дата работы");
  await expect(amount).toHaveValue("8500.99");
  await expect(workDate).toHaveValue(date);
  await amount.fill("8499,50");
  await workDate.fill("2026-10-16");

  // WebKit's intercepted multipart body omits the file bytes when replayed by route.fetch.
  const simulateLostResponse = testInfo.project.use.browserName === "chromium";
  if (simulateLostResponse) {
    await loseFirstPostResponse(page, endpoint);
  }
  const firstResponse = simulateLostResponse ? null : waitForPost(page, endpoint);
  await dialog.getByRole("button", { name: "Записать" }).click();
  let response;
  if (firstResponse) {
    response = await firstResponse;
    expect(response.status()).toBe(201);
  } else {
    await expect(dialog.getByRole("alert")).toBeVisible();
    await expect(dialog.getByLabel("Заменить файл")).toBeDisabled();
    const retry = waitForPost(page, endpoint);
    await dialog.getByRole("button", { name: "Повторить" }).click();
    response = await retry;
    expect(response.status()).toBe(200);
  }
  const saved: CompleteMaintenanceResponse = await response.json();
  expect(saved).toMatchObject({
    item: { dueDate: "2027-04-16" },
    log: { amountKopecks: 849950, doneDate: "2026-10-16", attachmentCount: 1 },
    expense: { amountKopecks: 849950, date: "2026-10-16" },
  });
  await expect(dialog).toBeHidden();

  const attachments = await page.request.get(`${path}/attachments?serviceLogId=${saved.log.id}`);
  await expect(attachments).toBeOK();
  const { items }: AttachmentListResponse = await attachments.json();
  expect(items).toHaveLength(1);
  expect(items[0]!.originalName).toBe("заказ-наряд.png");
  const file = await page.request.get(items[0]!.fileUrl + "?download=1");
  await expect(file).toBeOK();
  expect(file.headers()["content-type"]).toBe("image/png");
  const entries = await page.request.get(`${path}/expenses?month=2026-10`);
  await expect(entries).toBeOK();
  const data: { items: Expense[] } = await entries.json();
  expect(data.items.filter((entry) => entry.comment === title)).toHaveLength(1);
  await page.request.delete(`${path}/service-logs/${saved.log.id}`);
  if (saved.expense) {
    await page.request.delete(`${path}/expenses/${saved.expense.id}`);
  }
  await page.request.delete(`${path}/maintenance/${item.id}`);
});

test("показывает прогноз ТО только после двух замеров пробега в разные дни", async ({ page }) => {
  const session = await page.request.post("/api/v1/auth/dev-login", { data: { telegramId: 743211020 } });
  await expect(session).toBeOK();
  const { path } = await getActiveCar(page.request);
  const now = new Date();
  const dateAt = (offset: number) => {
    const date = new Date(now);
    date.setUTCDate(date.getUTCDate() + offset);
    return date.toISOString().slice(0, 10);
  };
  const title = "ТО по пробегу";
  const created = await page.request.post(`${path}/maintenance`, {
    data: { kind: "service", title, dueOdometerKm: 85500 },
  });
  await expect(created).toBeOK();
  const item: MaintenanceItem = await created.json();
  const expenseIds: number[] = [];
  const addReading = async (offset: number, odometerKm: number) => {
    const response = await page.request.post(`${path}/expenses`, {
      data: { category: "fuel", date: dateAt(offset), amountKopecks: 150000, odometerKm },
    });
    await expect(response).toBeOK();
    const expense: Expense = await response.json();
    expenseIds.push(expense.id);
  };

  try {
    await addReading(-60, 84000);
    await page.goto("/?tab=maintenance");
    const planned = page.getByRole("region", { name: "Регламент ТО" })
      .getByRole("button", { name: /^ТО по пробегу/ });
    await expect(planned).toContainText(/Осталось 1\s500\sкм/);
    await expect(planned.getByText(/По пробегу: примерно/)).toHaveCount(0);

    await addReading(-20, 85000);
    await page.goto("/?tab=maintenance");
    const row = page.getByRole("region", { name: "Ближайшие и просроченные" })
      .getByRole("button", { name: /^ТО по пробегу/ });
    await expect(row).toContainText(/Осталось 500\sкм/);
    await expect(planned).toHaveCount(0);
    await expect(row.locator("time")).toHaveAttribute("datetime", dateAt(20));
    await row.click();
    const detail = page.getByRole("dialog", { name: "Дело", exact: true });
    await expect(detail.getByText(/По пробегу: примерно/)).toBeVisible();
  } finally {
    await page.request.delete(`${path}/maintenance/${item.id}`);
    for (const id of expenseIds) {
      await page.request.delete(`${path}/expenses/${id}`);
    }
  }
});

test("сводка использует стоимость прошлой работы и сохраняет ожидаемую сумму", async ({ page }, testInfo) => {
  await signIn(page, 743211005);
  const { car, path } = await getActiveCar(page.request);
  const initial = await page.request.get(`${path}/summary`);
  await expect(initial).toBeOK();
  const { forecast: initialPlan }: MonthlySummaryResponse = await initial.json();
  if (!initialPlan) {
    throw new Error("В сводке отсутствует план трат");
  }

  const title = `ОСАГО ${testInfo.project.name}`;
  const dueDate = initialPlan.until;
  const created = await page.request.post(`${path}/maintenance`, {
    data: { kind: "document", title, dueDate },
  });
  await expect(created).toBeOK();
  const item: MaintenanceItem = await created.json();
  const completed = await page.request.post(`${path}/maintenance/${item.id}/complete`, {
    data: { doneDate: "2025-12-10", nextDueDate: dueDate, amountKopecks: 650025 },
  });
  await expect(completed).toBeOK();
  const saved: CompleteMaintenanceResponse = await completed.json();

  try {
    await page.goto(`/?car=${car.id}&tab=maintenance&item=${item.id}`);
    const dialog = page.getByRole("dialog", { name: "Дело", exact: true });
    const estimate = dialog.getByLabel("Ожидаемая сумма, ₽");
    await expect(dialog.getByText(/В прошлый раз 6\s500,25\s₽/)).toBeVisible();
    await expect(estimate).toHaveValue("");
    await dialog.getByRole("button", { name: "Отмена", exact: true }).click();
    const expenses = page.getByRole("tab", { name: "Расходы", exact: true });
    const analytics = page.getByRole("button", { name: "Аналитика", exact: true });
    await expenses.click();
    await analytics.click();
    const plan = page.getByRole("region", { name: "Копилка авто" });
    await expect(plan).toContainText(formatKopecks(Number((BigInt(initialPlan.totalKopecks) + 650025n + 2n) / 3n)));

    await page.goto(`/?car=${car.id}&tab=maintenance&item=${item.id}`);
    await estimate.fill("7200,50");
    await dialog.getByRole("button", { name: "Сохранить", exact: true }).click();
    await expect(dialog).toBeHidden();
    const schedule = page.getByRole("region", { name: /^(Ближайшие и просроченные|ОСАГО и документы)$/ });
    const documentRow = schedule.getByRole("button", { name: new RegExp(`^${title}`) });
    await expect(documentRow).toHaveCount(1);
    await expect(documentRow).toContainText(/Ожидается 7\s200,50\s₽/);
    await expenses.click();
    await analytics.click();
    await expect(plan).toContainText(formatKopecks(Number((BigInt(initialPlan.totalKopecks) + 720050n + 2n) / 3n)));

    await page.getByRole("tab", { name: "Сервис", exact: true }).click();
    await documentRow.click();
    await expect(estimate).toHaveValue("7200.50");
    await estimate.fill("");
    await dialog.getByRole("button", { name: "Сохранить", exact: true }).click();
    await expect(dialog).toBeHidden();
    await expenses.click();
    await analytics.click();
    await expect(plan).toContainText(formatKopecks(Number((BigInt(initialPlan.totalKopecks) + 650025n + 2n) / 3n)));
  } finally {
    await page.request.delete(`${path}/service-logs/${saved.log.id}`);
    if (saved.expense) {
      await page.request.delete(`${path}/expenses/${saved.expense.id}`);
    }
    await page.request.delete(`${path}/maintenance/${item.id}`);
  }
});

test("форма расхода прокручивается целыми секциями над клавиатурой", async ({ page }, testInfo) => {
  test.skip(!testInfo.project.use.isMobile, "Mobile keyboard layout");
  await signIn(page, 743211006);
  await page.getByRole("button", { name: "Добавить расход", exact: true }).first().click();
  const dialog = page.getByRole("dialog", { name: "Новый расход" });
  const heading = dialog.getByRole("heading");
  const amount = dialog.getByLabel(/Сумма в рублях/);
  await expect(amount).toBeFocused();

  const viewport = page.viewportSize()!;
  const resizeForKeyboard = async (height: number) => {
    if (testInfo.project.use.browserName === "chromium") {
      await page.setViewportSize({ width: viewport.width, height });
    } else {
      await page.evaluate((height) => {
        const viewport = window.visualViewport!;
        Object.defineProperty(viewport, "height", { value: height, configurable: true });
        viewport.dispatchEvent(new Event("resize"));
      }, height);
    }
    await expect.poll(() => dialog.evaluate((el) => el.getBoundingClientRect().bottom)).toBe(height);
  };

  const headingTop = (await heading.boundingBox())!.y;
  const amountHeight = (await amount.boundingBox())!.height;

  await resizeForKeyboard(350);
  await expect.poll(async () => (await heading.boundingBox())!.y).toBe(headingTop);
  await expect.poll(async () => (await amount.boundingBox())!.height).toBe(amountHeight);
  await expect(amount).toBeInViewport({ ratio: 1 });
  await amount.fill("850,50");
  await amount.blur();
  await resizeForKeyboard(viewport.height);
  await expect.poll(async () => (await heading.boundingBox())!.y).toBe(headingTop);
  await expect(amount).toHaveValue("850,50");

  await amount.focus();
  await resizeForKeyboard(350);
  await expect(dialog.getByText("Чек или смета", { exact: true })).toBeInViewport({ ratio: 1 });
  const date = dialog.getByLabel("Дата расхода");
  await date.scrollIntoViewIfNeeded();
  await expect(date).toBeInViewport({ ratio: 1 });

  await dialog.getByRole("button", { name: "Литры, пробег и заметка" }).click();
  const comment = dialog.getByLabel("Заметка");
  await comment.fill("Проверка на коротком экране");
  await expect(comment).toBeInViewport({ ratio: 1 });

  const save = dialog.getByRole("button", { name: "Сохранить", exact: true });
  await expect(save).toBeInViewport({ ratio: 1 });
  const saved = waitForPost(page, "expenses");
  await save.click();
  expect((await saved).status()).toBe(201);
  await expect(dialog).toBeHidden();
});

test("открывает по ссылке из бота расход из другого месяца", async ({ page }) => {
  await signIn(page, 743211007);
  const { car, path } = await getActiveCar(page.request);
  const created = await page.request.post(`${path}/expenses`, {
    data: { category: "wash", amountKopecks: 90000, date: "2025-02-11", comment: "Чек из Telegram" },
  });
  await expect(created).toBeOK();
  const { id } = await created.json();
  try {
    await page.goto(`/?car=${car.id}&expense=${id}&tab=journal`);
    await expect(page.getByRole("tab", { name: "Расходы" })).toHaveAttribute("aria-selected", "true");
    const record = page.getByRole("dialog", { name: "Редактировать запись" });
    await expect(record.getByLabel("Заметка")).toHaveValue("Чек из Telegram");
    await expect(record.getByLabel("Дата расхода")).toHaveValue("2025-02-11");
  } finally {
    await page.request.delete(`${path}/expenses/${id}`);
  }
});

test("редактирует запись из шаблона и безопасно повторяет отправку", async ({ page }, testInfo) => {
  const templateName = `АЗС-${testInfo.project.name}-${"д".repeat(32)}`;
  const expenseComment = `Заправка ${testInfo.project.name}`;
  await signIn(page, 743211008);
  const { path } = await getActiveCar(page.request);
  const summary = await page.request.get(`${path}/summary`);
  await expect(summary).toBeOK();
  const previous: MonthlySummaryResponse = await summary.json();

  await manageTemplates(page).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("button", { name: "+ Новый" }).click();
  const name = dialog.getByLabel("Название");
  const liters = dialog.getByLabel("Литры");
  await expect(name).toBeFocused();
  await name.fill(templateName);
  await dialog.getByLabel("Сумма, ₽").fill("1800");
  await dialog.getByLabel("Заметка").fill("АИ-95");
  const width = testInfo.project.use.viewport?.width ?? 320;
  await page.setViewportSize({ width, height: 350 });
  await liters.fill("0");
  await liters.press("Enter");
  const templateAlert = dialog.getByRole("alert");
  await expect(templateAlert).toHaveText("Проверьте количество литров");
  await expect(templateAlert).toBeInViewport();
  await expect(liters).toBeFocused();
  await expect(liters).toHaveAttribute("aria-invalid", "true");
  await liters.fill("30");

  await loseFirstPostResponse(page, "templates");
  const saveTemplate = dialog.getByRole("button", { name: "Сохранить", exact: true });
  await saveTemplate.click();
  await expect(templateAlert).toContainText("Связь прервалась");
  const templateRetry = waitForPost(page, "templates");
  await saveTemplate.click();
  expect((await templateRetry).status()).toBe(200);
  const savedTemplate = dialog.getByRole("group", { name: templateName, exact: true });
  await expect(savedTemplate).toHaveCount(1);
  await dialog.getByRole("button", { name: "Закрыть" }).click();

  await expect(page.getByRole("heading", { name: "Быстрые шаблоны" })).toHaveCount(0);
  await manageTemplates(page).click();
  const preset = savedTemplate.getByRole("button", { name: "Применить" });
  await expect.poll(() => savedTemplate.evaluate((el) => el.scrollWidth - el.clientWidth)).toBe(0);
  await preset.focus();
  await page.keyboard.press("Enter");
  const preview = page.getByRole("dialog", { name: "Новый расход" });
  const amount = preview.getByLabel(/Сумма в рублях/);
  const date = preview.getByLabel("Дата расхода");
  const today = new Date().toISOString().slice(0, 10);
  const editedDate = today.slice(0, 8) + (today.endsWith("-01") ? "02" : "01");
  await expect(amount).toHaveValue("1800");
  await expect(date).toHaveValue(today);
  await expect(preview.getByLabel("Литры")).toHaveValue("30");
  await expect(preview.getByLabel("Заметка")).toHaveValue("АИ-95");
  await expect(amount).toBeFocused();
  await expect.poll(() => amount.evaluate((el) =>
    el instanceof HTMLInputElement && el.selectionStart === 0 && el.selectionEnd === el.value.length,
  )).toBe(true);

  await page.keyboard.press("Escape");
  await expect(preview).toBeHidden();
  await expect(manageTemplates(page)).toBeFocused();
  await page.getByRole("tab", { name: "Расходы" }).click();
  await expect(page.getByRole("tabpanel").getByRole("button", { name: /АИ-95/ })).toHaveCount(0);
  await page.getByRole("tab", { name: "Главная" }).click();

  await manageTemplates(page).click();
  await preset.click();
  await amount.fill("1899,50");
  await date.fill(editedDate);
  await preview.getByLabel("Заметка").fill(expenseComment);

  // The server commits the first POST, but the browser loses its response.
  await loseFirstPostResponse(page, "expenses");
  const statuses: number[] = [];
  page.on("response", response => {
    if (response.request().method() === "POST" && new URL(response.url()).pathname.endsWith("/expenses")) {
      statuses.push(response.status());
    }
  });
  const save = preview.getByRole("button", { name: "Сохранить", exact: true });
  await amount.focus();
  await expect(save).toBeInViewport();
  const formArea = preview.locator(".sheet-body");
  await expect.poll(() => formArea.evaluate((el) => el.scrollWidth - el.clientWidth)).toBe(0);
  await save.click();
  await expect(preview).toBeHidden();
  await expect(page.locator(".toast-pill")).toContainText("Сохранено на устройстве");
  await page.locator(".offline-banner").getByRole("button", { name: "Очередь" }).click();
  const queue = page.getByRole("dialog", { name: "Очередь отправки" });
  const sendNow = queue.getByRole("button", { name: "Отправить сейчас" });
  if (await sendNow.isVisible().catch(() => false)) {
    await sendNow.click({ timeout: 5_000 }).catch(() => undefined);
  }
  await expect.poll(() => statuses.length, { timeout: 8_000 }).toBeGreaterThan(0);
  expect(statuses.at(-1)).toBe(200);
  await expect.poll(() => page.request.get(`${path}/expenses?month=${editedDate.slice(0, 7)}`).then(r => r.json()))
    .toMatchObject({ items: expect.arrayContaining([expect.objectContaining({ comment: expenseComment })]) });
  await queue.getByRole("button", { name: "Закрыть" }).click();
  await expect(queue).toBeHidden();

  await page.reload();
  await page.getByRole("tab", { name: "Расходы" }).click();
  const saved = page.getByRole("tabpanel").getByRole("button", { name: new RegExp(expenseComment) });
  await expect(saved).toHaveCount(1);
  await expect(saved).toContainText(/1\s899,50\s₽/);
  await saved.click();
  await expect(page.getByRole("dialog", { name: "Редактировать запись" }).getByLabel("Дата расхода"))
    .toHaveValue(editedDate);
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: "Аналитика", exact: true }).click();
  await expect(page.getByRole("region", { name: "Итог за месяц" })).toBeVisible();
  const updatedSummary = await page.request.get(`${path}/summary`);
  await expect(updatedSummary).toBeOK();
  expect(await updatedSummary.json()).toMatchObject({
    totalKopecks: previous.totalKopecks + 189950,
    entryCount: previous.entryCount + 1,
  });

  await page.getByRole("tab", { name: "Главная" }).click();
  await manageTemplates(page).click();
  await savedTemplate.getByRole("button", { name: "Изменить" }).click();
  await expect(dialog.getByLabel("Сумма, ₽")).toHaveValue("1800");
  await dialog.getByLabel("Сумма, ₽").fill("1900");
  await dialog.getByRole("button", { name: "Сохранить", exact: true }).click();
  await expect(savedTemplate).toContainText(/1\s900\s₽/);
  await savedTemplate.getByRole("button", { name: "Изменить" }).click();
  await dialog.getByRole("button", { name: "Удалить шаблон" }).click();
  await dialog.getByRole("button", { name: "Удалить", exact: true }).click();
  await expect(savedTemplate).toHaveCount(0);
  await dialog.getByRole("button", { name: "Закрыть" }).click();
  await page.getByRole("tab", { name: "Расходы" }).click();
  await expect(saved).toHaveCount(1);
});

async function loseFirstPostResponse(page: Page, endpoint: string) {
  await page.route(`**/api/v1/cars/*/${endpoint}`, async (route) => {
    const response = await route.fetch();
    expect(response.status()).toBe(201);
    await route.abort("connectionreset");
  }, { times: 1 });
}

function waitForPost(page: Page, endpoint: string) {
  return page.waitForResponse((response) =>
    response.url().includes("/api/v1/cars/") && response.url().endsWith(`/${endpoint}`) && response.request().method() === "POST",
  );
}

test("сохраняет шаблон из расхода после потери ответа", async ({ page }, testInfo) => {
  const templateName = `Из расхода ${testInfo.project.name}`;
  await signIn(page, 743211009);
  await page.getByRole("button", { name: "Добавить расход", exact: true }).first().click();
  const draft = page.getByRole("dialog", { name: "Новый расход" });
  await draft.getByLabel(/Сумма в рублях/).fill("850");
  await draft.getByRole("button", { name: "Сохранить как шаблон" }).click();
  const name = draft.getByLabel("Сохранить как шаблон");
  await expect(name).toBeFocused();
  await name.fill(templateName);
  await loseFirstPostResponse(page, "templates");
  const save = draft.getByRole("button", { name: "Сохранить шаблон" });
  await save.click();
  await expect(draft.getByRole("alert")).toBeVisible();
  const retry = waitForPost(page, "templates");
  await save.click();
  expect((await retry).status()).toBe(200);
  await expect(name).toBeHidden();
  await page.keyboard.press("Escape");
  await manageTemplates(page).click();
  const template = page.getByRole("group", { name: templateName, exact: true });
  await expect(template).toHaveCount(1);
  await expect(template).toContainText(/850\s₽/);
});

test("догружает вкладки по клавиатуре и удерживает фокус в форме", async ({ page }) => {
  await page.route("**/api/v1/cars/*/reminders", (route) => route.fulfill({
    json: { botConfigured: true, publicUrlConfigured: true, recentDeliveries: [] },
  }));
  await signIn(page, 743211021);
  const overview = page.getByRole("tab", { name: "Главная" });
  await expect(overview).toBeVisible();
  await expect(manageTemplates(page)).toBeVisible();

  await overview.focus();
  const carTab = page.getByRole("tab", { name: "Авто", exact: true });
  const maintenance = page.getByRole("tab", { name: "Сервис", exact: true });
  await page.keyboard.press("ArrowRight");
  await expect(carTab).toBeFocused();
  await page.keyboard.press("ArrowRight");
  await expect(maintenance).toBeFocused();
  await expect(maintenance).toHaveAttribute("aria-selected", "true");
  await expect(page.getByRole("button", { name: "Обновить пробег", exact: true })).toBeVisible();
  await expect(page.getByText("Бот настроен", { exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "Проверить напоминания" })).toHaveCount(0);

  const expenses = page.getByRole("tab", { name: "Расходы" });
  await page.keyboard.press("End");
  await expect(expenses).toBeFocused();
  await expect(page.getByRole("searchbox", { name: "Поиск по расходам и ремонтам" })).toBeVisible();
  await page.getByRole("button", { name: "Аналитика", exact: true }).press("Enter");
  await expect(page.getByRole("region", { name: "Итог за месяц" })).toBeVisible();
  await expenses.press("ArrowLeft");
  await expect(maintenance).toBeFocused();
  await page.keyboard.press("Home");
  await expect(overview).toBeFocused();

  const manage = manageTemplates(page);
  await manage.focus();
  const dialog = page.getByRole("dialog", { name: "Шаблоны" });
  let serveTemplateChunk = () => {};
  const pendingChunk = new Promise<void>((resolve) => {
    serveTemplateChunk = resolve;
  });
  await page.route("**/assets/*.js", async (route) => {
    await pendingChunk;
    await route.continue();
  });
  try {
    await page.keyboard.press("Enter");
    await expect(dialog.getByRole("status")).toHaveText("Загружаем шаблоны…");
    await page.keyboard.press("Escape");
    await expect(dialog).toBeHidden();
    await expect(manage).toBeFocused();
  } finally {
    serveTemplateChunk();
  }
  await page.keyboard.press("Enter");
  await expect(dialog.getByRole("button", { name: "+ Новый" })).toBeVisible();
  await expect(dialog).toBeFocused();
  await page.keyboard.press("Tab");
  const close = dialog.getByRole("button", { name: "Закрыть" });
  await expect(close).toBeFocused();
  await page.keyboard.press("Shift+Tab");
  await expect.poll(() => dialog.evaluate((el) => el.contains(document.activeElement))).toBe(true);
  await page.keyboard.press("Tab");
  await expect(close).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  await expect(manage).toBeFocused();
});

test("быстрые действия открывают нужную форму, а сводка ведёт в аналитику текущего месяца", async ({ page }) => {
  await page.clock.setFixedTime(new Date("2025-03-15T12:00:00Z"));
  await signIn(page, 743211010);
  const shortcuts = page.getByRole("group", { name: "Быстрые действия" });
  const wash = shortcuts.getByRole("button", { name: "Мойка" });
  const dialog = page.getByRole("dialog", { name: "Новый расход" });
  await wash.press("Enter");
  await expect(dialog.getByLabel("Сумма в рублях (Мойка)")).toBeFocused();
  await expect(dialog.locator(".compact-category-pill")).toContainText("Мойка");
  await expect(dialog.getByRole("button", { name: "Изменить", exact: true })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(wash).toBeFocused();

  await shortcuts.getByRole("button", { name: "Заправка" }).click();
  await expect(dialog.getByLabel("Литры", { exact: true })).toBeVisible();
  await page.keyboard.press("Escape");
  const overview = page.getByRole("tab", { name: "Главная" });
  const expenses = page.getByRole("tab", { name: "Расходы" });
  const picker = page.getByRole("group", { name: "Выбор месяца" });
  await expenses.click();
  await page.getByRole("button", { name: "Предыдущий месяц" }).click();
  await expect(picker).toContainText("Февраль 2025");
  await overview.click();
  await page.getByRole("button", { name: /Открыть аналитику/ }).click();
  await expect(expenses).toHaveAttribute("aria-selected", "true");
  await expect(page.getByRole("button", { name: "Аналитика", exact: true })).toHaveAttribute("aria-pressed", "true");
  await expect(page.getByRole("heading", { name: "Аналитика расходов" })).toBeVisible();
  await expect(picker).toContainText("Март 2025");
});

test("гараж загружает шаблоны на обзоре, а журнал и напоминания при открытии разделов", async ({ page }) => {
  const telegramId = 816300000 + page.viewportSize()!.width;
  await expect(await page.request.post("/api/v1/auth/dev-login", { data: { telegramId } })).toBeOK();
  const { path } = await getActiveCar(page.request);
  const reads = new Set<string>();
  page.on("request", request => {
    const { pathname } = new URL(request.url());
    if (request.method() === "GET" && pathname.startsWith(path + "/")) {
      reads.add(pathname.slice(path.length + 1));
    }
  });
  await page.goto("/");
  await expect(manageTemplates(page)).toBeVisible();
  await expect.poll(() => reads.has("summary") && reads.has("templates")).toBe(true);
  for (const route of ["expenses", "service-logs", "reminders"]) {
    expect(reads.has(route), route).toBe(false);
  }

  await page.getByRole("tab", { name: "Расходы", exact: true }).click();
  await expect.poll(() => reads.has("expenses") && reads.has("service-logs")).toBe(true);
  expect(reads.has("reminders")).toBe(false);
  await page.getByRole("tab", { name: /^Сервис/ }).click();
  await expect.poll(() => reads.has("reminders")).toBe(true);

  await page.getByRole("tab", { name: "Главная", exact: true }).click();
  await manageTemplates(page).click();
  await expect(page.getByRole("dialog", { name: "Шаблоны" })).toBeVisible();
});
