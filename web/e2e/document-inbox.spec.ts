import type { Page } from "@playwright/test";
import { expect, getActiveCar, openCompactMore, test } from "./garage.ts";

async function openInbox(page: Page) {
  const more = page.locator("#tab-more");
  if (await more.getAttribute("aria-selected") !== "true") await more.click();
  await page.locator("[data-documents-inbox]").click();
}

test("cached inbox distinguishes offline sources from an empty list and recovers on reconnect", async ({ page, context }) => {
  await page.route("https://telegram.org/**", route => route.abort());
  await expect(await page.request.post("/api/v1/auth/dev-login", { data: { telegramId: 786419000 + page.viewportSize()!.width } })).toBeOK();
  await page.goto("/");
  const inbox = page.getByRole("region", { name: "Входящие документы" });
  const empty = inbox.getByText("Документов пока нет.");
  await openInbox(page);
  await expect(empty).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(inbox).toHaveCount(0);
  await context.setOffline(true);
  await openInbox(page);
  await expect(inbox.getByRole("status")).toContainText(/Подключитесь к интернету.*чеки.*черновики из почты/);
  await expect(empty).toHaveCount(0);
  const retry = inbox.getByRole("button", { name: "Часть записей не загрузилась. Повторить" });
  await expect(retry).toHaveCount(0);
  await context.setOffline(false);
  await expect(empty).toBeVisible();
});

test("empty inbox opens the camera or a document picker without claiming a completed review", async ({ page }) => {
  await page.route("https://telegram.org/**", route => route.abort());
  await expect(await page.request.post("/api/v1/auth/dev-login", { data: { telegramId: 786408000 + page.viewportSize()!.width } })).toBeOK();
  await page.goto("/");
  const inbox = page.getByRole("region", { name: "Входящие документы" });
  for (const name of ["Снять чек", "Выбрать файл"]) {
    await openInbox(page);
    await expect(inbox.getByRole("status")).toHaveText("Документов пока нет.");
    const picker = page.waitForEvent("filechooser");
    await inbox.getByRole("button", { name, exact: true }).click();
    const chooser = await picker;
    expect(await chooser.element().getAttribute("capture")).toBe(name === "Снять чек" ? "environment" : null);
    if (name === "Выбрать файл") expect(await chooser.element().getAttribute("accept")).toContain("application/pdf");
    await chooser.setFiles([]);
    await page.getByRole("dialog", { name: "Новая запись" }).getByRole("button", { name: "Отмена" }).click();
  }
});

test("document review groups uploads, survives reload and reopens on new evidence", async ({ page }) => {
  await page.route("https://telegram.org/**", route => route.abort());
  await expect(await page.request.post("/api/v1/auth/dev-login", { data: { telegramId: 786402000 + page.viewportSize()!.width } })).toBeOK();
  const { path } = await getActiveCar(page.request);
  const expense = await page.request.post(path + "/expenses", {
    data: { category: "wash", amountKopecks: 100000, date: "2026-01-05", comment: "Полировка" },
  });
  await expect(expense).toBeOK();
  const { id } = await expense.json();
  async function upload(name: string) {
    await expect(await page.request.post(path + "/attachments", {
      multipart: { expenseId: String(id), file: { name, mimeType: "application/pdf", buffer: Buffer.from("%PDF-1.4\n" + name) } },
    })).toBeOK();
  }
  await upload("one.pdf");
  await upload("two.pdf");
  await page.goto("/");
  const inbox = page.getByRole("region", { name: "Входящие документы" });
  const row = inbox.getByRole("button", { name: /Полировка/ });
  await openInbox(page);
  await expect(row).toHaveCount(1);
  await expect(row).toContainText(/1\s?000\s?₽/);
  const mark = inbox.getByRole("button", { name: "Отметить проверенным", exact: true });
  await expect(mark).toHaveAccessibleDescription("Полировка");
  expect((await mark.boundingBox())!.height).toBeGreaterThanOrEqual(44);
  await mark.click();
  await expect(row).toHaveCount(1);
  await inbox.getByRole("button", { name: "Отмена", exact: true }).click();
  await page.route("**/mobile-records/events/read", route => route.fulfill({ status: 503 }), { times: 1 });
  await mark.click();
  await inbox.getByRole("button", { name: "Подтвердить", exact: true }).click();
  await expect(inbox.locator(".mobile-inbox-item").filter({ hasText: "Полировка" }).getByRole("alert"))
    .toContainText("Не удалось отметить запись как проверенную");
  await mark.click();
  await inbox.getByRole("button", { name: "Подтвердить", exact: true }).click();
  await expect(row).toHaveCount(0);
  await expect(inbox.getByRole("status")).toHaveText("Все документы проверены.");
  await page.reload();
  await openInbox(page);
  await inbox.getByRole("button", { name: "Показать проверенные записи" }).click();
  await expect(row).toHaveCount(1);
  await expect(mark).toHaveCount(0);
  await upload("three.pdf");
  await page.reload();
  await openInbox(page);
  await expect(row).toHaveCount(1);
  await row.click();
  await expect(page.getByRole("dialog", { name: "Изменить расход" })).toBeVisible();
});

