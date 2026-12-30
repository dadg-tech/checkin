import type { Page } from "@playwright/test";
import type { RetrofitProject } from "../../shared/types.ts";
import { expect, getActiveCar, installTelegramBackButton, openCarTab, test } from "./garage.ts";

test("fuel-only members can read workshops without being offered non-fuel edits", async ({ page }) => {
  await page.route("https://telegram.org/**", route => route.abort());
  await expect(await page.request.post("/api/v1/auth/dev-login", {
    data: { telegramId: 763870000 + page.viewportSize()!.width },
  })).toBeOK();
  const { path } = await getActiveCar(page.request);
  await expect(await page.request.put(path + "/onboarding", { data: { name: "BMW 320i", odometerKm: 84000 } })).toBeOK();
  await page.route("**/api/v1/{auth/session,cars}", async route => {
    const response = await route.fetch();
    const body = await response.json();
    for (const car of body.cars ?? []) {
      car.accessRole = "fuel_only";
      car.writesAllowed = true;
    }
    await route.fulfill({ response, json: body });
  });
  await page.route(`**${path}/workshops`, route => route.fulfill({ json: { items: [{
    id: 1, name: "Мастерская", phone: "", rating: null, visitCount: 0, totalSpentKopecks: 0, avgCheckKopecks: null,
  }] } }));
  await page.goto("/");
  await openCarTab(page);
  await page.getByRole("button", { name: "Мои СТО", exact: true }).press("Enter");
  const dialog = page.getByRole("dialog", { name: "Мои СТО и мастера" });
  await expect(dialog.getByRole("heading", { name: "Мастерская" })).toBeVisible();
  await expect(dialog.getByRole("button", { name: /Добавить СТО|Изменить|Удалить/ })).toHaveCount(0);
});

async function openProjects(page: Page, account: number, expenses: [string, string][] = []) {
  await page.route("https://telegram.org/**", route => route.abort());
  await page.clock.setFixedTime(new Date("2026-03-20T12:00:00Z"));
  const telegramId = account + page.viewportSize()!.width;
  await expect(await page.request.post("/api/v1/auth/dev-login", { data: { telegramId } })).toBeOK();
  const { path } = await getActiveCar(page.request);
  await expect(await page.request.put(path + "/onboarding", { data: { name: "BMW 320i", odometerKm: 84000 } })).toBeOK();
  for (const [date, comment] of expenses) {
    await expect(await page.request.post(path + "/expenses", { data: {
      date, comment, category: "service", amountKopecks: 125000,
    } })).toBeOK();
  }
  await page.goto("/");
  await openCarTab(page);
  const button = page.getByRole("button", { name: "Проекты дооснащения" });
  await button.press("Enter");
  const dialog = page.getByRole("dialog", { name: "Проекты дооснащения" });
  await dialog.getByRole("button", { name: "Новый проект" }).click();
  return { path, dialog, button };
}

