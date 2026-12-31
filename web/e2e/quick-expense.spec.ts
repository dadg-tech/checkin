import { fileURLToPath } from "node:url";
import type { Page } from "@playwright/test";
import { expect, expenseAmount, expenseSave, getActiveCar, isMobileGarage, openCompactMore, openExpense, test } from "./garage.ts";

async function openGarage(page: Page, account: number) {
  await page.route("https://telegram.org/**", (route) => route.abort());
  await page.clock.setFixedTime(new Date("2026-12-12T12:00:00Z"));
  const telegramId = account + page.viewportSize()!.width;
  await expect(await page.request.post("/api/v1/auth/dev-login", { data: { telegramId } })).toBeOK();
  const { path } = await getActiveCar(page.request);
  await page.goto("/");
  await expect(page.getByRole("tabpanel", { name: "Авто", exact: true })).toBeVisible();
  return path;
}

test("курс принадлежит одной паре валют, а пересчёт возвращает фокус к раскрывающемуся разделу", async ({ page }) => {
  await openGarage(page, 742366000);
  const form = await openExpense(page);
  await openCompactMore(page);
  const exchange = form.locator(".exchange-amount");
  const heading = exchange.locator("summary");
  await heading.click();
  const amount = exchange.getByLabel("Сумма (USD)");
  const rate = exchange.locator(".exchange-rate input");
  const apply = exchange.getByRole("button", { name: /^Применить/ });
  await amount.fill("10,123");
  await expect(amount).toHaveAccessibleDescription(/до 2 цифр/);
  await amount.fill("10");
  await rate.fill("100");
  await expect(apply).toBeEnabled();
  const pending = Promise.withResolvers<void>();
  await page.route("**/fx/rate?*", async route => {
    await pending.promise;
    await route.fulfill({ json: { base: "USD", quote: "RUB", date: "2026-12-12", rateMicros: 92000000, source: "cbr" } });
  });
  const requested = page.waitForRequest("**/fx/rate?*");
  await exchange.getByRole("button", { name: "Взять официальный курс" }).click();
  await requested;
  await exchange.getByRole("combobox").selectOption("EUR");
  const responded = page.waitForResponse("**/fx/rate?*");
  pending.resolve();
  await responded;
  await expect(rate).toHaveValue("");
  await expect(apply).toBeDisabled();
  await rate.fill("1.1234567");
  await expect(rate).toHaveAccessibleDescription(/до 6/);
  await rate.fill("125");
  await rate.press("Enter");
  await expect(heading).toBeFocused();
  await expect(form.locator("#rec-amount")).toHaveValue("1250");
});

test("название шаблона переживает просмотр чека", async ({ page }) => {
  await openGarage(page, 742367000);
  const form = await openExpense(page);
  await expenseAmount(page).fill("390");
  const toggle = form.getByRole("button", { name: "Шаблоны", exact: true });
  await toggle.click();
  await form.getByRole("button", { name: "Сохранить как шаблон" }).click();
  const name = form.locator("#rec-template-name");
  await name.fill("Бак на неделю");
  await form.getByRole("button", { name: "Добавить чек или комментарий" }).click();
  await expect(name).toBeHidden();
  await toggle.click();
  await expect(name).toBeVisible();
  await expect(name).toHaveValue("Бак на неделю");
});

