import { shiftMonth } from "../src/lib/date.ts";
import { expect, expenseAmount, expenseSave, getActiveCar, openExpense, openQuickActions, openVehicleView, test } from "./garage.ts";

test("норма месяца показывает регулярные, резерв и разовые траты и не считает разовое ТО перерасходом", async ({ page }) => {
  await page.route("https://telegram.org/**", (route) => route.abort());
  const telegramId = 742401000 + page.viewportSize()!.width;
  await expect(await page.request.post("/api/v1/auth/dev-login", { data: { telegramId } })).toBeOK();
  const { path } = await getActiveCar(page.request);
  // The test server and browser both use UTC. Only the live month has a norm.
  const now = new Date();
  await page.clock.setFixedTime(now);
  const today = now.toISOString().slice(0, 10);
  const month = today.slice(0, 7);
  for (let offset = -12; offset <= -1; offset++) {
    await expect(await page.request.post(`${path}/expenses`, {
      data: { category: "fuel", date: `${shiftMonth(month, offset)}-01`, amountKopecks: 20_000 * 100 },
    })).toBeOK();
  }
  await expect(await page.request.post(`${path}/expenses`, {
    data: { category: "fuel", date: `${month}-01`, amountKopecks: 16_000 * 100 },
  })).toBeOK();
  await expect(await page.request.post(`${path}/maintenance`, {
    data: { kind: "document", title: "Пошлина", dueDate: today, expectedAmountKopecks: 300_000 },
  })).toBeOK();

  await page.goto("/");
  const card = await openVehicleView(page);
  const hero = card.getByRole("button", { name: /Расходы за месяц/ });
  await expect(hero).toContainText("Норма ~21 000 ₽");
  await expect(hero).toContainText("Регулярные 20 000 ₽");
  await expect(hero).toContainText("Резерв 1 000 ₽");
  await expect(hero).toContainText("Разовые 0 ₽");
  await expect(hero.getByText("сегодня")).toBeVisible();
  const form = page.getByRole("dialog", { name: "Новый расход" });
  const save = expenseSave(page);
  const toast = page.locator(".toast-pill");
  let release!: () => void;
  const hold = new Promise<void>((resolve) => { release = resolve; });
  let refreshes = 0;
  await page.route(`**${path}/summary?*`, async (route) => {
    if (new URL(route.request().url()).searchParams.get("month") !== month) return route.continue();
    refreshes++;
    await hold;
    await route.continue();
  });
  try {
    await (await openQuickActions(page)).getByRole("button", { name: "Мойка" }).click();
    await expenseAmount(page).fill("2400");
    await save.click();
    await expect(form).toBeHidden();
    await expect(toast).toContainText("18 400 из ~21 000 ₽");
    await expect(toast.getByRole("button", { name: "Изменить" })).toBeVisible();
    await expect(hero).toContainText("18 400 ₽");
    await expect.poll(() => refreshes).toBe(1);
    for (const element of [hero, toast]) {
      expect(await element.evaluate((node) => node.scrollWidth <= node.clientWidth)).toBe(true);
    }
  } finally {
    release();
  }

  await openExpense(page);
  await form.getByRole("button", { name: "Сервис", exact: true }).click();
  await expenseAmount(page).fill("14000");
  await save.click();
  await expect(toast).toContainText("32 400 из ~21 000 ₽");
  await openVehicleView(page);
  await expect(hero).toContainText("32 400 ₽");
  await expect(hero).toContainText("Разовые 14 000 ₽");
  await expect(hero).toHaveAccessibleName(
    /Норма около 21\s000\s₽: регулярные 20\s000\s₽, резерв 1\s000\s₽, разовые 14\s000\s₽/,
  );
  await expect(hero).not.toHaveAccessibleName(/превышена/);
  expect(await hero.evaluate((node) => node.scrollWidth <= node.clientWidth)).toBe(true);
});
