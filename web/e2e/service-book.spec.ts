import { readFileSync } from "node:fs";
import type { Page } from "@playwright/test";
import { expect, getActiveCar, openServiceSection, test } from "./garage.ts";
import type { CarsResponse, CreateServiceLogResponse, HistoryTransferPreview, ServiceBookResponse, SessionResponse } from "../../shared/types.ts";

const filename = `Заказ-наряд-${"д".repeat(100)}.pdf`;
const price = /12\s?345,67\s?₽/;
const reportTitle = "Сервисная книжка";
const shareTitle = "Поделиться ссылкой на досье";

async function confirmRevoke(page: Page, name: string) {
  const trigger = page.getByRole("button", { name, exact: true });
  await trigger.click();
  const dialog = page.getByRole("alertdialog");
  const cancel = dialog.getByRole("button", { name: "Отмена", exact: true });
  await expect(cancel).toBeFocused();
  await cancel.click();
  await expect(trigger).toBeFocused();
  await trigger.click();
  await dialog.getByRole("button", { name, exact: true }).click();
}

async function openBookFromPicker(page: Page, telegramId: number) {
  await page.route("https://telegram.org/**", route => route.abort());
  await expect(await page.request.post("/api/v1/auth/dev-login", { data: { telegramId } })).toBeOK();
  await page.goto("/");
  const opener = page.locator(".auto-id :is(h1, h2) button");
  const picker = page.getByRole("dialog", { name: "Автомобили", exact: true });
  await opener.click();
  await picker.getByRole("button", { name: "Сервисная книжка и QR", exact: true }).click();
  await expect(picker).toHaveCount(0);
  return { opener, picker };
}

test("the vehicle picker returns from its service book to the active garage", async ({ page }) => {
  const { opener, picker } = await openBookFromPicker(page, 749183025);
  await expect(page.getByRole("heading", { name: reportTitle, exact: true })).toBeFocused();
  await expect(page.getByRole("button", { name: "Назад к Авто", exact: true })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.locator("#tab-overview")).toHaveAttribute("aria-selected", "true");
  await expect(page.locator("#garage-content")).toBeFocused();
  await expect(opener).toBeVisible();
  await opener.press("Enter");
  await expect(picker).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(picker).toHaveCount(0);
  await expect(opener).toBeFocused();
});

test("Escape returns to the active garage while the service book is loading", async ({ page }) => {
  let resume!: () => void;
  const pending = new Promise<void>(resolve => { resume = resolve; });
  const chunk = "**/assets/ServiceBook-*.js";
  await page.route(chunk, async route => {
    await pending;
    await route.continue();
  }, { times: 1 });
  let loaded: ReturnType<Page["waitForResponse"]>;
  try {
    const { opener } = await openBookFromPicker(page, 749183026);
    const loading = page.getByRole("main").and(page.locator('[aria-busy="true"]'));
    await expect(loading.getByRole("button", { name: "Назад к Авто", exact: true })).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(loading).toHaveCount(0);
    await expect(opener).toBeVisible();
    await expect(page.locator("#garage-content")).toBeFocused();
    loaded = page.waitForResponse(chunk);
  } finally {
    resume();
  }
  await loaded;
  await expect(page.locator("#tab-overview")).toHaveAttribute("aria-selected", "true");
  await expect(page.getByRole("heading", { name: reportTitle, exact: true })).toHaveCount(0);
});