test("план дооснащения, отметки и траты из журнала за другой месяц", async ({ page }) => {
  const { path, dialog, button } = await openProjects(page, 763800000);
  await expect(await page.request.post(path + "/expenses", { data: {
    date: "2026-02-12", category: "other", comment: "Комплект камеры", amountKopecks: 900051,
  } })).toBeOK();
  await dialog.getByLabel("Название проекта").fill("Камера заднего вида");
  await dialog.getByLabel("Бюджет").fill("9000,50");
  await expect(dialog.getByLabel("Статус").locator("option")).toHaveText(["В планах", "В работе", "Завершён"]);
  await dialog.getByLabel("Статус").selectOption("in_progress");
  await dialog.getByRole("button", { name: "Добавить деталь" }).click();
  await dialog.getByRole("textbox", { name: "Деталь", exact: true }).fill("Камера в ручке");
  await dialog.getByLabel("Артикул").fill("CAM-42");
  await dialog.getByLabel("По плану").fill("8100,99");
  await dialog.getByRole("button", { name: "Добавить работу" }).click();
  await dialog.getByRole("textbox", { name: "Работа", exact: true }).fill("Подключение");
  await dialog.getByRole("button", { name: "Выбрать расходы из журнала" }).click();
  await dialog.getByRole("button", { name: "Март 2026" }).click();
  const calendar = page.getByRole("dialog", { name: "Выбрать месяц" });
  await expect(calendar).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(calendar).toHaveCount(0);
  await expect(dialog.getByLabel("Название проекта")).toHaveValue("Камера заднего вида");
  await dialog.getByRole("button", { name: "Предыдущий месяц" }).click();
  await dialog.getByRole("checkbox", { name: /Комплект камеры/ }).check();
  await dialog.getByRole("button", { name: "Сохранить проект" }).click();

  const project = dialog.getByRole("article");
  await expect(project).toContainText(/По плану 8\s100,99/);
  await expect(project).toContainText("Перерасход 0,01");
  await expect(project).toContainText("Без цены — 1");
  await expect(project).toContainText("В работе");
  await project.getByRole("checkbox", { name: /Камера в ручке/ }).press("Space");
  await expect(project).toContainText("Готово 1 из 2");
  expect(await dialog.locator(".sheet-body").evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
  await page.keyboard.press("Escape");
  await button.click();
  await dialog.getByRole("button", { name: "Камера заднего вида" }).click();
  await expect(project.getByRole("checkbox", { name: /CAM-42/ })).toBeChecked();
  await project.getByRole("button", { name: "Изменить проект" }).click();
  await dialog.getByLabel("Статус").selectOption("completed");
  await dialog.getByLabel("Бюджет").fill("10000");
  await dialog.getByRole("button", { name: "Сохранить проект" }).click();
  await expect(project).toContainText("Завершён");
  await expect(project).toContainText("Осталось 999,49");
  await project.getByRole("button", { name: "Удалить проект" }).click();
  await project.getByRole("button", { name: "Да, удалить" }).click();
  await expect(project).toHaveCount(0);
  const summary = await (await page.request.get(path + "/summary?month=2026-02")).json();
  expect(summary).toMatchObject({ entryCount: 1, totalKopecks: 900051 });
});

test("project payment selection and changed workshop fields survive dismissals until discard", async ({ page }) => {
  await installTelegramBackButton(page);
  const { dialog } = await openProjects(page, 763850000, [["2026-03-10", "Камера 42"]]);
  const confirm = page.getByRole("alertdialog", { name: "Закрыть без сохранения?" });
  const keep = confirm.getByRole("button", { name: "Продолжить ввод" });
  const discard = confirm.getByRole("button", { name: "Не сохранять" });
  await dialog.getByRole("button", { name: "Отмена" }).press("Enter");
  const start = dialog.getByRole("button", { name: "Новый проект" });
  await expect(start).toBeFocused();
  await start.press("Enter");
  await dialog.getByRole("button", { name: "Выбрать расходы из журнала" }).click();
  const payment = dialog.getByRole("checkbox", { name: /Камера 42/ });
  await payment.check();
  await page.keyboard.press("Escape");
  await keep.click();
  await expect(payment).toBeChecked();
  await payment.uncheck();
  await dialog.getByRole("button", { name: "Добавить работу" }).click();
  const work = dialog.getByRole("textbox", { name: "Работа", exact: true });
  await work.fill("Установка");
  await dialog.getByRole("button", { name: "Отмена" }).click();
  await keep.click();
  await expect(work).toHaveValue("Установка");
  await page.evaluate(() => window.dispatchEvent(new Event("telegram-back")));
  await discard.click();
  await expect(dialog).toBeHidden();

  await page.getByRole("button", { name: "Мои СТО", exact: true }).press("Enter");
  const workshops = page.getByRole("dialog", { name: "Мои СТО и мастера" });
  await workshops.getByRole("button", { name: "Добавить СТО" }).click();
  const name = workshops.getByLabel("Название СТО");
  await expect(name).toBeFocused();
  await name.fill("Check garage");
  await page.keyboard.press("Escape");
  await keep.click();
  await expect(name).toHaveValue("Check garage");
  await workshops.getByRole("button", { name: "Отмена" }).click();
  await discard.click();
  await expect(workshops.getByRole("button", { name: "Добавить СТО" })).toBeFocused();
});

test("потерянный ответ на создание проекта не приводит к дублю", async ({ page }) => {
  const { path, dialog } = await openProjects(page, 763810000);
  await dialog.getByLabel("Название проекта").fill("Подогрев руля");
  const url = path + "/retrofit-projects";
  await page.route("**" + url, async route => {
    const saved = await route.fetch();
    expect(saved.status()).toBe(201);
    await route.abort();
  }, { times: 1 });
  await dialog.getByRole("button", { name: "Сохранить проект" }).click();
  await dialog.getByRole("button", { name: "Повторить сохранение" }).click();
  await expect(dialog.getByRole("article")).toHaveCount(1);
  const projects: { items: RetrofitProject[] } = await (await page.request.get(url)).json();
  expect(projects.items.map(p => p.title)).toEqual(["Подогрев руля"]);
});

test("a pending month hides stale choices but keeps selected retrofit expenses", async ({ page }) => {
  await installTelegramBackButton(page);
  const { path, dialog } = await openProjects(page, 763830000, [
    ["2026-03-10", "Привод двери"], ["2026-03-12", "Кнопка двери"], ["2026-02-10", "Проводка"],
  ]);
  await dialog.getByRole("button", { name: "Выбрать расходы из журнала" }).click();
  const selected = dialog.getByRole("checkbox", { name: /Привод двери/ });
  const unselected = dialog.getByRole("checkbox", { name: /Кнопка двери/ });
  await selected.check();
  await expect(unselected).toBeVisible();
  await dialog.getByRole("button", { name: "Март 2026" }).click();
  const calendar = page.getByRole("dialog", { name: "Выбрать месяц" });
  await expect(calendar).toBeVisible();
  await page.evaluate(() => window.dispatchEvent(new Event("telegram-back")));
  await expect(calendar).toBeHidden();
  await expect(selected).toBeChecked();
  let release!: () => void;
  const response = new Promise<void>(resolve => { release = resolve; });
  await page.route("**" + path + "/expenses?month=2026-02", async route => {
    await response;
    await route.continue();
  });
  try {
    await dialog.getByRole("button", { name: "Предыдущий месяц" }).click();
    await expect(dialog.getByText("Загружаем расходы…")).toBeVisible();
    await expect(unselected).toHaveCount(0);
    await expect(selected).toBeChecked();
  } finally {
    release();
  }
  await expect(dialog.getByRole("checkbox", { name: /Проводка/ })).toBeVisible();
  await expect(selected).toBeChecked();
});

test("удалённый в другом окне платёж можно убрать без потери плана", async ({ page }) => {
  const { path, dialog } = await openProjects(page, 763820000);
  const expense = await page.request.post(path + "/expenses", { data: {
    date: "2026-03-12", category: "service", comment: "Установка привода", amountKopecks: 650000,
  } });
  await expect(expense).toBeOK();
  await dialog.getByLabel("Название проекта").fill("Электропривод багажника");
  await dialog.getByRole("button", { name: "Выбрать расходы из журнала" }).click();
  const checkbox = dialog.getByRole("checkbox", { name: /Установка привода/ });
  await checkbox.check();
  await expect(await page.request.delete(path + "/expenses/" + (await expense.json()).id)).toBeOK();
  const save = dialog.getByRole("button", { name: "Сохранить проект" });
  await save.click();
  await expect(dialog.getByRole("alert")).toContainText("Снимите отметку");
  await checkbox.uncheck();
  await save.click();
  await expect(dialog.getByRole("article")).toContainText("Электропривод багажника");
});
