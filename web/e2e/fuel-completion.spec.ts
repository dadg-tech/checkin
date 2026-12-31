import type { Page } from "@playwright/test";
import type { CreateExpenseRequest, Expense, ExpenseListResponse } from "../../shared/types.ts";
import { expect, getActiveCar, installTelegramBackButton, openAnalytics, test } from "./garage.ts";

const anchor = { category: "fuel", amountKopecks: 240000, liters: 35, odometerKm: 84220, date: "2026-12-07" } as const;
const paid = { category: "fuel", amountKopecks: 252000, date: "2026-12-12" } as const;

async function setup(page: Page, account: number, entries: CreateExpenseRequest[]) {
  await page.clock.setFixedTime(new Date("2026-12-12T12:00:00Z"));
  await page.route("https://telegram.org/**", route => route.abort());
  const telegramId = account + page.viewportSize()!.width;
  await expect(await page.request.post("/api/v1/auth/dev-login", { data: { telegramId } })).toBeOK();
  const { path } = await getActiveCar(page.request);
  const items: Expense[] = [];
  for (const data of entries) {
    const response = await page.request.post(path + "/expenses", { data });
    await expect(response).toBeOK();
    items.push(await response.json());
  }
  const trend = page.getByRole("region", { name: "Динамика топлива" });
  const editor = page.getByRole("dialog", { name: "Редактировать запись" });
  return {
    items, path, trend, editor,
    async open() {
      await page.goto("/");
      await openAnalytics(page);
    },
    async list() {
      const response = await page.request.get(path + "/expenses");
      await expect(response).toBeOK();
      return (await response.json() as ExpenseListResponse).items;
    },
    complete: trend.getByRole("button", { name: "Дополнить заправку" }),
    liters: editor.getByLabel("Литры", { exact: true }),
    mileage: editor.getByLabel("Пробег, км"),
    save: editor.getByRole("button", { name: "Сохранить", exact: true }),
  };
}