test("отмена сканера возвращает фокус, ошибка позволяет проверить тот же QR ещё раз", async ({ page }) => {
  await page.addInitScript(() => Object.defineProperty(window, "BarcodeDetector", { value: undefined }));
  await openGarage(page, 742368000);
  const requests: string[] = [];
  await page.route("**/receipts/parse-qr", route => {
    requests.push(route.request().postData() ?? "");
    return route.fulfill({ status: 503, json: {} });
  });
  const form = await openExpense(page);
  await form.getByRole("button", { name: "Добавить чек или комментарий" }).click();
  const scan = form.getByRole("button", { name: "Сканировать QR чека" });
  await scan.click();
  const dialog = page.getByRole("dialog", { name: "Сканировать QR чека" });
  await expect(dialog).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(scan).toBeFocused();
  await scan.click();
  await dialog.getByRole("textbox").fill("test-qr-code");
  await dialog.getByRole("button", { name: "Проверить QR" }).click();
  const message = form.getByRole("alert").filter({ hasText: "Загрузите фото чека" });
  await expect(message).toBeFocused();
  await expect(message).toBeInViewport({ ratio: 1 });
  await form.getByRole("button", { name: "Проверить этот QR-код ещё раз" }).click();
  await expect.poll(() => requests.length).toBe(2);
  expect(requests[1]).toBe(requests[0]);
  expect(requests[1]).toContain("test-qr-code");
});

test("недоступная диктовка оставляет форму расхода и введённые поля на месте", async ({ page }) => {
  await page.route("**/voice/status", route => route.fulfill({ json: { audioAvailable: false, aiParserAvailable: false } }));
  await openGarage(page, 742362000);
  await page.evaluate(() => {
    Object.defineProperties(window, { SpeechRecognition: { value: undefined }, webkitSpeechRecognition: { value: undefined } });
  });
  const form = await openExpense(page);
  const amount = expenseAmount(page);
  await form.getByRole("button", { name: "Диктовать расход" }).click();
  await expect(form.getByRole("alert")).toContainText("недоступно распознавание речи");
  await expect(page.getByRole("dialog", { name: "Новая запись" })).toHaveCount(0);
  await amount.fill("855,75");
  await form.getByLabel("Дата расхода").fill("2026-12-11");
  await form.getByRole("button", { name: "Диктовать комментарий" }).click();
  await expect(form.getByRole("alert")).toContainText("недоступно распознавание речи");
  await expect(amount).toHaveValue("855,75");
  await expect(form.getByLabel("Дата расхода")).toHaveValue("2026-12-11");
});

test("новый расход показывает способы прикрепления и сохраняет введённую сумму при замене чека", async ({ page }) => {
  await openGarage(page, 742359000);
  await page.route("**/receipts/recognize", route => route.fulfill({ json: { amountKopecks: 99900, date: null } }));
  const form = await openExpense(page);
  const amount = expenseAmount(page);
  await expect(amount).toHaveAttribute("inputmode", "decimal");
  await expect(form.locator('[name="liters"]')).toHaveAttribute("placeholder", "Например, 31");
  await expect(form.locator('[name="price"]')).toHaveAttribute("placeholder", "Например, 67,10");
  await amount.fill("855,75");
  await form.getByRole("button", { name: "Добавить чек или комментарий" }).click();
  for (const name of ["Снять фото", "Выбрать файл", "Сканировать QR чека"]) {
    await expect(form.getByRole("button", { name, exact: true })).toBeInViewport({ ratio: 1 });
  }
  const photo = fileURLToPath(new URL("../../server/internal/receipts/testdata/qr_receipt.jpg", import.meta.url));
  await form.getByLabel("Снять фото", { exact: true }).setInputFiles(photo);
  await expect(form.getByText(/Сумма распознана/)).toBeVisible();
  await expect(amount).toHaveValue("855,75");
  await expect(form.getByText("qr_receipt.jpg")).toBeInViewport({ ratio: 1 });
  const replace = form.getByRole("button", { name: "Заменить файл" });
  await expect(replace).toBeInViewport({ ratio: 1 });
  const chooser = page.waitForEvent("filechooser");
  await replace.click();
  await (await chooser).setFiles(fileURLToPath(new URL("../public/icons/icon-192.png", import.meta.url)));
  await expect(form.getByText("icon-192.png")).toBeVisible();
  await expect(form.getByText(/Сумма распознана/)).toBeVisible();
  await expect(amount).toHaveValue("855,75");
});

