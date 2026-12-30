import type { Page } from "@playwright/test";
import { expect, getActiveCar, test } from "./garage.ts";

async function prepareGarage(page: Page, account: number) {
  test.skip(page.viewportSize()!.width >= 768, "Compact garage only");
  await page.route("https://telegram.org/**", route => route.abort());
  await page.clock.setFixedTime(new Date("2026-12-12T12:00:00Z"));
  await expect(await page.request.post("/api/v1/auth/dev-login", {
    data: { telegramId: account + page.viewportSize()!.width },
  })).toBeOK();
  const { path } = await getActiveCar(page.request);
  await expect(await page.request.put(path + "/onboarding", { data: { skip: true } })).toBeOK();
  return path;
}

test("six-digit odometer shows the measurement date beside the car", async ({ page }) => {
  const path = await prepareGarage(page, 747533000);
  await expect(await page.request.post(path + "/odometer", {
    data: { recordedDate: "2026-12-11", odometerKm: 184312 },
  })).toBeOK();
  await page.goto("/");
  const date = page.locator(".auto-mileage time");
  await expect(date).toHaveText("11 дек");
  await expect(page.locator(".auto-mileage strong")).toContainText(/184\s312/);
  const bounds = (await date.boundingBox())!;
  expect(bounds.x + bounds.width).toBeLessThanOrEqual((await page.locator(".auto-photo").boundingBox())!.x);
});

test("matching mileage readings keep both sources and closing discards edits", async ({ page }) => {
  const path = await prepareGarage(page, 747531000);
  for (const recordedDate of ["2026-12-11", "2026-12-12"]) {
    await expect(await page.request.post(path + "/odometer", { data: { recordedDate, odometerKm: 84312 } })).toBeOK();
  }
  await expect(await page.request.post(path + "/expenses", {
    data: { date: "2026-12-12", category: "fuel", liters: 31, amountKopecks: 208000, odometerKm: 84312 },
  })).toBeOK();
  await page.goto("/");
  await page.locator("#tab-expenses").click();
  await expect(page.locator(".mobile-month-total strong")).toContainText(/2\s080\s₽/);
  const fuel = page.locator(".money-fuel-stats");
  await expect(fuel).toContainText(/31\sл/);
  await expect(fuel).toContainText(/67,10\s₽/);
  await fuel.click();
  const stats = page.getByRole("dialog", { name: "Статистика топлива" });
  await expect(stats).toBeVisible();
  await stats.locator(".panel-close").click();
  await page.locator("#tab-overview").click();
  await page.locator(".auto-mileage").click();
  const dialog = page.getByRole("dialog", { name: "Автомобиль" });
  await expect(dialog.locator(".odo-history-row").filter({ hasText: /84\s312/ })).toHaveCount(2);
  const summary = dialog.locator(".odo-history-row summary");
  await expect(summary.locator("svg")).toHaveCount(1);
  expect(await summary.evaluate(el => getComputedStyle(el, "::after").content)).toBe("none");
  await summary.click();
  await expect(dialog.getByText("Вручную", { exact: true })).toBeVisible();
  await expect(dialog.getByText("Заправка", { exact: true })).toBeVisible();
  const input = dialog.getByLabel("Текущий пробег в километрах");
  await expect(dialog.getByRole("button", { name: "Заправка", exact: true })).toBeVisible();
  await expect(dialog.getByRole("button", { name: "Вручную" })).toHaveCount(0);
  await input.fill("84320");
  await expect(dialog.locator(".odo-source-link")).toHaveCount(0);
  const close = dialog.getByRole("button", { name: "Закрыть без сохранения", exact: true });
  const discard = page.getByRole("alertdialog", { name: "Закрыть без сохранения?" });
  await close.click();
  await discard.getByRole("button", { name: "Продолжить ввод", exact: true }).click();
  await expect(input).toHaveValue("84320");
  await expect(input).toBeFocused();
  await close.click();
  await discard.getByRole("button", { name: "Не сохранять", exact: true }).click();
  await expect(dialog).toBeHidden();
  await expect(page.locator(".auto-mileage strong")).toContainText(/84\s312/);
  await page.locator(".auto-mileage").click();
  await expect(input).toHaveValue("84312");
  if (!await dialog.locator("details.odo-history-row[open]").count()) await summary.click();
  await dialog.getByRole("button", { name: "Заправка", exact: true }).click();
  await expect(page.getByRole("dialog", { name: "Изменить расход" })).toBeVisible();
});

test("OSAGO date preview distinguishes expired, today and upcoming dates before saving", async ({ page }) => {
  await prepareGarage(page, 747532000);
  await page.goto("/");
  await page.locator('[data-document-expiry="osago"]').click();
  const dialog = page.getByRole("dialog", { name: "ОСАГО" });
  const date = dialog.getByLabel("Дата окончания");
  await dialog.getByText("Дата окончания", { exact: true }).click();
  await expect(date).toBeFocused();
  const status = dialog.getByRole("status");
  await date.fill("2026-12-11");
  await expect(status).toHaveText("Полис истёк");
  await date.fill("2026-12-12");
  await expect(status).toHaveText("Срок истекает сегодня");
  await date.fill("2026-12-24");
  await expect(status).toHaveText("Срок истекает через 12 дней");
  await date.fill("");
  await expect(status).toBeHidden();
});

test("a future OSAGO policy alone does not imply cover today", async ({ page }) => {
  const path = await prepareGarage(page, 747532101);
  await expect(await page.request.post(path + "/insurance-policies", { data: {
    kind: "osago", company: "Тест", policyNumber: "01", startDate: "2026-12-16", endDate: "2027-12-15", premiumKopecks: null, notes: "",
  } })).toBeOK();
  await page.goto("/");
  const card = page.locator('.deadline-ring[data-kind="osago"]');
  await expect(card).toContainText("Нет записи о действующем полисе");
  await expect(card).toContainText("16.12.2026");
  await card.click();
  await expect(page.getByRole("dialog", { name: "ОСАГО" })).toContainText("Нет записи о действующем полисе");
});

