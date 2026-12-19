import { expect, getActiveCar, test } from "./garage.ts";
import type { Inspection } from "../../shared/types.ts";

test("повторный осмотр сохраняет историю и не дублирует открытую проблему", async ({ page }) => {
  await page.route("https://telegram.org/**", (route) => route.abort());
  await expect(await page.request.post("/api/v1/auth/dev-login", { data: { telegramId: 743210051 } })).toBeOK();
  const { path } = await getActiveCar(page.request);
  await expect(await page.request.post(`${path}/odometer`, { data: { odometerKm: 84720 } })).toBeOK();
  await page.goto("/");
  await page.getByRole("tab", { name: "ТО", exact: true }).click();

  const open = page.getByRole("button", { name: /Чек-листы осмотра/ });
  const sheet = page.getByRole("dialog");
  const button = (name: string) => sheet.getByRole("button", { name, exact: true });
  const finish = button("Завершить осмотр");
  const issues = page.getByRole("region", { name: "Открытые проблемы" });
  const ok = "Уровень масла";
  const failed = "Передние колодки";
  const name = "Перед дальней поездкой";
  const start = button(`Начать осмотр «${name}»`);

  await open.press("Enter");
  await button("Уровни и колодки").click();
  const items = sheet.getByLabel("Пункты", { exact: true });
  await expect(items).toHaveValue(/Передние колодки/);
  await sheet.getByLabel("Название").fill(name);
  await items.fill(`${ok}\n${failed}`);
  await button("Сохранить и начать").click();

  async function inspect() {
    const checked = sheet.getByRole("group", { name: ok });
    const problem = sheet.getByRole("group", { name: failed });
    await checked.getByRole("button", { name: "ОК", exact: true }).press("Space");
    await expect(finish).toBeDisabled();
    await problem.getByRole("button", { name: "Не ОК" }).click();
    await expect(finish).toBeEnabled();
    await expect(finish).toBeInViewport();
    expect(await sheet.locator(".sheet-body").evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
  }

  await inspect();
  await page.route(`**${path}/inspections`, async (route) => {
    expect((await route.fetch()).status()).toBe(201);
    await route.abort("connectionreset");
  }, { times: 1 });
  await finish.click();
  await expect(sheet.getByRole("alert")).toBeVisible();
  await finish.click();
  await expect(sheet).toBeHidden();
  await expect(issues.getByText(failed, { exact: true })).toHaveCount(1);
  await expect(issues.getByText(ok, { exact: true })).toHaveCount(0);

  await open.click();
  await start.click();
  await inspect();
  await finish.click();
  await expect(sheet).toBeHidden();
  await expect(issues.getByText(failed, { exact: true })).toHaveCount(1);
  const response = await page.request.get(`${path}/inspections`);
  await expect(response).toBeOK();
  const { items: reports }: { items: Inspection[] } = await response.json();
  expect(reports).toHaveLength(2);
  expect(reports.map((entry) => entry.createdIssueIds.length)).toEqual([0, 1]);
  for (const entry of reports) {
    expect(entry).toMatchObject({ name, items: [ok, failed], failedIndexes: [1], odometerKm: 84720 });
  }

  await open.click();
  await button(`Изменить «${name}»`).click();
  await button("Удалить шаблон").click();
  await button("Удалить").click();
  const history = sheet.getByRole("button", { name: /Не ОК · 1/ });
  await expect(history).toHaveCount(2);
  await expect(start).toHaveCount(0);
  await history.first().click();
  await expect(sheet.getByRole("listitem").filter({ hasText: failed })).toContainText("Не ОК");
  await button("Закрыть").click();
  await expect(issues.getByText(failed, { exact: true })).toHaveCount(1);
});
