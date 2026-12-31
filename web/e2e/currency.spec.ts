import type { ExpenseTemplateListResponse } from "../../shared/types.ts";
import { expect, expenseAmount, expenseSave, getActiveCar, openAnalytics, openCompactMore, openQuickActions, test } from "./garage.ts";

test("EUR car stores original USD payment and historical rate on reload", async ({ page }) => {
  await page.clock.setFixedTime(new Date("2026-12-12T12:00:00Z"));
  await page.route("https://telegram.org/**", (route) => route.abort());
  await expect(await page.request.post("/api/v1/auth/dev-login", { data: { telegramId: 804031 } })).toBeOK();
  await page.goto("/");
  await page.getByRole("tab", { name: "Ещё", exact: true }).click();
  await page.getByRole("button", { name: /^Мои авто/ }).click();
  await page.getByRole("button", { name: "Завершить настройку", exact: true }).click();
  const setup = page.getByRole("dialog");
  await setup.getByLabel("Марка и модель").fill("Kia Rio");
  await setup.getByLabel("Валюта учёта").selectOption("EUR");
  await setup.getByRole("button", { name: "Сохранить и продолжить" }).click();
  await setup.getByRole("button", { name: /Ввести расход вручную/ }).click();
  const form = page.getByRole("dialog", { name: "Новый расход" });
  await openCompactMore(page);
  await form.getByText("Другая валюта", { exact: true }).click();
  const official = form.getByRole("button", { name: "Взять официальный курс" });
  await page.route("**/fx/rate?*", route => route.fulfill({ status: 503, body: "" }));
  await page.evaluate(() => { document.documentElement.style.fontSize = "150%"; });
  await official.click();
  await expect(form.getByText("Курс пока недоступен")).toBeVisible();
  expect(await official.evaluate(button => {
    const details = button.closest("details")!;
    const box = button.getBoundingClientRect();
    return details.scrollWidth <= details.clientWidth + 1 && box.left >= 0 && box.right <= innerWidth;
  })).toBe(true);
  await page.evaluate(() => { document.documentElement.style.fontSize = ""; });
  await form.getByLabel("Сумма (USD)").fill("10");
  await form.getByLabel("EUR / USD").fill("0.95");
  await expect(form.getByText("Курс пока недоступен")).toBeHidden();
  await form.getByRole("button", { name: /Применить.*9,50.*EUR/ }).click();
  await expect(expenseAmount(page)).toBeEditable({ editable: false });
  await expenseSave(page).click();
  await expect(form).toBeHidden();
  await page.reload();
  await page.getByRole("tab", { name: "Расходы", exact: true }).click();
  await expect(page.locator(".mobile-month-total")).toContainText(/9,50.*EUR/);
  await page.getByRole("button", { name: /9,50.*EUR.*Журнал операций$/ }).click();
  async function openPayment() {
    await page.getByRole("button", { name: /EUR\/USD/ }).click();
    await page.getByRole("button", { name: "Изменить расход", exact: true }).click();
    await openCompactMore(page);
  }
  await openPayment();
  const edit = page.getByRole("dialog", { name: "Изменить расход" });
  await edit.getByLabel("Комментарий", { exact: true }).fill("Receipt retained");
  await expenseSave(page).click();
  await expect(edit).toBeHidden();
  const { path } = await getActiveCar(page.request);
  const records = await page.request.get(path + "/expenses?month=2026-12");
  expect((await records.json()).items).toMatchObject([{ comment: "Receipt retained", amountKopecks: 950, ledgerCurrency: "EUR",
    exchange: { currency: "USD", amountMinor: 1000, rateMicros: 950000 } }]);

  await openPayment();
  await edit.getByRole("button", { name: "Убрать конвертацию" }).click();
  await expenseAmount(page).fill("15");
  await expenseSave(page).click();
  await expect(edit).toBeHidden();
  const corrected = await page.request.get(path + "/expenses?month=2026-12");
  const [item] = (await corrected.json()).items;
  expect(item).toMatchObject({ amountKopecks: 1500, ledgerCurrency: "EUR" });
  expect(item.exchange).toBeUndefined();
});