test("expiring warranty opens its supporting documents from events", async ({ page }) => {
  await page.route("https://telegram.org/**", route => route.abort());
  await expect(await page.request.post("/api/v1/auth/dev-login", { data: { telegramId: 786403000 + page.viewportSize()!.width } })).toBeOK();
  const { path } = await getActiveCar(page.request);
  const startDate = new Date(Date.now() - 22 * 86400000).toISOString().slice(0, 10);
  const expense = await page.request.post(path + "/expenses", {
    data: { category: "service", amountKopecks: 100000, date: startDate, comment: "Замена ремня" },
  });
  await expect(expense).toBeOK();
  const { id } = await expense.json();
  await expect(await page.request.put(path + "/warranties/53290b45-ddc5-4e4a-a53d-6c03868f3202", {
    data: { expenseId: id, title: "Ремень", months: 1, startDate },
  })).toBeOK();
  await page.goto("/");
  await page.locator("[data-events-trigger]").click();
  await page.getByRole("button", { name: /Ремень.*Гарантия скоро закончится/ }).click();
  const inbox = page.getByRole("region", { name: "Входящие документы" });
  const warranty = inbox.getByRole("button", { name: /Ремень/ });
  await expect(warranty).toHaveAttribute("aria-expanded", "true");
  await expect(warranty).toBeFocused();
  await expect(inbox.getByText(/Найдите чек или заказ-наряд/)).toBeVisible();
  await expect(inbox.locator("input[type=file]")).toHaveCount(1);
  await expect(page.getByRole("dialog").locator(".mobile-documents-list")).toBeVisible();
});

test("opening a saved estimate in the inbox retains its identity", async ({ page }) => {
  await page.route("https://telegram.org/**", route => route.abort());
  await expect(await page.request.post("/api/v1/auth/dev-login", { data: { telegramId: 786404000 + page.viewportSize()!.width } })).toBeOK();
  const { path } = await getActiveCar(page.request);
  const result = await page.request.post(path + "/estimates", {
    headers: { "Idempotency-Key": "inbox-saved-estimate" },
    data: { text: "Замена масла 5000\nИтого 5000" },
  });
  await expect(result).toBeOK();
  const estimate = await result.json();
  await page.goto("/");
  await openInbox(page);
  const inbox = page.getByRole("region", { name: "Входящие документы" });
  await inbox.getByRole("button", { name: /Замена масла/ }).click();
  await expect(page.getByLabel("Сохранённые сметы")).toHaveValue(String(estimate.id));
  expect((await (await page.request.get(path + "/estimates")).json()).items).toHaveLength(1);
});

