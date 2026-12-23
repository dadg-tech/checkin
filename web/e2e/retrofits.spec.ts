import type { Page } from "@playwright/test";
import type { RetrofitProject } from "../../shared/types.ts";
import { expect, getActiveCar, openCarTab, test } from "./garage.ts";

async function openProjects(page: Page, account: number) {
  await page.route("https://telegram.org/**", route => route.abort());
  await page.clock.setFixedTime(new Date("2026-03-20T12:00:00Z"));
  const telegramId = account + page.viewportSize()!.width;
  await expect(await page.request.post("/api/v1/auth/dev-login", { data: { telegramId } })).toBeOK();
  const { path } = await getActiveCar(page.request);
  await expect(await page.request.put(path + "/onboarding", { data: { name: "BMW 320i", odometerKm: 84000 } })).toBeOK();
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
