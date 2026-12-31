import { expect, getActiveCar, installTelegramBackButton, openServiceSection, test } from "./garage.ts";
import type { Inspection } from "../../shared/types.ts";

test("Escape и Telegram Back защищают изменения шаблона осмотра", async ({ page }) => {
  await installTelegramBackButton(page);
  await page.route("https://telegram.org/**", route => route.abort());
  await expect(await page.request.post("/api/v1/auth/dev-login", { data: { telegramId: 743210052 } })).toBeOK();
  await page.goto("/");
  await openServiceSection(page, "Проблемы");
  await page.getByRole("button", { name: /Чек-листы осмотра/ }).click();
  const list = page.getByRole("dialog", { name: "Осмотры", exact: true });
  await list.getByRole("button", { name: "Уровни и колодки" }).click();
  const editor = page.getByRole("dialog", { name: "Новый шаблон", exact: true });
  const items = editor.getByLabel("Пункты", { exact: true });
  await items.fill("Свет фар\nДавление в шинах");

  const discard = page.getByRole("alertdialog", { name: "Закрыть без сохранения?" });
  await page.keyboard.press("Escape");
  await discard.getByRole("button", { name: "Продолжить ввод" }).click();
  await expect(items).toHaveValue("Свет фар\nДавление в шинах");

  await page.evaluate(() => window.dispatchEvent(new Event("telegram-back")));
  await discard.getByRole("button", { name: "Не сохранять" }).click();
  await expect(editor).toBeHidden();
  await expect(list).toBeVisible();
  await list.getByRole("button", { name: "Уровни и колодки" }).click();
  await expect(items).toHaveValue(/Передние колодки/);
});

test("a partial inspection survives Escape and Telegram Back at large type on a short screen", async ({ page }) => {
  await installTelegramBackButton(page);
  await page.route("https://telegram.org/**", route => route.abort());
  await expect(await page.request.post("/api/v1/auth/dev-login", {
    data: { telegramId: 739920000 + page.viewportSize()!.width },
  })).toBeOK();
  await page.goto("/");
  await page.locator("#tab-maintenance").click();
  await page.locator("#svc-tab-diag").click();
  await page.getByRole("button", { name: "Инструменты сервиса" }).click();
  await page.getByRole("button", { name: /Чек-листы осмотра/ }).click();
  const list = page.getByRole("dialog", { name: "Осмотры", exact: true });
  await list.getByRole("button", { name: "Уровни и колодки" }).click();
  const editor = page.getByRole("dialog", { name: "Новый шаблон" });
  await editor.getByLabel("Пункты", { exact: true }).fill("Уровень масла\nКолодки\nШины");
  await editor.getByRole("button", { name: "Сохранить и начать" }).click();
  const run = page.getByRole("dialog", { name: "Осмотр", exact: true });
  await expect(run).toBeVisible();
  await page.setViewportSize({ width: 320, height: 350 });
  await page.evaluate(() => { document.documentElement.style.fontSize = "200%"; });
  const first = run.getByRole("group", { name: "Уровень масла" });
  const ok = first.getByRole("button", { name: "ОК", exact: true });
  await ok.press("Space");
  const finish = run.getByRole("button", { name: "Завершить осмотр" });
  await expect(finish).toBeDisabled();
  await expect(run.locator(".sheet-footer")).toHaveCount(0);
  await expect.poll(() => run.locator(".sheet-body").evaluate(el => el.clientHeight)).toBeGreaterThan(140);
  await page.keyboard.press("Escape");
  const discard = page.getByRole("alertdialog");
  await discard.getByRole("button", { name: "Продолжить ввод" }).click();
  await expect(ok).toBeFocused();
  await expect(ok).toBeInViewport({ ratio: 1 });
  await expect(ok).toHaveAttribute("aria-pressed", "true");
  await page.evaluate(() => window.dispatchEvent(new Event("telegram-back")));
  await discard.getByRole("button", { name: "Не сохранять" }).click();
  await expect(list).toBeVisible();
  const seasons = list.locator(".inspection-seasons button");
  await expect(seasons).toHaveCount(4);
  expect(await seasons.evaluateAll(buttons => buttons.every(button => {
    const range = document.createRange();
    range.selectNodeContents(button);
    return range.getClientRects().length === 1;
  }))).toBe(true);
});

test("повторный осмотр сохраняет историю и не дублирует открытую проблему", async ({ page }) => {
  await page.route("https://telegram.org/**", (route) => route.abort());
  await expect(await page.request.post("/api/v1/auth/dev-login", { data: { telegramId: 743210051 } })).toBeOK();
  const { path } = await getActiveCar(page.request);
  await expect(await page.request.post(`${path}/odometer`, { data: { odometerKm: 84720 } })).toBeOK();
  await page.goto("/");
  await openServiceSection(page, "Проблемы");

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