test("inbox reviews bank notice drafts alongside receipts with explicit linking, batch save and undo", async ({ page }) => {
  await page.route("https://telegram.org/**", route => route.abort());
  await expect(await page.request.post("/api/v1/auth/dev-login", { data: { telegramId: 786405000 + page.viewportSize()!.width } })).toBeOK();
  const { path } = await getActiveCar(page.request);
  const date = "2026-04-05";
  const receiptResponse = await page.request.post(path + "/expenses", {
    data: { category: "fuel", amountKopecks: 235040, date, comment: "Чек Татнефть" },
  });
  await expect(receiptResponse).toBeOK();
  const receipt = await receiptResponse.json();
  await expect(await page.request.post(path + "/attachments", {
    multipart: { expenseId: String(receipt.id), file: {
      name: "receipt.pdf", mimeType: "application/pdf", buffer: Buffer.from("%PDF-1.4\nreceipt"),
    } },
  })).toBeOK();
  await expect(await page.request.post(path + "/expenses", {
    data: { category: "fuel", amountKopecks: 235040, date, comment: "Другая заправка" },
  })).toBeOK();
  const issued = await page.request.post(path + "/automation-tokens", { data: { name: "Inbox notices", scope: "notice" } });
  await expect(issued).toBeOK();
  const { token } = await issued.json();
  for (const text of ["Покупка, карта *0000. 2350,40 RUB. TATNEFT. Доступно 9000,07 RUB", "Оплата СБП 870 ₽ FIT SERVICE"]) {
    await expect(await page.request.post("/api/v1/hooks/bank-notice", {
      headers: { Authorization: `Bearer ${token}` }, data: { text, date },
    })).toBeOK();
  }
  await page.goto("/");
  await openInbox(page);
  const inbox = page.getByRole("region", { name: "Входящие документы" });
  await expect(inbox.getByRole("button", { name: /Чек Татнефть/ })).toBeVisible();
  await expect(inbox.locator("details")).toHaveCount(2);
  await expect(inbox.locator(".pending-draft")).toHaveCount(0);
  const existingDraft = inbox.locator("details").filter({ hasText: "Татнефть" });
  await existingDraft.locator("summary").click();
  await expect(existingDraft.getByText(/Уведомление банка/)).toBeVisible();
  const matching = existingDraft.getByLabel(/Найдено несколько совпадений/);
  await expect(matching).toHaveValue("");
  await expect(matching.locator("option")).toHaveCount(3);
  await matching.selectOption(String(receipt.id));
  await existingDraft.getByLabel("Выбрать для общего подтверждения").check();

  const newDraft = inbox.locator("details").filter({ hasText: /fit service/i });
  await newDraft.locator("summary").click();
  await expect(newDraft.getByLabel("Категория")).toHaveValue("service");
  await newDraft.getByLabel("Категория").selectOption("wash");
  await newDraft.getByLabel("Пробег, км (необязательно)").fill("84000");
  await newDraft.getByLabel("Выбрать для общего подтверждения").check();

  await page.keyboard.press("Escape");
  await expect(inbox).toBeHidden();
  await expect(page.locator("#tab-more")).toHaveAttribute("aria-selected", "true");
  await openInbox(page);
  const post = page.waitForResponse(response => response.url().endsWith("/inbound-email/confirm-drafts") && response.request().method() === "POST");
  await inbox.getByRole("button", { name: /Подтвердить выбранные черновики.*2/ }).click();
  const { results } = await (await post).json();
  expect(results.find((item: { status: string }) => item.status === "linked").expense.id).toBe(receipt.id);
  const created = results.find((item: { status: string }) => item.status === "created").expense;
  expect(created).toMatchObject({ category: "wash", odometerKm: 84000 });

  await expect(inbox.getByRole("button", { name: /Отменить подтверждение/ })).toHaveCount(2);
  await inbox.getByRole("button", { name: /Отменить подтверждение.*Татнефть/i }).click();
  await expect(inbox.locator("summary").filter({ hasText: "Уведомление банка" })).toHaveCount(1);
  await inbox.getByRole("button", { name: /Отменить подтверждение.*FIT SERVICE/i }).click();
  await expect(inbox.locator("summary").filter({ hasText: "Уведомление банка" })).toHaveCount(2);
  await expect(await page.request.get(path + "/expenses/" + receipt.id)).toBeOK();
  expect((await page.request.get(path + "/expenses/" + created.id)).status()).toBe(404);
});