test("dismissing a document task restores the policy list and the originating row", async ({ page }) => {
  const path = await prepareGarage(page, 747532102);
  const title = "Продлить диагностическую карту";
  await expect(await page.request.post(path + "/maintenance", { data: {
    title, kind: "document", dueDate: "2026-12-21",
  } })).toBeOK();
  await page.goto("/");
  const opener = page.locator("[data-documents]");
  await opener.click();
  const list = page.getByRole("dialog", { name: "Полисы и сроки" });
  const row = list.getByRole("button", { name: new RegExp(title) });
  await row.click();
  await expect(list).toHaveCount(0);
  await expect(page.getByRole("dialog", { name: "Задача", exact: true })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(row).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(opener).toBeFocused();
});

test("an OSAGO coverage gap shows the next start date and keeps the previous expiry event", async ({ page }) => {
  const path = await prepareGarage(page, 747537000);
  for (const [startDate, endDate] of [["2025-12-12", "2026-12-11"], ["2026-12-15", "2027-12-14"]]) {
    await expect(await page.request.post(path + "/insurance-policies", { data: {
      kind: "osago", company: "Тест", policyNumber: startDate, startDate, endDate, premiumKopecks: null, notes: "",
    } })).toBeOK();
  }
  await page.goto("/");
  const card = page.locator('.deadline-ring[data-kind="osago"]');
  await expect(card).toContainText("Нет записи о действующем полисе");
  await expect(card).toContainText("15.12.2026");
  await page.locator(".events-trigger").click();
  await expect(page.locator(".notif-item").filter({ hasText: "ОСАГО" })).toContainText("Срок истёк · 11 дек.");
});

test("garage search keeps the old vehicle commands and opens the intended destination", async ({ page }) => {
  await prepareGarage(page, 747534000);
  await page.goto("/");
  const search = page.getByRole("button", { name: "Поиск по приложению" });
  const dialog = page.getByRole("dialog", { name: "Поиск по приложению" });
  await search.click();
  await dialog.getByRole("combobox").fill("Мои авто");
  await dialog.getByRole("option", { name: "Сменить автомобиль" }).click();
  const picker = page.getByRole("dialog", { name: "Автомобили", exact: true });
  await expect(picker).toBeVisible();
  await picker.locator(".panel-close").click();
  await page.locator("#tab-maintenance").click();
  await search.click();
  await dialog.getByRole("combobox").fill("авто");
  const commands = dialog.getByRole("option");
  await expect(commands.nth(0)).toHaveText("Сменить автомобиль");
  await expect(commands.nth(1)).toHaveText("Открыть гараж");
  await commands.nth(1).click();
  await expect(page.locator("#tab-overview")).toHaveAttribute("aria-selected", "true");
});

test("an open issue event shows the reported date", async ({ page }) => {
  const path = await prepareGarage(page, 747535000);
  await expect(await page.request.post(path + "/issues", {
    data: { title: "Стук в подвеске", severity: "low", reportedDate: "2026-12-11", zones: ["front"] },
  })).toBeOK();
  await expect(await page.request.post(path + "/issues", {
    data: { title: "Скрип дверей", severity: "low", reportedDate: "2025-12-11", zones: ["body"] },
  })).toBeOK();
  await page.goto("/");
  await page.locator(".events-trigger").click();
  await expect(page.locator(".notif-item").filter({ hasText: "Скрип дверей" })).toContainText("11 дек. 2025");
  const issue = page.locator(".notif-item").filter({ hasText: "Стук в подвеске" });
  await expect(issue).toContainText("Открытое замечание · 11 дек.");
  await expect(issue).not.toContainText("2026");
});

test("vehicle reference opens from the car picker and the previous search term", async ({ page }) => {
  await prepareGarage(page, 747536000);
  await page.goto("/");
  await page.locator("#tab-more").click();
  await page.locator("[data-action=garage-list]").click();
  const reference = page.getByRole("button", { name: "Масла, лампы и шины", exact: true });
  await reference.click();
  const sheet = page.getByRole("dialog", { name: "Шпаргалка по машине" });
  await expect(sheet).toBeVisible();
  await sheet.getByRole("button", { name: "Закрыть", exact: true }).click();
  await page.getByRole("button", { name: "Поиск по приложению" }).click();
  const search = page.getByRole("dialog", { name: "Поиск по приложению" });
  await search.getByRole("combobox").fill("Шпаргалка");
  await search.getByRole("option", { name: "Масла, лампы и шины", exact: true }).click();
  await expect(sheet).toBeVisible();
});

test("first setup belongs to the vehicle card and leaves capture actions visible", async ({ page }) => {
  test.skip(page.viewportSize()!.width >= 768, "Compact garage only");
  await page.route("https://telegram.org/**", route => route.abort());
  const telegramId = 747538000 + page.viewportSize()!.width;
  await expect(await page.request.post("/api/v1/auth/dev-login", { data: { telegramId } })).toBeOK();
  await page.goto("/");
  const setup = page.locator(".auto-id").getByRole("button", { name: "Настроить автомобиль" });
  await expect(setup).toBeInViewport({ ratio: 1 });
  await expect(page.locator(".home-start-actions button")).toHaveCount(4);
  await expect(page.locator(".home-capture-actions")).toBeInViewport({ ratio: 1 });
  await setup.click();
  await expect(page.getByLabel("Марка и модель", { exact: true })).toBeVisible();
});