test("из динамики в редактор и обратно без новой оплаты, включая отмену в Mini App", async ({ page }) => {
  await installTelegramBackButton(page);
  const { items, path, open, list, trend, complete, editor, liters, mileage, save } = await setup(page, 796100000, [
    { ...anchor, amountKopecks: 210000, odometerKm: 83720, date: "2026-12-01" },
    anchor, { ...paid, comment: "АИ-95" },
    { category: "wash", amountKopecks: 300000, date: paid.date },
    { category: "service", amountKopecks: 520000, date: paid.date },
    { category: "other", amountKopecks: 270000, date: paid.date },
    { category: "insurance", amountKopecks: 410000, date: paid.date },
    { category: "parking", amountKopecks: 350000, date: paid.date },
  ]);
  const before = await list();
  const writes: string[] = [];
  page.on("request", req => {
    if (req.method() !== "GET" && req.url().includes(path + "/expenses")) writes.push(req.method() + " " + new URL(req.url()).pathname);
  });
  await open();
  const summary = page.getByRole("region", { name: "Итог за месяц" });
  await expect(summary).toContainText(/25\s520\s₽/);
  await expect(trend).toContainText(/7,0\sл\/100\sкм/);
  await expect(trend).toContainText("Расчёт за 1–7 декабря");
  await expect(trend).toContainText(/Заправка 12 декабря\s*2\s520\s₽/);
  await expect(trend).toContainText("Не хватает литров и пробега.");
  await expect(complete).toHaveCount(1);
  await complete.click();
  await expect(liters).toBeFocused();
  await expect(editor).toContainText(/2\s520\s₽/);
  await expect(editor.getByLabel("Заметка")).toHaveValue("АИ-95");
  await expect(editor.getByLabel("Полный бак")).toBeChecked();
  await expect(editor.getByRole("button", { name: "Повторить расход" })).toHaveCount(0);
  await expect(save).toBeDisabled();
  await liters.fill("10");
  await page.evaluate(() => window.dispatchEvent(new Event("telegram-back")));
  await expect(editor).toBeHidden();
  expect(await list()).toEqual(before);
  expect(writes).toEqual([]);

  await complete.click();
  await expect(liters).toHaveValue("");
  await liters.fill("40");
  await liters.press("Enter");
  await expect(mileage).toBeFocused();
  await mileage.fill("84 720");
  await expect(editor.getByLabel("Цена, ₽/л")).toHaveValue("63");
  await expect(editor.getByLabel("Цена, ₽/л")).toHaveJSProperty("readOnly", true);
  expect(await editor.locator(".sheet-body").evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
  await save.click();
  await expect(editor).toBeHidden();
  await expect(trend.getByRole("heading", { name: "Динамика топлива" })).toBeFocused();
  await expect(trend.getByRole("heading", { name: "Динамика топлива" })).toBeInViewport();
  await expect(trend).toContainText("Расчёт за 7–12 декабря");
  await expect(trend).toContainText(/8,0\sл\/100\sкм/);
  await expect(trend).toContainText(/63,00\s₽\/л/);
  const consumptionChart = trend.getByRole("slider", { name: "Расход топлива, график" });
  await expect(consumptionChart.locator("svg").first()).toBeVisible();
  await expect(consumptionChart).toHaveAttribute("aria-valuetext", /8,0\sл\/100\sкм/);
  await expect(complete).toHaveCount(0);
  await expect(trend).not.toContainText("Не хватает");
  await expect(summary).toContainText(/25\s520\s₽/);
  await expect(summary).toContainText(/110\sл/);
  const target = items[2]!;
  expect(writes).toEqual(["PATCH " + path + "/expenses/" + target.id]);
  const after = await list();
  expect(after).toHaveLength(8);
  expect(after.filter(item => item.id !== target.id)).toEqual(before.filter(item => item.id !== target.id));
  expect(after.find(item => item.id === target.id)).toMatchObject({
    ...target, liters: 40, odometerKm: 84720, updatedAt: expect.any(String),
  });
  expect(await page.getByRole("main").evaluate(el => el.scrollWidth - el.clientWidth)).toBe(0);
});

test("ошибка и потеря ответа при правке за сверенный прошлый месяц", async ({ page }) => {
  const { items, path, open, list, trend, complete, editor, liters, mileage, save } = await setup(page, 796110000, [
    { ...anchor, date: "2026-11-01" }, { ...paid, date: "2026-11-07", liters: 40 },
  ]);
  const target = items[1]!;
  await expect(await page.request.post(path + "/bank-imports", {
    headers: { "Idempotency-Key": "reconcile-november" },
    data: {
      items: [{ bank: "tbank", fingerprint: "a".repeat(64), merchant: "АЗС", category: "fuel",
        amountKopecks: target.amountKopecks, date: target.date, linkExpenseId: target.id }],
      reconciliation: { month: "2026-11", revision: 2 },
    },
  })).toBeOK();
  await open();
  await expect(trend).toContainText("Не хватает пробега.");
  await complete.click();
  await expect(mileage).toBeFocused();
  await expect(liters).toHaveValue("40");
  await expect(editor).toContainText("Сохранение снимет отметку о сверке за ноябрь 2026");
  await mileage.fill("84220");
  await save.click();
  await expect(editor.getByRole("alert")).toContainText(/больше 84\s220 км/);
  await mileage.fill("84720");
  const patches: string[] = [];
  await page.route("**" + path + "/expenses/" + target.id, async route => {
    if (route.request().method() !== "PATCH") return route.continue();
    patches.push(route.request().postData()!);
    if (patches.length === 1) return route.fulfill({ status: 503, json: {} });
    if (patches.length === 2) {
      await expect(await route.fetch()).toBeOK();
      return route.abort();
    }
    await route.continue();
  });
  await save.evaluate((button: HTMLButtonElement) => { button.click(); button.click(); });
  const retry = editor.getByRole("button", { name: "Повторить" });
  await expect(retry).toBeVisible();
  expect(patches).toHaveLength(1);
  expect((await list())[0]).toEqual(target);
  await expect(mileage).toHaveValue("84720");
  await retry.click();
  await expect(retry).toBeEnabled();
  await retry.click();
  await expect(editor).toBeHidden();
  expect(patches).toHaveLength(3);
  expect(new Set(patches).size).toBe(1);
  expect(JSON.parse(patches[0]!)).not.toHaveProperty("amountKopecks");
  expect(JSON.parse(patches[0]!)).not.toHaveProperty("date");
  await expect(trend).toContainText("включая декабрь 2026");
  await expect(trend).toContainText("Расчёт за 1–7 ноября");
  await expect(complete).toHaveCount(0);
  expect(await list()).toHaveLength(2);
});

test("частичная заправка без объёма, пока нет второго полного бака", async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem("checkin_theme_pref", "light"));
  const { open, list, trend, complete, editor, liters, save } = await setup(page, 796120000, [
    anchor, { ...paid, isFullTank: false },
  ]);
  await open();
  await expect(trend).toContainText("Не хватает литров.");
  await expect(trend).toContainText("При следующей заправке до полного бака");
  await complete.click();
  await expect(liters).toBeFocused();
  await expect(editor.getByLabel("Полный бак")).not.toBeChecked();
  await liters.fill("12,5");
  await save.click();
  await expect(editor).toBeHidden();
  await expect(trend).toContainText(/201,60\s₽\/л/);
  await expect(complete).toHaveCount(0);
  await expect(trend).not.toContainText(/л\/100/);
  await expect(trend).toContainText("При следующей заправке до полного бака");
  expect((await list())[0]).toMatchObject({ isFullTank: false, liters: 12.5, odometerKm: null });
});