test("opening a bank notice in the full expense editor keeps the selected category and mileage", async ({ page }) => {
  await page.route("https://telegram.org/**", route => route.abort());
  await expect(await page.request.post("/api/v1/auth/dev-login", { data: { telegramId: 786409000 + page.viewportSize()!.width } })).toBeOK();
  const { path } = await getActiveCar(page.request);
  const issued = await page.request.post(path + "/automation-tokens", { data: { name: "Inbox notices", scope: "notice" } });
  await expect(issued).toBeOK();
  const { token } = await issued.json();
  await expect(await page.request.post("/api/v1/hooks/bank-notice", {
    headers: { Authorization: `Bearer ${token}` },
    data: { text: "Оплата СБП 870 ₽ FIT SERVICE", date: "2026-04-05" },
  })).toBeOK();
  await page.goto("/");
  await openInbox(page);
  const inbox = page.getByRole("region", { name: "Входящие документы" });
  const row = inbox.locator("details").filter({ hasText: /FIT SERVICE/i });
  await row.locator("summary").click();
  await row.getByLabel("Категория").selectOption("wash");
  await row.getByLabel("Пробег, км (необязательно)").fill("84000");
  await row.getByRole("button", { name: "Изменить", exact: true }).click();
  const form = page.getByRole("dialog", { name: "Новый расход" });
  await expect(inbox).toBeHidden();
  await expect(form.getByRole("button", { name: "Мойка", exact: true })).toHaveAttribute("aria-pressed", "true");
  await openCompactMore(page);
  await expect(form.getByLabel("Пробег, км")).toHaveValue("84000");
});

test("separate confirmations can each be undone after visiting Expenses", async ({ page }) => {
  await page.route("https://telegram.org/**", route => route.abort());
  await expect(await page.request.post("/api/v1/auth/dev-login", { data: { telegramId: 786406000 + page.viewportSize()!.width } })).toBeOK();
  const { path } = await getActiveCar(page.request);
  const issued = await page.request.post(path + "/automation-tokens", { data: { name: "Inbox notices", scope: "notice" } });
  await expect(issued).toBeOK();
  const { token } = await issued.json();
  for (const text of ["Покупка, карта *0000. 2350,40 RUB. TATNEFT. Доступно 9000,07 RUB", "Оплата СБП 870 ₽ FIT SERVICE"]) {
    await expect(await page.request.post("/api/v1/hooks/bank-notice", {
      headers: { Authorization: `Bearer ${token}` }, data: { text, date: "2026-04-05" },
    })).toBeOK();
  }
  await page.goto("/");
  const opener = page.locator("[data-documents-inbox]");
  const inbox = page.getByRole("region", { name: "Входящие документы" });
  await openInbox(page);
  const confirmations = [];
  for (const merchant of [/Татнефть/i, /FIT SERVICE/i]) {
    const row = inbox.locator("details").filter({ hasText: merchant });
    await row.locator("summary").click();
    const confirm = page.waitForResponse(response => /\/drafts\/\d+\/confirm$/.test(response.url()));
    await row.getByRole("button", { name: "Сохранить" }).click();
    const response = await confirm;
    expect(response.status()).toBe(201);
    const { confirmationId, id } = await response.json();
    expect(confirmationId).toMatch(/^[a-f0-9]{32}$/);
    await expect(inbox.getByRole("button", { name: new RegExp(`Отменить подтверждение.*${merchant.source}`, "i") })).toBeVisible();
    confirmations.push({ confirmationId, id, merchant });
  }
  await page.keyboard.press("Escape");
  await expect(inbox).toBeHidden();
  await page.locator("#tab-expenses").click();
  await expect(opener).toHaveCount(0);
  await openInbox(page);
  await expect(inbox.getByRole("button", { name: /Отменить подтверждение/ })).toHaveCount(2);

  for (const { confirmationId, id, merchant } of confirmations) {
    const undo = page.waitForResponse(response => /\/drafts\/\d+\/undo$/.test(response.url()));
    await inbox.getByRole("button", { name: new RegExp(`Отменить подтверждение.*${merchant.source}`, "i") }).click();
    const response = await undo;
    expect(response.request().postDataJSON()).toEqual({ confirmationId });
    expect(response.status()).toBe(204);
    expect((await page.request.get(path + "/expenses/" + id)).status()).toBe(404);
  }
  await expect(inbox.getByRole("button", { name: /Отменить подтверждение/ })).toHaveCount(0);
});

