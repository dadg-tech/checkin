import type { CreateExpenseRequest, Expense } from "../../shared/types.ts";
import { expect, getActiveCar, test } from "./garage.ts";

test("расход учитывает дозаправку, а цена литра пересчитывает сумму", async ({ page }) => {
  await page.clock.setFixedTime(new Date("2024-02-22T12:00:00Z"));
  await page.route("https://telegram.org/**", (route) => route.abort());
  await expect(await page.request.post("/api/v1/auth/dev-login")).toBeOK();
  const { path } = await getActiveCar(page.request);
  await page.goto("/");
  await page.getByRole("tab", { name: "Расходы", exact: true }).click();
  await page.getByRole("button", { name: "Аналитика", exact: true }).click();
  const trend = page.getByRole("region", { name: "Динамика топлива" });
  await expect(trend).toContainText("Добавьте объём хотя бы одной заправки.");

  const entries = [
    { category: "fuel", date: "2024-01-01", amountKopecks: 300000, liters: 50, odometerKm: 80000 },
    { category: "fuel", date: "2024-01-12", amountKopecks: 248000, liters: 40, odometerKm: 80400 },
    { category: "fuel", date: "2024-01-15", amountKopecks: 75600, liters: 12, isFullTank: false },
  ] satisfies CreateExpenseRequest[];
  const ids: number[] = [];
  for (const data of entries) {
    const response = await page.request.post(`${path}/expenses`, { data });
    await expect(response).toBeOK();
    ids.push((await response.json() as Expense).id);
  }
  await page.reload();
  await page.getByRole("tab", { name: "Главная", exact: true }).click();
  await page.getByRole("button", { name: "Добавить расход", exact: true }).first().click();
  const dialog = page.getByRole("dialog", { name: "Новый расход" });
  await dialog.getByRole("button", { name: "Литры, пробег и заметка" }).click();
  const price = dialog.getByLabel("Цена, ₽/л");
  const liters = dialog.getByLabel("Литры", { exact: true });
  const amount = dialog.getByLabel(/Сумма в рублях/);
  const save = dialog.getByRole("button", { name: "Сохранить", exact: true });
  await expect(dialog.getByRole("checkbox", { name: "Полный бак" })).toBeChecked();
  await expect(dialog.getByRole("checkbox", { name: "Предыдущая заправка пропущена" })).not.toBeChecked();
  await price.fill("63,55");
  await save.click();
  await expect(dialog.getByRole("alert")).toContainText("Укажите объём заправки");
  await liters.fill("36");
  await expect(amount).toHaveValue("2287.80");
  await liters.fill("35,5");
  await expect(amount).toHaveValue("2256.03");
  await expect(save).toContainText(/2\s256,03\s₽/);
  await amount.fill("2260");
  await expect(save).toContainText(/2\s260\s₽/);
  await expect(price).toHaveValue("63.66");
  await price.fill("63,55");
  await dialog.getByLabel("Пробег, км").fill("80900");
  const saved = page.waitForResponse((res) => res.request().method() === "POST" && res.url().endsWith(`${path}/expenses`));
  await save.click();
  await expect(dialog).toBeHidden();
  const expense: Expense = await (await saved).json();
  ids.push(expense.id);
  expect(expense).toMatchObject({ amountKopecks: 225603, liters: 35.5, isFullTank: true, missedPrevious: false });

  await page.getByRole("tab", { name: "Расходы", exact: true }).click();
  await page.getByRole("button", { name: "Аналитика", exact: true }).click();
  const consumption = trend.getByRole("region", { name: "Расход топлива" });
  await expect(consumption.getByRole("img", { name: "Расход топлива, график" })).toBeVisible();
  await expect(trend.getByRole("img", { name: "Цена за литр, график" })).toBeVisible();
  await consumption.getByText("Значения за период", { exact: true }).press("Enter");
  await expect(consumption.getByRole("listitem").filter({ hasText: "22 фев" })).toContainText(/9,5\sл\/100\sкм/);
  await expect(trend).toContainText(/63,55\s₽\/л/);
  await expect.poll(() => page.getByRole("main").evaluate((el) => el.scrollWidth - el.clientWidth)).toBe(0);

  const largest = page.getByRole("region", { name: "Крупнейшие расходы" });
  await largest.getByRole("button", { name: /Топливо/ }).click();
  const editor = page.getByRole("dialog", { name: "Редактировать запись" });
  const missed = editor.getByRole("checkbox", { name: "Предыдущая заправка пропущена" });
  await missed.check();
  await editor.getByRole("button", { name: "Сохранить", exact: true }).click();
  await expect(editor).toBeHidden();
  await expect(consumption.getByRole("img")).toHaveCount(0);
  await expect(consumption).toContainText(/10,0\sл\/100\sкм/);
  await expect(trend.getByRole("img", { name: "Цена за литр, график" })).toBeVisible();

  await largest.getByRole("button", { name: /Топливо/ }).click();
  await expect(missed).toBeChecked();
  await missed.uncheck();
  await editor.getByRole("button", { name: "Сохранить", exact: true }).click();
  await expect(editor).toBeHidden();
  await expect(consumption.getByRole("img", { name: "Расход топлива, график" })).toBeVisible();
  await trend.scrollIntoViewIfNeeded();
  for (const id of ids) {
    await expect(await page.request.delete(`${path}/expenses/${id}`)).toBeOK();
  }
});
