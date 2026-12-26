import type { CommitWorkOrderRequest, Expense, ServiceMapLog, ServiceMapResponse } from "../../shared/types.ts";
import { expect, getActiveCar, openTools, test } from "./garage.ts";

test("работы из Telegram дополняются без повторной записи или сдвига ТО", async ({ page }) => {
  await page.route("https://telegram.org/**", route => route.abort());
  const telegramId = 784120000 + page.viewportSize()!.width;
  await expect(await page.request.post("/api/v1/auth/dev-login", { data: { telegramId } })).toBeOK();
  const { path } = await getActiveCar(page.request);
  await expect(await page.request.put(path + "/onboarding", { data: { name: "BMW 320Li", odometerKm: 65000 } })).toBeOK();
  async function add(url: string, data: object) {
    const response = await page.request.post(path + url, { data, headers: { "Idempotency-Key": "setup-" + url.slice(1) } });
    await expect(response).toBeOK();
    return response.json();
  }
  const payment: Expense = await add("/expenses", {
    category: "service", comment: "Визит из Telegram", amountKopecks: 1530000, odometerKm: 65000,
  });
  const item = await add("/maintenance", { title: "Замена масла", kind: "service", intervalKm: 10000, dueOdometerKm: 75000 });
  const issue = await add("/issues", { title: "Подтёки масла", maintenanceItemId: item.id });
  const stock = await add("/supplies", { name: "Прокладка", location: "garage", quantity: 2, unit: "pcs" });

  // The bot writes its shared receipt outside the Mini App API.
  const logs: ServiceMapLog[] = ["Замена масла", "Диагностика"].map((title, i) => ({
    id: 902 - i, title, kind: "service", comment: "", doneDate: payment.date, odometerKm: payment.odometerKm,
    amountKopecks: i ? 130000 : 1400000, expenseId: null, maintenanceItemId: i ? null : item.id,
    issueId: null, attachmentCount: 0, createdBy: payment.createdBy, createdAt: payment.createdAt, updatedAt: payment.updatedAt,
    receipt: { expenseId: payment.id, amountKopecks: payment.amountKopecks, shared: true },
  }));
  await page.route("**" + path + "/service-map", async route => {
    const response = await route.fetch();
    const map: ServiceMapResponse = await response.json();
    map.expenses = map.expenses.filter(e => e.id !== payment.id);
    map.logs.push(...logs);
    await route.fulfill({ response, json: map });
  });
  const sent: CommitWorkOrderRequest[] = [];
  await page.route("**" + path + "/work-orders", async route => {
    sent.push(route.request().postDataJSON());
    await route.fulfill({ status: 201, json: { expenseId: payment.id, logIds: logs.map(log => log.id) } });
  });

  await page.goto("/");
  await openTools(page, "overview");
  await page.getByRole("button", { name: /Визит из Telegram/ }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByText("Действия с расходом", { exact: true }).click();
  await dialog.getByRole("button", { name: "Заказ-наряд и работы" }).click();
  for (const log of logs) await expect(dialog.locator("summary").filter({ hasText: log.title })).toBeVisible();
  await expect(dialog.getByLabel("Название работы")).toHaveCount(0);
  await expect(dialog.getByLabel("Стоимость работы с деталями")).toHaveCount(0);
  await expect(dialog.getByRole("button", { name: "Добавить работу" })).toHaveCount(0);
  await expect(dialog.getByLabel("Обновить срок ТО")).toHaveCount(0);
  const oil = dialog.locator("details").filter({ has: page.locator("summary", { hasText: "Замена масла" }) });
  if (await oil.getAttribute("open") === null) await oil.locator("summary").click();
  await oil.getByLabel("Закрыть проблему").selectOption(String(issue.id));
  await oil.getByLabel("Списать со склада").selectOption(String(stock.id));
  await oil.getByRole("button", { name: "Добавить деталь" }).click();
  await oil.getByLabel("Узел детали").selectOption("engine");
  await oil.getByLabel("Деталь и положение").fill("Масляный фильтр");
  await oil.getByLabel("Артикул", { exact: true }).fill("MANN W712");
  await dialog.getByLabel("Гарантия на весь наряд").selectOption("6");
  await dialog.getByRole("button", { name: "Подтвердить визит" }).click();
  await expect(dialog.getByText("Визит проведён")).toBeVisible();

  expect(sent).toHaveLength(1);
  const request = sent[0]!;
  expect(request).toMatchObject({ expenseId: payment.id, paidKopecks: payment.amountKopecks, warranty: { months: 6 } });
  expect(request.works).toHaveLength(logs.length);
  for (const log of logs) {
    const work = request.works.find(row => row.serviceLogId === log.id);
    expect(work).toMatchObject({ title: log.title });
    for (const field of ["amountKopecks", "zones", "maintenanceItemId"]) expect(work).not.toHaveProperty(field);
    if (log.maintenanceItemId) expect(work).toMatchObject({
      issueId: issue.id, supplies: [{ supplyId: stock.id, quantity: 1 }],
      parts: [{ name: "Масляный фильтр", sku: "MANN W712", zone: "engine" }],
    });
  }
  expect((await (await page.request.get(path + "/expenses")).json()).items).toEqual([payment]);
});
