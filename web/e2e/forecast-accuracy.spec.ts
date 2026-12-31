import { expect, getActiveCar, openAnalytics, test } from "./garage.ts";
import type { Page } from "@playwright/test";
import type { ExpenseTemplate, MaintenanceItem } from "../../shared/types.ts";

const dayMs = 86_400_000;

async function openBudget(page: Page) {
  await openAnalytics(page);
  const opener = page.getByRole("button", { name: /^(Аналитика и выписки|Analytics & statements)$/ });
  const showReport = page.locator("[data-show-report]");
  await expect(opener.or(showReport).first()).toBeVisible();
  if (!await opener.isVisible() && await showReport.isVisible()) {
    await showReport.click();
  }
  await opener.click();
  await page.getByRole("button", { name: /Прогноз (расходов|обслуживания)/ }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByText("Бюджет расходов", { exact: true }).click();
  return dialog;
}

test("сравнивает исходный бюджет с расходами после завершения периода", async ({ page }) => {
  await page.route("https://telegram.org/**", route => route.abort());
  const telegramId = 783619000 + page.viewportSize()!.width;
  await expect(await page.request.post("/api/v1/auth/dev-login", { data: { telegramId } })).toBeOK();
  const { path } = await getActiveCar(page.request);
  await expect(await page.request.put(path + "/onboarding", { data: { name: "BMW 320Li", odometerKm: 65000 } })).toBeOK();
  const now = new Date();
  const serverDay = now.toISOString().slice(0, 10);
  await page.clock.setFixedTime(new Date(now.getTime() + dayMs));
  const oilResponse = await page.request.post(path + "/maintenance", { data: {
    title: "Замена масла", kind: "service", dueDate: serverDay, expectedAmountKopecks: 900000,
  } });
  await expect(oilResponse).toBeOK();
  const oil: MaintenanceItem = await oilResponse.json();
  await expect(await page.request.post(path + "/maintenance", { data: {
    title: "Полис ОСАГО", kind: "document", dueDate: serverDay, expectedAmountKopecks: 100000,
  } })).toBeOK();
  const templateResponse = await page.request.post(path + "/templates", { data: {
    name: "Полис ОСАГО", category: "insurance", amountKopecks: 100000,
    recurrenceKind: "yearly", recurrenceDay: now.getUTCDate(), recurrenceMonth: now.getUTCMonth() + 1,
  } });
  await expect(templateResponse).toBeOK();
  const policy: ExpenseTemplate = await templateResponse.json();

  const openHistory = async () => {
    const dialog = await openBudget(page);
    await dialog.getByText("Сохранённые бюджеты и фактические расходы", { exact: true }).click();
    return dialog;
  };

  await page.goto("/");
  let dialog = await openHistory();
  const running = dialog.getByLabel(/Расходы на поездки за месяц/);
  await running.fill("5000");
  const save = dialog.getByRole("button", { name: "Сохранить текущий бюджет" });
  const resolution = dialog.getByRole("combobox", { name: /Полис ОСАГО/ });
  const total = dialog.locator("details[open] .own-value");
  await expect(total).toHaveText(/25\s000\s₽/);
  await expect(save).toBeDisabled();
  await resolution.selectOption("both");
  await expect(total).toHaveText(/26\s000\s₽/);
  await expect(save).toBeEnabled();
  await resolution.selectOption("once");
  await expect(total).toHaveText(/25\s000\s₽/);
  await save.click();
  await expect(dialog).toContainText(/По бюджету 15\s000\s₽/);
  await expect(dialog).toContainText("Сравнено периодов: 0 из 3");
  await running.fill("9999");
  await expect(dialog).toContainText(/По бюджету 15\s000\s₽/);
  await expect(await page.request.post(`${path}/maintenance/${oil.id}/complete`, {
    data: { doneDate: serverDay, amountKopecks: 900000 },
  })).toBeOK();
  await expect(await page.request.post(`${path}/templates/${policy.id}/confirm`, {
    data: { dueDate: serverDay }, headers: { "Idempotency-Key": "budget-policy" },
  })).toBeOK();
  for (const [category, amountKopecks] of [["fuel", 600000], ["service", 250000]] as const) {
    await expect(await page.request.post(path + "/expenses", {
      data: { date: serverDay, category, amountKopecks },
    })).toBeOK();
  }

  const afterFirstPeriod = new Date(now.getTime() + 35 * dayMs);
  await page.clock.setFixedTime(afterFirstPeriod);
  await page.reload();
  dialog = await openHistory();
  await expect(dialog).toContainText("Сравнено периодов: 1 из 3");
  await expect(dialog).toContainText(/По бюджету 15\s000\s₽/);
  await expect(dialog).toContainText(/По записям 16\s000\s₽ · разница \+1\s000\s₽/);
  await expect(dialog).toContainText(/Расходы вне бюджета: 2\s500\s₽/);
  const remove = dialog.getByRole("button", { name: "Удалить этот бюджет" });
  await remove.click();
  const confirmation = page.getByRole("alertdialog", { name: /Удалить бюджет за период/ });
  await expect(confirmation.getByRole("button", { name: "Отмена" })).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(dialog).toContainText("Сравнено периодов: 1 из 3");
  await remove.click();
  await confirmation.getByRole("button", { name: "Удалить этот бюджет" }).click();
  await expect(dialog).toContainText("Бюджет удалён.");
  await expect(dialog.getByText("Сохранённые бюджеты и фактические расходы", { exact: true })).toBeFocused();
  await expect(dialog).toContainText("Для этого авто и валюты пока нет сохранённых бюджетов.");
});

test("показывает оценку топлива по пробегу без текста об истории", async ({ page }) => {
  await page.route("https://telegram.org/**", route => route.abort());
  const telegramId = 783620000 + page.viewportSize()!.width;
  await expect(await page.request.post("/api/v1/auth/dev-login", { data: { telegramId } })).toBeOK();
  const { path } = await getActiveCar(page.request);
  const now = new Date();
  const today = now.toISOString().slice(0, 10);
  await page.clock.setFixedTime(now);
  await expect(await page.request.put(path + "/onboarding", { data: { name: "BMW 320Li", odometerKm: 65000 } })).toBeOK();
  for (const [date, odometerKm] of [
    [new Date(now.getTime() - 10 * dayMs).toISOString().slice(0, 10), 64500],
    [today, 65000],
  ] as const) {
    await expect(await page.request.post(path + "/expenses", { data: {
      date, odometerKm, category: "fuel", amountKopecks: 300000, liters: 40, isFullTank: true,
    } })).toBeOK();
  }

  await page.goto("/");
  const dialog = await openBudget(page);
  await expect(dialog).toContainText(/В том числе топливо на 9\s000\s₽/);
  await expect(dialog).toContainText(/Откладывать в месяц 9\s000\s₽/);
  await expect(dialog).toContainText("В итог вошли известные расходы.");
  await expect(dialog.getByText(/Оценка расходов на поездки за месяц по истории|undefined/)).toHaveCount(0);
});
