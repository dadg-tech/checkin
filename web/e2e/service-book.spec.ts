import { expect, getActiveCar, openServiceSection, test } from "./garage.ts";
import type { CreateServiceLogResponse } from "../../shared/types.ts";

const filename = `Заказ-наряд-${"д".repeat(100)}.pdf`;
const price = /12\s?345,67\s?₽/;
const reportTitle = "Сервисная книжка";
const shareTitle = "Поделиться ссылкой на досье";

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
  await page.getByRole("button", { name: "Отозвать ссылку", exact: true }).click();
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
  await page.getByRole("button", { name: "Отозвать ссылку", exact: true }).click();
});

test("одноразовую ссылку можно создать отдельно и отменить до принятия", async ({ page }) => {
  await page.route("https://telegram.org/**", route => route.abort());
  const telegramId = 783910000 + page.viewportSize()!.width;
  await expect(await page.request.post("/api/v1/auth/dev-login", { data: { telegramId } })).toBeOK();
  const { car, path } = await getActiveCar(page.request);
  await expect(await page.request.put(`${path}/onboarding`, { data: { name: "Volvo V60", odometerKm: 68000 } })).toBeOK();
  await page.goto("/");
  await openServiceSection(page, "История");
  const opener = page.getByRole("button", { name: /^Сервисная книжка/ });
  await opener.click();
  const transfer = page.getByRole("button", { name: "Передать историю покупателю" });
  await transfer.click();
  await expect(page.getByText(/течение 7 дней/)).toBeVisible();
  const singleUse = page.getByRole("textbox", { name: "Одноразовая ссылка для покупателя" });
  await expect(singleUse).toHaveCount(0);
  await page.getByRole("button", { name: "Создать одноразовую ссылку" }).click();
  await expect(singleUse).toHaveValue(/\/#transfer=[a-zA-Z0-9_-]+$/);
  await expect(page.getByRole("textbox", { name: "Ссылка на досье" })).toHaveCount(0);
  expect((await getActiveCar(page.request)).car.id).toBe(car.id);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(page.viewportSize()!.width);

  await page.getByRole("button", { name: "Назад к Сервису" }).click();
  await opener.click();
  await page.getByRole("button", { name: "Передача ожидает подтверждения" }).click();
  await expect(singleUse).toHaveCount(0);
  await page.getByRole("button", { name: "Отменить передачу" }).click();
  await expect(transfer).toBeVisible();
  expect((await getActiveCar(page.request)).car.id).toBe(car.id);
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
        buffer: Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Wl2nH0AAAAASUVORK5CYII=", "base64"),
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
  await builder.getByRole("checkbox", { name: /Стук на холодную/ }).check();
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
    await publicPage.goto(url);
    await expect(publicPage.getByRole("heading", { name: "BMW 330i" })).toBeVisible();
    await expect(publicPage.getByRole("heading", { name: "Симптомы" })).toBeVisible();
    await expect(publicPage.getByText("Стук на холодную")).toBeVisible();
    await expect(publicPage.locator("img[src^='/api/v1/sto-share/media/']")).toBeVisible();
    await expect(publicPage.getByText("Замена опоры")).toBeVisible();
    await expect(publicPage.getByText("Подвеска")).toBeVisible();
    await expect(publicPage.getByText("Амортизатор")).toBeVisible();
    await expect(publicPage.getByRole("heading", { name: "Колодки" })).toBeVisible();
    await expect(publicPage.getByText("ATE · арт. P-1")).toBeVisible();
    for (const privateText of ["Личный симптом", "секретный комментарий", "личная заметка", "991234", "777777"]) {
      await expect(publicPage.getByText(privateText, { exact: false })).toHaveCount(0);
    }
    expect(await publicPage.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(publicPage.viewportSize()!.width);
  } finally {
    await publicPage.close();
  }

  await page.getByRole("button", { name: "Отозвать доступ" }).click();
  await expect(page.getByText("Доступ для СТО отозван")).toBeVisible();
  const revoked = await page.request.get("/api/v1/sto-share", { headers: { "X-Sto-Token": token } });
  expect(revoked.status()).toBe(404);
});