test("назад в Telegram сохраняет черновик, повтор расхода создаёт другую запись за сегодня", { tag: "@smoke" }, async ({ page }, info) => {
  await page.addInitScript(() => {
    const feedback = (value: string) => { document.body.dataset.feedback = value; };
    window.Telegram = { WebApp: {
      initData: "", version: "8.0", platform: "ios", ready() {}, expand() {},
      isVersionAtLeast: () => true,
      HapticFeedback: { selectionChanged: () => feedback("selection"), notificationOccurred: feedback },
      BackButton: {
        show() {}, hide() {},
        onClick: (fn) => window.addEventListener("tg-back", fn),
        offClick: (fn) => window.removeEventListener("tg-back", fn),
      },
    } };
  });
  const path = await openGarage(page, 742301000);
  const form = await openExpense(page);
  const save = expenseSave(page);
  const amount = expenseAmount(page);
  const note = form.getByLabel("Комментарий", { exact: true });
  const mileage = form.getByLabel("Пробег, км");
  const reduced = info.project.use.reducedMotion === "reduce";
  await form.getByRole("button", { name: "Мойка" }).click();
  expect(await page.locator("body").getAttribute("data-feedback")).toBe(reduced ? null : "selection");
  await amount.fill("855,75");
  await form.getByLabel("Дата расхода").fill("2026-12-11");
  await openCompactMore(page);
  await note.fill("Мойка кузова");
  await mileage.fill("42500");
  await page.evaluate(() => window.dispatchEvent(new Event("tg-back")));
  await expect(form).toBeHidden();
  await openExpense(page);
  await expect(form.getByRole("button", { name: /Вернуть черновик/ })).toBeVisible();
  await form.getByRole("button", { name: /Вернуть черновик/ }).click();
  await openCompactMore(page);
  await expect(amount).toHaveValue("855,75");
  await expect(mileage).toHaveValue("42500");
  await expect(form.getByLabel("Дата расхода")).toHaveValue("2026-12-11");
  await save.click();
  await page.getByRole("button", { name: "Изменить", exact: true }).click();
  expect(await page.locator("body").getAttribute("data-feedback")).toBe(reduced ? null : "success");
  await page.getByRole("dialog", { name: "Изменить расход" }).getByText("Действия с расходом", { exact: true }).click();
  await page.getByRole("button", { name: "Повторить расход" }).click();
  await openCompactMore(page);
  await expect(amount).toHaveValue("855.75");
  await expect(form.getByLabel("Дата расхода")).toHaveValue("2026-12-12");
  await expect(mileage).toHaveValue("");
  await expect(note).toHaveValue("Мойка кузова");
  await save.click();
  await expect(form).toBeHidden();
  const records = await page.request.get(`${path}/expenses?month=2026-12`);
  expect((await records.json()).items).toMatchObject([
    { category: "wash", amountKopecks: 85575, odometerKm: null, date: "2026-12-12" },
    { category: "wash", amountKopecks: 85575, odometerKm: 42500, date: "2026-12-11" },
  ]);
  await openExpense(page);
  await expect(form.getByRole("button", { name: /Вернуть черновик/ })).toHaveCount(0);
});

