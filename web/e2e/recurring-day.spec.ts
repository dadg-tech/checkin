import type { ExpenseTemplateListResponse } from "../../shared/types.ts";
import { expect, getActiveCar, openAnalytics, test } from "./garage.ts";

test("показывает платежи после полуночи сервера и использует ту же дату для действий", async ({ page }) => {
  await page.route("https://telegram.org/**", route => route.abort());
  const telegramId = 783621000 + page.viewportSize()!.width;
  await expect(await page.request.post("/api/v1/auth/dev-login", { data: { telegramId } })).toBeOK();
  const { path } = await getActiveCar(page.request);
  await expect(await page.request.put(path + "/onboarding", { data: { name: "BMW 320Li", odometerKm: 65000 } })).toBeOK();

  const templates = await page.request.get(path + "/templates");
  await expect(templates).toBeOK();
  const metadata: ExpenseTemplateListResponse = await templates.json();
  const serverDay = metadata.serverDay!;
  expect(serverDay).toMatch(/^\d{4}-\d{2}-\d{2}$/);
  expect(metadata.serverDayRemainingMs).toBeGreaterThanOrEqual(0);
  expect(metadata.serverDayRemainingMs).toBeLessThanOrEqual(86_400_000);
  const midnight = Date.parse(serverDay + "T00:00:00Z");
  const previousDay = new Date(midnight - 86_400_000).toISOString().slice(0, 10);
  const nextDay = new Date(midnight + 86_400_000).toISOString().slice(0, 10);
  const scheduled = new Date(midnight);
  for (const name of ["Подтверждение", "Пропуск", "Перенос"]) {
    await expect(await page.request.post(path + "/templates", { data: {
      name, category: "insurance", amountKopecks: 50000, recurrenceKind: "yearly",
      recurrenceDay: scheduled.getUTCDate(), recurrenceMonth: scheduled.getUTCMonth() + 1,
    } })).toBeOK();
  }

  let rollover = false;
  await page.clock.install({ time: new Date(midnight - 30_000) });
  await page.route(`**${path}/templates`, async route => {
    if (route.request().method() !== "GET" || rollover) return route.continue();
    const response = await route.fetch();
    const { items }: ExpenseTemplateListResponse = await response.json();
    await route.fulfill({ response, json: {
      items: [...items, { ...items[0], id: -1, name: "Вчерашний платёж", nextDueDate: previousDay }],
      serverDay: previousDay,
      serverDayRemainingMs: 30_000,
    } });
  });

  await page.goto("/");
  await openAnalytics(page);
  const banner = page.getByRole("region", { name: "Регулярные платежи к оплате" });
  const payment = (title: string) => banner.locator(".recurring-due-payment").filter({ hasText: title });
  await expect(payment("Вчерашний платёж")).toBeVisible();
  await expect(payment("Подтверждение")).toBeHidden();
  rollover = true;
  await page.clock.fastForward(31_000);
  await expect(payment("Подтверждение")).toBeVisible();

  const confirm = page.waitForResponse(response => response.url().endsWith("/confirm") && response.request().method() === "POST");
  await payment("Подтверждение").getByRole("button", { name: "Записать", exact: true }).click();
  expect((await confirm).status()).toBe(201);
  await expect(payment("Подтверждение")).toBeHidden();

  const skip = page.waitForResponse(response => response.url().endsWith("/skip") && response.request().method() === "POST");
  await payment("Пропуск").getByRole("button", { name: "Пропустить" }).click();
  expect((await skip).status()).toBe(200);
  await expect(payment("Пропуск")).toBeHidden();

  const postponed = payment("Перенос");
  await page.clock.setFixedTime(new Date(midnight + 22 * 3_600_000));
  await postponed.getByText("Перенести", { exact: true }).first().click();
  const date = postponed.getByLabel("Новая дата платежа");
  const postpone = postponed.getByRole("button", { name: "Перенести" });
  await date.fill(serverDay);
  await expect(postpone).toBeDisabled();
  await date.fill(nextDay);
  const update = page.waitForResponse(response => response.url().includes("/templates/") && response.request().method() === "PATCH");
  await postpone.click();
  expect((await update).status()).toBe(200);
  await expect(banner).toBeHidden();
  const after: ExpenseTemplateListResponse = await (await page.request.get(path + "/templates")).json();
  expect(after.items.find(item => item.name === "Перенос")?.nextDueDate).toBe(nextDay);
});
