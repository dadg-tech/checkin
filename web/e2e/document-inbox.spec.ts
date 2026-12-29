import { expect, getActiveCar, test } from "./garage.ts";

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
  await page.locator("[data-documents-inbox]").click();
  await expect(row).toHaveCount(1);
  await inbox.getByRole("button", { name: "Проверено", exact: true }).click();
  await expect(row).toHaveCount(0);
  await page.reload();
  await page.locator("[data-documents-inbox]").click();
  await inbox.getByRole("button", { name: "Показать проверенные записи" }).click();
  await expect(row).toHaveCount(1);
  await upload("three.pdf");
  await page.reload();
  await page.locator("[data-documents-inbox]").click();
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
  await inbox.getByRole("button", { name: /Ремень/ }).click();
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
  await page.locator("[data-documents-inbox]").click();
  const inbox = page.getByRole("region", { name: "Входящие документы" });
  await inbox.getByRole("button", { name: /Замена масла/ }).click();
  await expect(page.getByLabel("Сохранённые сметы")).toHaveValue(String(estimate.id));
  expect((await (await page.request.get(path + "/estimates")).json()).items).toHaveLength(1);
});