test("EUR work orders require a manual payment and never assign document prices to jobs", async ({ page }) => {
  await page.route("https://telegram.org/**", route => route.abort());
  await expect(await page.request.post("/api/v1/auth/dev-login", { data: { telegramId: 804032 } })).toBeOK();
  const { path } = await getActiveCar(page.request);
  await expect(await page.request.put(path + "/onboarding", { data: { name: "Kia Rio", currency: "EUR" } })).toBeOK();
  await page.goto("/?action=order");
  const order = page.getByRole("dialog", { name: "Последний заказ-наряд" });
  await order.getByLabel("Текст заказ-наряда").fill("Дата 10.02.2025\nПробег 50000 км\nЗамена масла 20\nОплачено 20 ₽");
  const amount = order.getByLabel("Сумма платежа, EUR");
  await expect(order.getByLabel("Дата оплаты")).toHaveValue("2025-02-10");
  await expect(amount).toHaveValue("");
  const save = order.getByRole("button", { name: "Сохранить платёж и проверить работы" });
  await expect(save).toBeDisabled();
  await amount.fill("50");
  await save.click();
  await expect(page.getByLabel("Стоимость работы с деталями, EUR").first()).toHaveValue("");
  const list = await page.request.get(path + "/expenses?month=2025-02");
  expect((await list.json()).items).toMatchObject([{ category: "service", amountKopecks: 5000, ledgerCurrency: "EUR" }]);
});

test("quick templates and undo preserve the ledger and original foreign amount", async ({ page }) => {
  await page.clock.setFixedTime(new Date("2026-12-12T12:00:00Z"));
  await page.route("https://telegram.org/**", route => route.abort());
  await expect(await page.request.post("/api/v1/auth/dev-login", { data: { telegramId: 804033 } })).toBeOK();
  const { path, car } = await getActiveCar(page.request);
  await expect(await page.request.put(path + "/onboarding", { data: { name: "Kia Rio", currency: "EUR" } })).toBeOK();
  await expect(await page.request.post(path + "/templates", {
    data: { name: "Quick wash", category: "wash", amountKopecks: 1800 },
    headers: { "Idempotency-Key": "quick-template-eur-2026" },
  })).toBeOK();
  const data = { category: "parking", amountKopecks: 950, ledgerCurrency: "EUR", date: "2026-12-11",
    exchange: { currency: "USD", amountMinor: 1000, rateMicros: 950000 } };
  const purchase = await page.request.post(path + "/expenses", { data });
  await expect(purchase).toBeOK();
  await page.goto("/?car=" + car.id + "&expense=" + (await purchase.json()).id + "&tab=journal");
  await page.getByRole("dialog", { name: "Изменить расход" }).getByText("Действия с расходом", { exact: true }).click();
  await page.getByRole("button", { name: "Удалить запись", exact: true }).click();
  await page.getByRole("button", { name: "Да, удалить" }).click();
  await page.getByRole("button", { name: "Отменить", exact: true }).click();
  await expect(page.getByText("Запись восстановлена", { exact: true })).toBeVisible();
  const list = async () => (await (await page.request.get(path + "/expenses?month=2026-12")).json()).items;
  expect(await list()).toMatchObject([data]);
  await page.goto("/");
  await openQuickActions(page);
  await page.getByRole("button", { name: /^Quick wash/ }).click();
  await expect.poll(list).toEqual(expect.arrayContaining([expect.objectContaining({
    category: "wash", amountKopecks: 1800, ledgerCurrency: "EUR",
  })]));
});

test("English recurring payments show both actions and the ledger currency", async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem("checkin.language", "en"));
  await page.route("https://telegram.org/**", route => route.abort());
  await expect(await page.request.post("/api/v1/auth/dev-login", { data: { telegramId: 804034 } })).toBeOK();
  const { path } = await getActiveCar(page.request);
  await expect(await page.request.put(path + "/onboarding", { data: { name: "Kia Rio", currency: "EUR" } })).toBeOK();
  const { serverDay, serverDayRemainingMs }: ExpenseTemplateListResponse =
    await (await page.request.get(path + "/templates")).json();
  await page.route("**/templates", route => route.fulfill({ json: { items: [{
    id: 42, name: "Parking pass", category: "parking", recurrenceKind: "monthly",
    nextDueDate: "2024-01-01", amountKopecks: 1200, canManage: true,
  }], serverDay, serverDayRemainingMs } }));
  await page.goto("/");
  await openAnalytics(page);
  const banner = page.getByRole("region", { name: "Recurring payments due" });
  await expect(banner).toContainText(/12\sEUR/);
  await expect(banner.getByRole("button", { name: "Record payment" })).toBeEnabled();
  await expect(banner.getByRole("button", { name: "Skip" })).toBeEnabled();
});