test("после потери ответа повторяется только загрузка чека, без дублей", async ({ page }) => {
  const path = await openGarage(page, 742304000);
  const posts: string[] = [];
  page.on("request", (request) => {
    if (request.method() === "POST") posts.push(new URL(request.url()).pathname);
  });
  // Keep multipart file bytes in the browser and drop only the server's reply.
  await page.evaluate((endpoint) => {
    const original = window.fetch;
    window.fetch = async (input, options) => {
      const response = await original(input, options);
      if (options?.method === "POST" && new URL(response.url).pathname === endpoint && response.status === 201) {
        window.fetch = original;
        throw new TypeError("Connection reset");
      }
      return response;
    };
  }, `${path}/attachments`);
  await openExpense(page);
  await openCompactMore(page);
  await page.getByLabel("Выбрать файл", { exact: true }).setInputFiles(
    fileURLToPath(new URL("../../server/internal/receipts/testdata/qr_receipt.jpg", import.meta.url)),
  );
  const form = page.getByRole("dialog", { name: "Новый расход" });
  await expect(form.getByText("Сумма из чека", { exact: true })).toBeVisible();
  await expenseSave(page).click();
  await expect(form).toBeHidden();
  const toast = page.locator(".toast-pill");
  await expect(toast).toContainText("Чек не прикрепился");
  await toast.getByRole("button", { name: "Повторить" }).click();
  await expect(toast.getByRole("button", { name: "Изменить" })).toBeVisible();
  expect(posts.filter((url) => url === `${path}/expenses`)).toHaveLength(1);
  expect(posts.filter((url) => url === `${path}/attachments`)).toHaveLength(2);
  const records = await page.request.get(`${path}/expenses?month=2026-12`);
  expect((await records.json()).items).toMatchObject([{ amountKopecks: 123456, attachmentCount: 1 }]);

  await toast.getByRole("button", { name: "Изменить" }).click();
  const edit = page.getByRole("dialog", { name: "Изменить расход" });
  await openCompactMore(page);
  const attachment = edit.getByRole("button", { name: /Открыть qr_receipt/ });
  await attachment.press("Enter");
  const close = page.getByRole("dialog", { name: /qr_receipt/ }).getByRole("button", { name: "Закрыть" });
  await expect(close).toBeFocused();
  await page.keyboard.press("Shift+Tab");
  await expect(page.getByRole("dialog", { name: /qr_receipt/ }).getByRole("link", { name: "Скачать оригинал" })).toBeFocused();
  await page.keyboard.press("Shift+Tab");
  await expect(close).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(attachment).toBeFocused();
  await expect(edit).toBeVisible();
});

test("a separate receipt upload can be retried after reload", async ({ page }) => {
  const path = await openGarage(page, 742305000);
  let failUpload = true;
  await page.route("**" + path + "/attachments", async route => {
    if (failUpload && route.request().method() === "POST") await route.abort();
    else await route.continue();
  });

  const receipt = fileURLToPath(new URL("../../server/internal/receipts/testdata/qr_receipt.jpg", import.meta.url));
  const form = await openExpense(page);
  await openCompactMore(page);
  await page.getByLabel("Выбрать файл", { exact: true }).setInputFiles(receipt);
  await expect(form.getByText("Сумма из чека", { exact: true })).toBeVisible();
  await expenseSave(page).click();
  const toast = page.locator(".toast-pill");
  await expect(toast).toContainText("Чек не прикрепился");

  failUpload = false;
  await page.reload();
  await expect(page.getByRole("tabpanel", { name: "Авто", exact: true })).toBeVisible();
  const fileChooser = page.waitForEvent("filechooser");
  await toast.getByRole("button", { name: "Выбрать чек", exact: true }).click();
  await (await fileChooser).setFiles(receipt);
  await expect(toast.getByRole("button", { name: "Изменить" })).toBeVisible();

  const records = await page.request.get(`${path}/expenses?month=2026-12`);
  await expect(records).toBeOK();
  expect((await records.json()).items).toMatchObject([{ amountKopecks: 123456, attachmentCount: 1 }]);
  await page.reload();
  await expect(page.getByRole("tabpanel", { name: "Авто", exact: true })).toBeVisible();
  await expect(toast.getByRole("button", { name: "Выбрать чек", exact: true })).toHaveCount(0);
});