test("garage opens the service book and work counts appear after the first entry", async ({ page }) => {
  test.skip(page.viewportSize()!.width >= 768, "Compact garage menu");
  await page.route("https://telegram.org/**", route => route.abort());
  const telegramId = 783973000 + page.viewportSize()!.width;
  await expect(await page.request.post("/api/v1/auth/dev-login", { data: { telegramId } })).toBeOK();
  const { path } = await getActiveCar(page.request);
  const openBook = async () => {
    await page.goto("/");
    await expect(page.locator(".auto-mileage")).toBeVisible();
    await page.locator("#tab-more").click();
    await page.locator(".more-grid [data-action=garage-list]").click();
    await page.getByRole("button", { name: "Сервисная книжка и QR", exact: true }).click();
    await expect(page.locator(".service-book-readiness-list")).toBeVisible();
  };
  await openBook();
  const works = page.locator(".service-book-readiness-list li").filter({ hasText: "Работы с чеком или файлом" });
  await expect(works).toHaveCount(0);
  await expect(await page.request.post(path + "/service-logs", {
    data: { kind: "service", title: "Замена масла", doneDate: "2026-02-15" },
  })).toBeOK();
  await openBook();
  await expect(works).toContainText("из 1");
  await expect(page.getByText(/Чек-ин не проверяет выполнение работ/)).toBeVisible();
  await expect(page.getByRole("group", { name: "Что передать" })).toHaveCount(0);
});