for (const role of ["viewer", "fuel_only", "editor"] as const) {
  test(`${role} can open Documents without the owner-only inbound email request`, async ({ page }) => {
    await page.route("https://telegram.org/**", route => route.abort());
    await expect(await page.request.post("/api/v1/auth/dev-login", { data: { telegramId: 786407000 + page.viewportSize()!.width } })).toBeOK();
    const { path } = await getActiveCar(page.request);
    for (const endpoint of ["/api/v1/cars", "/api/v1/auth/session"]) {
      await page.route(`**${endpoint}`, async route => {
        const response = await route.fetch();
        const body = await response.json();
        for (const car of body.cars ?? []) {
          car.accessRole = role;
          car.writesAllowed = role !== "viewer";
        }
        await route.fulfill({ response, json: body });
      });
    }
    let inboundRequests = 0;
    await page.route(`**${path}/inbound-email`, async route => {
      inboundRequests++;
      await route.fulfill({ status: 403, json: { error: { code: "forbidden", message: "Owner only" } } });
    });
    await page.goto("/");
    if (role === "viewer") {
      const banner = page.locator(".access-banner");
      await expect(banner).toContainText("попросите владельца изменить вашу роль");
      await expect(banner.getByRole("button", { name: "Проверить доступ" })).toHaveCount(0);
      await expect(banner).not.toContainText("подписк");
    }
    const loaded = page.waitForResponse(`**${path}/mobile-records/inbox`);
    await openInbox(page);
    expect((await loaded).status()).toBe(200);
    const inbox = page.getByRole("region", { name: "Входящие документы" });
    await expect(inbox).toBeVisible();
    await expect(inbox.getByRole("status")).toHaveText("Документов пока нет.");
    await expect(inbox.getByRole("button", { name: /Снять чек|Выбрать файл/ })).toHaveCount(role === "editor" ? 2 : 0);
    await expect(inbox.getByRole("button", { name: "Часть записей не загрузилась. Повторить" })).toHaveCount(0);
    expect(inboundRequests).toBe(0);
  });
}

test("closing a note returns to the same expanded inbox list and row", async ({ page }) => {
  await page.route("https://telegram.org/**", route => route.abort());
  await expect(await page.request.post("/api/v1/auth/dev-login", { data: { telegramId: 786421000 + page.viewportSize()!.width } })).toBeOK();
  const { path } = await getActiveCar(page.request);
  await page.route("**" + path + "/mobile-records", async route => {
    const response = await route.fetch();
    const records = await response.json();
    const notes = Array.from({ length: 8 }, (_, index) => ({
      id: index + 1, kind: "note", text: `Вложение ${index + 1}`, fileName: `note-${index + 1}.pdf`,
      mimeType: "application/pdf", createdAt: "2026-04-05T10:00:00Z",
    }));
    await route.fulfill({ response, json: { ...records, notes } });
  });
  await page.goto("/");
  await openInbox(page);
  const inbox = page.getByRole("region", { name: "Входящие документы" });
  const row = inbox.getByRole("button", { name: /note-8\.pdf/ });
  await expect(row).toHaveCount(0);
  await inbox.getByRole("button", { name: /Показать ещё/ }).click();
  await row.click();
  await expect(page.getByRole("dialog", { name: /Заметка/ })).toContainText("Вложение 8");
  await expect(inbox).toBeHidden();
  await page.keyboard.press("Escape");
  await expect(row).toBeVisible();
  await expect(row).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(page.locator("[data-documents-inbox]")).toBeFocused();
});