test("операции сохраняют поиск, фильтры и позицию при навигации", async ({ page }) => {
  const path = await openGarage(page, 742307000);
  for (let i = 0; i < 20; i++) {
    await expect(await page.request.post(`${path}/expenses`, {
      data: { category: "wash", date: "2026-12-11", amountKopecks: 80000, comment: `Бокс ${i}` },
    })).toBeOK();
  }
  const expenses = page.getByRole("tab", { name: "Расходы" });
  const overview = page.getByRole("tab", { name: "Авто" });
  const main = page.getByRole("main");
  async function openOperations() {
    await expenses.click();
    await page.getByRole("button", { name: "Журнал операций" }).click();
  }
  await openOperations();
  const compact = await page.locator('.app-viewport[data-layout="compact"]').isVisible();
  const category = page.getByRole("combobox", { name: "Категория операций" });
  const wash = page.getByRole("button", { name: "Мойка", exact: true });
  if (compact) await category.selectOption("wash");
  else await wash.click();
  const expectWash = () => compact ? expect(category).toHaveValue("wash") : expect(wash).toHaveAttribute("aria-pressed", "true");
  const search = page.getByRole("searchbox");
  await search.fill("Бокс");
  await expect(page.getByText("20 операций", { exact: true })).toBeVisible();
  await main.evaluate((element) => { element.scrollTop = 340; });
  await overview.click();
  await openOperations();
  await expect(search).toHaveValue("Бокс");
  await expectWash();
  await expect.poll(() => main.evaluate((element) => element.scrollTop)).toBe(340);
  await expenses.click();
  await expect.poll(() => main.evaluate((element) => element.scrollTop)).toBe(0);
  await expect(page.getByRole("heading", { name: "Расходы", exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Журнал операций" }).click();
  await expect(search).toHaveValue("Бокс");
  await expectWash();
});

test("swiping the saved expense notice keeps the formatted total and respects reduced motion", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await openGarage(page, 742318000);
  await openExpense(page);
  await expenseAmount(page).fill("12345,50");
  await expenseSave(page).click();
  const notice = page.locator(".toast-pill[role=status]");
  await expect(notice).toContainText(/12\s345,50\s₽/);
  await expect(notice.getByRole("button", { name: "Изменить" })).toBeInViewport();
  const total = page.locator(".mobile-month-total");
  await expect(total.locator("number-flow-react")).toBeVisible();
  await expect(total).toContainText(/12\s345,50\s₽/);
  const message = notice.locator(".toast-message");
  await message.hover();
  const box = (await message.boundingBox())!;
  await page.mouse.down();
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2 + 70, { steps: 8 });
  await page.mouse.up();
  await expect(notice).toBeHidden({ timeout: 1500 });
  await page.emulateMedia({ reducedMotion: "reduce" });
  await expect(total.locator("number-flow-react")).toHaveCount(0);
  await expect(total).toContainText(/12\s345,50\s₽/);
});

test("system decimal input handles amounts, volume and unit price", async ({ page }) => {
  const path = await openGarage(page, 742309000);
  const form = await openExpense(page);
  const amount = expenseAmount(page);
  const liters = form.getByLabel("Объём, л", { exact: true });
  const price = form.getByLabel("Цена, ₽/л");
  for (const field of [amount, liters, price]) await expect(field).toHaveAttribute("inputmode", "decimal");
  await expect(form.locator(".record-pad")).toHaveCount(0);
  await expect(amount).toBeFocused();
  await amount.pressSequentially("200,50");
  await amount.press("Backspace");
  await expect(amount).toHaveValue("200,5");
  await liters.fill("4.0");
  await expect(price).toHaveValue("50.13");
  await price.fill("60");
  await expect(amount).toHaveValue("240");
  await expect(price).toBeFocused();
  await price.press("End");
  await price.press("Backspace");
  await price.press("1");
  await expect(amount).toHaveValue("244");

  const response = page.waitForResponse((entry) => entry.url().endsWith(`${path}/expenses`) && entry.request().method() === "POST");
  await expenseSave(page).click();
  expect(await (await response).json()).toMatchObject({ amountKopecks: 24400, liters: 4 });
});

test("шаблоны показывают подстановки и сохраняют введённую сумму", async ({ page }) => {
  await openGarage(page, 742361000);
  const form = await openExpense(page);
  const templates = form.getByRole("button", { name: "Шаблоны", exact: true });
  const amount = expenseAmount(page);
  await templates.click();
  const first = form.getByRole("group", { name: "Готовые шаблоны" }).getByRole("button").first();
  const categories = form.getByRole("group", { name: "Категория", exact: true });
  await expect(first).toHaveAccessibleName(/^АИ-95/);
  await categories.getByRole("button", { name: "Мойка", exact: true }).click();
  await expect(first).toHaveAccessibleName(/^Мойка 950/);
  await categories.getByRole("button", { name: "Топливо", exact: true }).click();
  await expect(first).toHaveAccessibleName(/^АИ-95/);
  await expect(form.getByRole("button", { name: /Мойка 950/ })).toBeVisible();
  await expect(form.getByRole("button", { name: /Парковка 200/ })).toBeVisible();
  await expect(form.getByRole("button", { name: /АИ-95 40 л 2 620/ })).toBeVisible();
  await amount.fill("2080,50");
  await expect(form.getByText("Введённая сумма сохранится.")).toBeVisible();
  await form.getByRole("button", { name: /АИ-95 40 л/ }).click();
  await expect(amount).toHaveValue("2080,50");
  await expect(form.getByLabel("Объём, л", { exact: true })).toHaveValue("40");
  await templates.click();
  await form.getByRole("button", { name: "Мойка Категория" }).click();
  await expect(amount).toHaveValue("2080,50");
});

test("шаблон из формы подставляет поля, но не создаёт расход до подтверждения", async ({ page }) => {
  const path = await openGarage(page, 742325000);
  const template = await page.request.post(`${path}/templates`, { data: {
    name: "Парковка у дома", category: "parking", amountKopecks: 14500, comment: "Северный въезд",
  } });
  await expect(template).toBeOK();
  const { id: templateId } = await template.json();
  await page.reload();
  if (!(await isMobileGarage(page))) {
    await expect(page.getByRole("tablist", { name: "Разделы гаража" })).toHaveAttribute("aria-orientation", "vertical");
  }
  const form = await openExpense(page);
  const categories = form.getByRole("group", { name: "Категория", exact: true });
  const amount = expenseAmount(page);
  await form.getByLabel("Дата расхода").fill("2026-12-11");
  await form.getByRole("button", { name: "Шаблоны", exact: true }).click();
  await expect(form.locator("#rec-presets").getByRole("button").first()).toHaveAccessibleName(/^Парковка у дома/);
  await form.getByRole("region", { name: "Мои шаблоны", exact: true }).getByRole("button", { name: /^Парковка у дома/ }).click();
  await expect(amount).toHaveValue("145");
  await expect(form.getByLabel("Дата расхода")).toHaveValue("2026-12-11");
  const parking = categories.getByRole("button", { name: "Парковка", exact: true });
  await expect(parking).toHaveAttribute("aria-pressed", "true");
  await expect(parking).toBeInViewport();
  expect(await categories.evaluate((el) => el.scrollWidth - el.clientWidth)).toBe(0);
  await openCompactMore(page);
  const comment = form.getByLabel("Комментарий", { exact: true });
  await expect(comment).toBeVisible();
  await expect(comment).toHaveValue("Северный въезд");
  expect(await form.locator(".panel-body").evaluate((el) => el.scrollWidth - el.clientWidth)).toBe(0);
  expect((await (await page.request.get(`${path}/expenses?month=2026-12`)).json()).items).toEqual([]);

  const response = page.waitForResponse((entry) => entry.url().endsWith(`${path}/expenses`) && entry.request().method() === "POST");
  await amount.fill("146");
  await expenseSave(page).click();
  const saved = await response;
  expect(saved.request().postDataJSON()).toMatchObject({ amountKopecks: 14600, templateId });
  expect(await saved.json()).toMatchObject({ category: "parking", amountKopecks: 14600, comment: "Северный въезд" });
});