test("сервисная книжка показывает подтверждения и публикует только техническую историю", async ({ page, browserName, request }) => {
  await page.route("https://telegram.org/**", (route) => route.abort());
  await page.addInitScript(() => {
    Object.defineProperty(navigator, "share", { value: undefined });
    Object.defineProperty(navigator, "clipboard", { value: undefined });
  });
  const telegramId = 783940000 + page.viewportSize()!.width;
  await expect(await page.request.post("/api/v1/auth/dev-login", { data: { telegramId } })).toBeOK();
  const { path } = await getActiveCar(page.request);
  await expect(await page.request.put(`${path}/onboarding`, { data: { skip: true } })).toBeOK();

  await expect(await page.request.patch(path, {
    data: { name: "Volvo V60", spec: "D4", plate: "А 456 МР 77" },
  })).toBeOK();
  await expect(await page.request.post(`${path}/odometer`, {
    data: { odometerKm: 86523, recordedDate: "2026-03-01" },
  })).toBeOK();
  const service = await page.request.post(`${path}/service-logs`, {
    data: {
      kind: "service",
      title: "Замена ремня ГРМ",
      doneDate: "2026-02-15",
      odometerKm: 86210,
      amountKopecks: 1234567,
      comment: "Заменены ролики и натяжитель",
    },
  });
  await expect(service).toBeOK();
  const { log }: CreateServiceLogResponse = await service.json();
  await expect(await page.request.put(`${path}/parts/${crypto.randomUUID()}`, {
    data: {
      serviceLogId: log.id, zone: "engine", name: "Ремень", sku: "CT-111",
      amountKopecks: 456789, purchaseUrl: "https://shop.example/private",
    },
  })).toBeOK();
  await expect(await page.request.post(`${path}/attachments`, {
    multipart: {
      serviceLogId: String(log.id),
      file: { name: filename, mimeType: "application/pdf", buffer: Buffer.from("%PDF-1.4\n") },
    },
  })).toBeOK();
  await expect(await page.request.post(`${path}/service-logs`, {
    data: { kind: "repair", title: "Ремонт стартера", doneDate: "2026-01-12" },
  })).toBeOK();

  await page.goto("/");
  await openServiceSection(page, "История");
  const opener = page.getByRole("button", { name: /^Сервисная книжка/ });
  await opener.press("Enter");
  await expect(page.getByRole("heading", { name: reportTitle })).toBeFocused();
  const back = page.getByRole("button", { name: "Назад к Сервису" });
  await page.keyboard.press(browserName === "webkit" ? "Alt+Tab" : "Tab");
  await expect(back).toBeFocused();
  const report = page.getByRole("main");
  const share = page.getByRole("button", { name: shareTitle });
  const hidePrices = page.getByRole("checkbox", { name: "Скрыть цены" });
  await expect(share).toBeEnabled();
  const addVin = report.getByRole("button", { name: /VIN не указан/ });
  await addVin.click();
  const vin = report.getByLabel("VIN", { exact: true });
  await expect(vin).toBeFocused();
  await expect(vin).toBeInViewport({ ratio: 1 });
  await vin.fill("WVGZZZ5NZKW123456");
  await addVin.click();
  await expect(vin).toHaveValue("WVGZZZ5NZKW123456");
  expect((await vin.boundingBox())!.height).toBeGreaterThanOrEqual(44);
  await page.keyboard.press("Escape");
  await page.getByRole("alertdialog").getByRole("button", { name: "Продолжить ввод" }).click();
  await expect(vin).toHaveValue("WVGZZZ5NZKW123456");
  await report.locator(".passport-form").getByRole("button", { name: "Отмена", exact: true }).click();
  if (page.viewportSize()!.width < 768) {
    const buyer = report.getByRole("button", { name: "Паспорт для покупателя" });
    await expect(buyer).toBeVisible();
    const box = (await buyer.boundingBox())!;
    expect(box.width).toBeGreaterThanOrEqual(page.viewportSize()!.width - 52);
    expect(box.height).toBeLessThanOrEqual(56);
  }
  await expect(report.getByText("Volvo V60", { exact: false })).toBeVisible();
  await expect(report.getByText("Ремонт стартера", { exact: true })).toBeVisible();
  await expect(report.getByText("Заменены ролики и натяжитель")).toBeVisible();
  await expect(report.getByText(filename)).toHaveCount(0);
  await expect(report.getByText("Файл прикреплён")).toBeVisible();
  await expect(report.getByText("Без подтверждения")).toBeVisible();
  await expect(report.getByText(/CT-111/)).toBeVisible();
  await expect(report.getByText("Из архива владельца").first()).toBeVisible();
  await expect(page.getByRole("button", { name: /Печать/ })).toHaveCount(0);
  await expect(report.getByText(/86\s?523\s?км/).first()).toBeVisible();
  await expect(hidePrices).toBeChecked();
  await expect(report.getByText(price)).toHaveCount(0);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(page.viewportSize()!.width);

  await hidePrices.press("Space");
  await expect(report.getByText(price)).toBeVisible();
  await page.context().addInitScript(() => {
    window.print = () => {
      const readings = document.querySelector<HTMLDetailsElement>(".readings");
      window.dispatchEvent(new Event("beforeprint"));
      document.documentElement.dataset.printedReadings = String(readings?.open);
      window.dispatchEvent(new Event("afterprint"));
    };
  });
  const disclosurePopup = page.waitForEvent("popup");
  await page.getByRole("link", { name: "Предпросмотр ссылки для покупателя" }).click();
  const disclosure = await disclosurePopup;
  await expect(disclosure.getByRole("main")).not.toContainText(price);
  await expect(disclosure.getByText("Ремонт стартера")).toBeVisible();
  await expect(disclosure.locator(".readings")).toHaveJSProperty("open", false);
  await disclosure.getByRole("button", { name: "Печать / PDF" }).click();
  await expect(disclosure.locator("html")).toHaveAttribute("data-printed-readings", "true");
  await expect(disclosure.locator(".readings")).toHaveJSProperty("open", false);
  await disclosure.close();
  await expect(page.getByRole("textbox", { name: "Ссылка на досье" })).toHaveCount(0);
  await share.click();
  const link = page.getByRole("textbox", { name: "Ссылка на досье" });
  await expect(link).toBeVisible();
  const url = await link.inputValue();
  expect(url).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/v\/#[a-zA-Z0-9_-]+$/);
  await expect(page.getByRole("link", { name: "Открыть досье" })).toHaveJSProperty("href", url);
  const showQR = page.locator("summary").filter({ hasText: "QR-код для покупателя" });
  await showQR.click();
  const qr = page.locator("details[open] svg").filter({ has: page.locator("title", { hasText: "QR-код для покупателя" }) });
  await expect(qr).toBeVisible();
  expect(await qr.evaluate(svg => svg.outerHTML)).not.toContain(new URL(url).hash);
  await showQR.click();
  await expect(qr).toHaveCount(0);
  await page.getByRole("button", { name: "Копировать: Ссылка на досье" }).click();
  await expect(link).toBeFocused();
  await expect(page.getByText("Скопируйте выделенный текст вручную.")).toBeVisible();
  const preview = await request.get(url);
  expect(await preview.text()).not.toContain("Замена ремня ГРМ");
  const headers = { "X-Dossier-Token": new URL(url).hash.slice(1) };
  const response = await request.get("/api/v1/dossier", { headers });
  await expect(response).toBeOK();
  const html = await response.text();
  expect(html).toContain("og:title");
  expect(html).toContain("Замена ремня ГРМ");
  expect(html).toContain("CT-111");
  expect(html).not.toContain(filename);
  expect(html).not.toMatch(/Заменены ролики|А 456 МР 77|shop\.example|1234567|456789|₽/);

  await back.click();
  await expect(opener).toBeFocused();
  await opener.click();
  await expect(link).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Заменить ссылку на досье" })).toBeVisible();
  await confirmRevoke(page, "Отозвать ссылку");
  await expect(page.getByRole("button", { name: shareTitle })).toBeFocused();
  await expect(link).toHaveCount(0);
  expect((await request.get("/api/v1/dossier", { headers })).status()).toBe(404);

  await back.click();
  await expect(opener).toBeFocused();
});