test("после сбоя загрузки и параллельной правки остаётся одна актуальная подсказка", async ({ page }) => {
  const { items, path, open, list, trend, complete, editor, liters, mileage, save } = await setup(page, 796130000, [
    anchor,
    { ...paid, date: "2026-12-09", liters: 35 },
    { ...paid, date: "2026-12-10", amountKopecks: 63000, isFullTank: false },
    { ...paid, liters: 30, odometerKm: 85220 },
  ]);
  const history = "**" + path + "/analytics/fuel?*";
  await page.route(history, route => route.fulfill({ status: 503, json: {} }));
  await open();
  await expect(trend).toContainText("Не удалось загрузить динамику топлива");
  await expect(complete).toHaveCount(0);
  await page.unroute(history);
  await trend.getByRole("button", { name: "Повторить" }).click();
  await expect(trend).toContainText("нужно дополнить несколько заправок");
  await expect(trend).toContainText("Заправка 10 декабря");
  await expect(complete).toHaveCount(1);
  await complete.click();
  await liters.fill("15");
  const otherEdit = await page.request.patch(path + "/expenses/" + items[2]!.id, { data: { liters: 10 } });
  await expect(otherEdit).toBeOK();
  await save.click();
  await expect(editor.getByRole("alert")).toContainText("Данные заправки или сверка изменились");
  await editor.getByRole("button", { name: "Отмена" }).click();
  await expect(trend).toContainText("Заправка 9 декабря");
  await expect(trend).not.toContainText("нужно дополнить несколько");
  await complete.click();
  await expect(mileage).toBeFocused();
  await expect(editor).toContainText("Предыдущий полный бак · 84 220 км");
  await expect(editor).toContainText("Следующий полный бак · 85 220 км");
  await mileage.fill("84720");
  await save.click();
  await expect(editor).toBeHidden();
  await expect(trend).toContainText(/8,0\sл\/100\sкм/);
  await expect(complete).toHaveCount(0);
  expect((await list()).find(item => item.id === items[2]!.id)?.liters).toBe(10);
});