test("Mini App повторяет загрузку после ошибки и делится досье через Telegram", async ({ page }) => {
  await page.route("https://telegram.org/**", (route) => route.abort());
  await page.addInitScript(() => {
    window.Telegram = {
      WebApp: {
        initData: "",
        version: "8.0",
        platform: "ios",
        ready() {},
        expand() {},
        openTelegramLink(url) {
          document.documentElement.dataset.sharedDossier = url;
        },
      },
    };
  });
  await page.goto("/");
  await page.getByRole("button", { name: "Локальный вход (dev)" }).click();
  await openServiceSection(page, "История");
  const { path } = await getActiveCar(page.request);
  await page.route(`**${path}/service-book`, (route) => route.fulfill({
    status: 503,
    json: { error: { code: "unavailable", message: "Отчёт временно недоступен." } },
  }));
  await page.getByRole("button", { name: /^Сервисная книжка/ }).click();
  const retry = page.getByRole("button", { name: "Повторить" });
  await expect(retry).toBeVisible();
  const share = page.getByRole("button", { name: shareTitle });
  await expect(share).toHaveCount(0);
  await expect(page.getByText("Сервер временно не отвечает. Попробуйте через минуту — введённые данные сохранятся.")).toBeVisible();
  await page.unroute(`**${path}/service-book`);
  await retry.click();
  await expect(share).toBeEnabled();
  await expect(retry).toBeHidden();
  await share.click();
  const url = await page.getByRole("textbox", { name: "Ссылка на досье" }).inputValue();
  await expect(page.locator("html")).toHaveAttribute("data-shared-dossier", `https://t.me/share/url?url=${encodeURIComponent(url)}`);
  await confirmRevoke(page, "Отозвать ссылку");
});

test("выборочная передача доступна только выбранному покупателю и требует подтверждения", async ({ page, browser, baseURL, request }) => {
  await page.route("https://telegram.org/**", route => route.abort());
  const telegramId = 783910000 + page.viewportSize()!.width;
  await expect(await page.request.post("/api/v1/auth/dev-login", { data: { telegramId } })).toBeOK();
  const { car, path } = await getActiveCar(page.request);
  await expect(await page.request.put(`${path}/onboarding`, { data: { name: "Volvo V60", odometerKm: 68000 } })).toBeOK();
  await expect(await page.request.post(`${path}/service-logs`, {
    data: { kind: "repair", title: "Приватное название", doneDate: "2024-06-21", odometerKm: 67500,
      amountKopecks: 8712357, comment: "Личная заметка" },
  })).toBeOK();
  const tokenResponse = await page.request.post(`${path}/automation-tokens`, {
    data: { name: "Private sensor", scope: "odometer" },
  });
  await expect(tokenResponse).toBeOK();
  const { token: sensorToken } = await tokenResponse.json();
  const observedAt = new Date(Date.now() + 1000).toISOString();
  await expect(await page.request.post("/api/v1/hooks/odometer", {
    headers: { Authorization: `Bearer ${sensorToken}`, "Idempotency-Key": "private-handover-sensor" },
    data: { odometerKm: "68400", observedAt },
  })).toBeOK();
  await expect(await page.request.post(`${path}/service-book/transfer`)).toBeOK();
  const buyer = await browser.newContext({ baseURL, serviceWorkers: "block" });
  try {
    const login = await buyer.request.post("/api/v1/auth/dev-login", { data: { telegramId: telegramId + 113_000 } });
    await expect(login).toBeOK();
    const buyerSession: SessionResponse = await login.json();
    const before: CarsResponse = await (await buyer.request.get("/api/v1/cars")).json();
    const buyerPage = await buyer.newPage();
    await buyerPage.route("https://telegram.org/**", route => route.abort());

    await page.goto("/");
    await openServiceSection(page, "История");
    await page.getByRole("button", { name: /^Сервисная книжка/ }).click();
    const transfer = page.getByRole("button", { name: "Скопировать выбранные записи истории" });
    const create = page.getByRole("button", { name: "Создать одноразовую ссылку" });
    const singleUse = page.getByRole("textbox", { name: "Одноразовая ссылка для покупателя" });

    async function prepareOffer() {
      const recipient = page.getByRole("textbox", { name: "Номер аккаунта Чек-ин покупателя" });
      await expect(recipient).toHaveAccessibleDescription(/Вход и сессии.*Номер аккаунта Чек-ин.*Telegram ID/);
      await recipient.fill("12ab");
      await expect(recipient).toHaveAttribute("aria-invalid", "true");
      await recipient.fill(String(buyerSession.user!.id));
      const work = page.getByRole("checkbox", { name: /Приватное название.*Ремонт/ });
      await work.check();
      await transfer.click();
      await transfer.click();
      await expect(recipient).toHaveValue(String(buyerSession.user!.id));
      await expect(work).toBeChecked();
      await page.getByRole("checkbox", { name: /Из расхода/ }).check();
      await page.getByRole("checkbox", { name: /Home Assistant/ }).check();
      await page.getByRole("button", { name: "Проверить выбранные записи" }).click();
      await expect(page.getByRole("heading", { name: /Номер аккаунта Чек-ин покупателя.*Выбрано записей/ })).toBeFocused();
      await expect(page.getByRole("list").filter({ hasText: "Home Assistant" })).toContainText("Из расхода");
      await expect(page.getByRole("list").filter({ hasText: "Home Assistant" })).toContainText("Приватное название");
      await expect(singleUse).toHaveCount(0);
      await create.click();
      await expect(singleUse).toHaveValue(/\/#transfer=[a-zA-Z0-9_-]+$/);
      return singleUse.inputValue();
    }

    await page.getByRole("button", { name: "Передача истории ожидает подтверждения" }).click();
    await expect(page.getByText(/Первый, кто примет её.*перейдёт в архив/)).toBeVisible();
    await confirmRevoke(page, "Отменить передачу");
    await expect(transfer).toBeVisible();
    await expect(page.getByText(/есть 7 дней/)).toBeVisible();
    const revoked = await prepareOffer();
    const payload = (url: string) => ({ token: new URLSearchParams(new URL(url).hash.slice(1)).get("transfer") });
    const previewPath = "/api/v1/history-transfers/preview";
    await confirmRevoke(page, "Отменить передачу");
    await expect(transfer).toBeVisible();
    await expect(singleUse).toHaveCount(0);
    expect((await buyer.request.post(previewPath, { data: payload(revoked) })).status()).toBe(404);
    const link = await prepareOffer();
    await expect(page.getByRole("textbox", { name: "Ссылка на досье" })).toHaveCount(0);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(page.viewportSize()!.width);
    const signedOut: HistoryTransferPreview = await (await request.post(previewPath, { data: payload(link) })).json();
    expect(signedOut).toEqual({ signIn: true });
    expect((await page.request.post(previewPath, { data: payload(link) })).status()).toBe(404);

    await buyerPage.goto(link);
    const offeredRecords = buyerPage.getByRole("list", { name: "Проверить выбранные записи" });
    await expect(offeredRecords).toContainText(/Ремонт.*Из архива владельца/);
    await expect(offeredRecords).toContainText("Из расхода");
    await expect(offeredRecords).toContainText("Home Assistant");
    const preview: HistoryTransferPreview = await (await buyer.request.post(previewPath, { data: payload(link) })).json();
    expect(JSON.stringify(preview)).not.toContain(observedAt);
    expect(JSON.stringify(preview)).not.toContain("private-handover-sensor");
    await expect(buyerPage.locator("main")).not.toContainText(/Приватное название|Личная заметка|8712357/);
    const afterPreview: CarsResponse = await (await buyer.request.get("/api/v1/cars")).json();
    expect(afterPreview.cars).toEqual(before.cars);
    await buyerPage.getByRole("button", { name: "Принять историю" }).click();
    await expect(buyerPage).toHaveURL(/\/\?car=\d+$/);
    const buyerPath = (await getActiveCar(buyer.request)).path;
    const after: ServiceBookResponse = await (await buyer.request.get(`${buyerPath}/service-book`)).json();
    expect(after.works).toMatchObject([{ kind: "repair", amountKopecks: null, comment: "", attachments: [], archived: true }]);
    expect(after.readings).toMatchObject([
      { odometerKm: 68400, captureSource: "home_assistant" },
      { odometerKm: 67500, source: "expense" },
    ]);
    expect(after.readings[0]).not.toHaveProperty("observedAt");
    expect((await page.request.get(buyerPath)).status()).toBe(404);
    expect((await buyer.request.get(path)).status()).toBe(404);
    expect((await getActiveCar(page.request)).car.id).toBe(car.id);
    const sellerBook: ServiceBookResponse = await (await page.request.get(`${path}/service-book`)).json();
    expect(sellerBook.works).toMatchObject([{ title: "Приватное название", amountKopecks: 8712357, comment: "Личная заметка" }]);
    expect((await buyer.request.post(previewPath, { data: payload(link) })).status()).toBe(404);
    await confirmRevoke(page, "Отменить передачу");
    await expect(page.getByRole("alert").filter({ hasText: "Предложение уже недоступно" })).toBeVisible();
    await expect(page.getByText("Передача отменена. История остаётся у вас.")).toHaveCount(0);
  } finally {
    await buyer.close();
  }
});

test("отдельная ссылка для СТО собирает выбранный контекст и отзывается", async ({ page }) => {
  await page.route("https://telegram.org/**", (route) => route.abort());
  await page.addInitScript(() => {
    Object.defineProperty(navigator, "share", { value: undefined });
    Object.defineProperty(navigator, "clipboard", { value: undefined });
  });
  const telegramId = 784020000 + page.viewportSize()!.width;
  await expect(await page.request.post("/api/v1/auth/dev-login", { data: { telegramId } })).toBeOK();
  const { path } = await getActiveCar(page.request);
  await expect(await page.request.patch(path, { data: { name: "BMW 330i", spec: "G20" } })).toBeOK();
  const symptom = await page.request.post(`${path}/symptoms`, {
    multipart: {
      note: "Стук на холодную",
      file: {
        name: "noise.png", mimeType: "image/png",
        buffer: readFileSync(new URL("../public/icons/icon-192.png", import.meta.url)),
      },
    },
    headers: { "Idempotency-Key": "sto-link-symptom" },
  });
  expect(symptom.status()).toBe(201);
  await expect(await page.request.post(`${path}/symptoms`, {
    multipart: { note: "Личный симптом" },
    headers: { "Idempotency-Key": "sto-link-private-symptom" },
  })).toBeOK();
  const log = await page.request.post(`${path}/service-logs`, {
    data: {
      kind: "repair", title: "Замена опоры", doneDate: "2026-11-01", odometerKm: 40000,
      amountKopecks: 991234, comment: "секретный комментарий",
    },
  });
  expect(log.status()).toBe(201);
  await expect(await page.request.post(`${path}/retrofit-projects`, {
    data: {
      title: "Подвеска", status: "in_progress", budgetKopecks: 777777, notes: "личная заметка",
      items: [{ kind: "part", title: "Амортизатор", sku: "AM-1", plannedKopecks: 456789, done: true }],
      expenseIds: [],
    },
    headers: { "Idempotency-Key": "sto-link-retrofit" },
  })).toBeOK();
  await expect(await page.request.put(`${path}/parts-plan/${crypto.randomUUID()}`, {
    data: { zone: "brakes", name: "Колодки", manufacturer: "ATE", sku: "P-1", purchaseUrl: "" },
  })).toBeOK();

  await page.goto("/");
  await openServiceSection(page, "История");
  await page.getByRole("button", { name: /^Сервисная книжка/ }).click();
  await page.getByRole("button", { name: "Собрать ссылку", exact: true }).click();
  const builder = page.locator(".sto-link-builder");
  await expect(builder).toBeVisible();
  await expect(builder).toContainText("К симптомам прилагаются их фото, видео и аудио");
  await builder.getByRole("checkbox", { name: /Стук на холодную.*фото/ }).check();
  await builder.getByRole("checkbox", { name: /Замена опоры/ }).check();
  await builder.getByRole("checkbox", { name: /Подвеска/ }).check();
  await builder.getByRole("checkbox", { name: /Колодки/ }).check();
  await builder.getByLabel("Срок действия").selectOption("1");
  await builder.getByRole("button", { name: "Создать ссылку для СТО" }).click();

  const field = page.getByRole("textbox", { name: "Ссылка для СТО" });
  await expect(field).toBeVisible();
  const url = await field.inputValue();
  expect(url).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/sto\/#[a-zA-Z0-9_-]{43}$/);
  const token = new URL(url).hash.slice(1);

  const publicPage = await page.context().newPage();
  try {
    await publicPage.setExtraHTTPHeaders({ "Accept-Language": "en-GB,en;q=0.9" });
    await publicPage.goto(url);
    await expect(publicPage.locator("html")).toHaveAttribute("lang", "en");
    await expect(publicPage.getByRole("heading", { name: "BMW 330i" })).toBeVisible();
    await expect(publicPage.getByRole("heading", { name: "Symptoms" })).toBeVisible();
    await expect(publicPage.getByText("Стук на холодную")).toBeVisible();
    await expect(publicPage.locator("img[src^='/api/v1/sto-share/media/']")).toBeVisible();
    await expect(publicPage.getByText("Замена опоры")).toBeVisible();
    await expect(publicPage.getByText("Подвеска")).toBeVisible();
    await expect(publicPage.getByText("Амортизатор")).toBeVisible();
    await expect(publicPage.getByRole("heading", { name: "Колодки" })).toBeVisible();
    await expect(publicPage.getByText("ATE · part no. P-1")).toBeVisible();
    for (const privateText of ["Личный симптом", "секретный комментарий", "личная заметка", "991234", "777777"]) {
      await expect(publicPage.getByText(privateText, { exact: false })).toHaveCount(0);
    }
    expect(await publicPage.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(publicPage.viewportSize()!.width);
  } finally {
    await publicPage.close();
  }

  await page.getByRole("button", { name: "Собрать новую подборку" }).click();
  await expect(builder.getByLabel("Срок действия")).toHaveValue("7");
  await expect(builder.getByRole("checkbox", { checked: true })).toHaveCount(0);
  await builder.getByRole("button", { name: "Отмена", exact: true }).click();
  await expect(field).toHaveValue(url);
  await confirmRevoke(page, "Отозвать доступ");
  await expect(page.getByText("Доступ для СТО отозван")).toBeVisible();
  const revoked = await page.request.get("/api/v1/sto-share", { headers: { "X-Sto-Token": token } });
  expect(revoked.status()).toBe(404);
});
