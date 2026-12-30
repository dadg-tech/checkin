import { expect, expenseAmount, expenseSave, getActiveCar, openExpense, test } from "./garage.ts";

// Family invites need the bot, so the account owns the car and the responses carry the member's role.
// The server rules for this role are covered by Go tests.
test("a fuel-only member gets actions only for their own refuels", async ({ page }) => {
  await page.route("https://telegram.org/**", route => route.abort());
  const login = await page.request.post("/api/v1/auth/dev-login", {
    data: { telegramId: 786_800_000 + page.viewportSize()!.width },
  });
  await expect(login).toBeOK();
  const { user } = await login.json();
  const { path, car } = await getActiveCar(page.request);
  const add = async (category: string, amountKopecks: number) => {
    const response = await page.request.post(`${path}/expenses`, { data: { category, amountKopecks, source: "manual" } });
    await expect(response).toBeOK();
    return (await response.json()).id as number;
  };
  const ownerFuel = await add("fuel", 111_100);
  const ownWash = await add("wash", 222_200);

  // A wash draft saved with wider access must not be offered to the restricted role.
  const draftOffer = page.locator(".expense-draft-offer");
  await page.goto(`/?car=${car.id}`);
  await page.evaluate(id => localStorage.setItem(`checkin:expense-drafts:${id}`, "1"), user.id as number);
  await page.reload();
  const wider = await openExpense(page);
  await wider.getByRole("button", { name: "Мойка", exact: true }).click();
  await expenseAmount(page).fill("640");
  await wider.getByRole("button", { name: page.viewportSize()!.width < 768 ? "Отмена" : "Закрыть", exact: true }).click();
  await expect(wider).toBeHidden();
  await page.reload();
  await openExpense(page);
  await expect(draftOffer).toBeVisible();

  await page.route("**/api/v1/**", async route => {
    const url = new URL(route.request().url());
    const roles = ["/api/v1/cars", "/api/v1/auth/session", path].includes(url.pathname);
    const expenses = url.pathname.startsWith(`${path}/expenses`);
    if (route.request().method() !== "GET" || !roles && !expenses) return route.fallback();
    const response = await route.fetch();
    if (!response.ok()) return route.fulfill({ response });
    const body = await response.json();
    for (const item of body.cars ?? (url.pathname === path ? [body.car ?? body] : [])) item.accessRole = "fuel_only";
    for (const item of expenses ? body.items ?? [body] : []) {
      if (item.id === ownerFuel) item.createdBy = { id: 999_999, displayName: "Владелец" };
    }
    return route.fulfill({ response, json: body });
  });
  await page.goto(`/?car=${car.id}`);

  const form = await openExpense(page);
  await expect(form.getByRole("group", { name: /^Категория/ })).toHaveCount(0);
  await expect(form.getByRole("button", { name: /Шаблоны|Диктовать|Мойка/ })).toHaveCount(0);
  await expect(draftOffer).toHaveCount(0);
  await expenseAmount(page).fill("3333");
  const created = page.waitForResponse(response =>
    response.request().method() === "POST" && new URL(response.url()).pathname === `${path}/expenses`);
  await expenseSave(page).click();
  const response = await created;
  expect(response.status()).toBe(201);
  expect(response.request().postDataJSON()).toMatchObject({ category: "fuel", amountKopecks: 333_300 });
  const ownFuel = (await response.json()).id as number;
  await expect(form).toBeHidden();

  for (const [id, own] of [[ownerFuel, false], [ownWash, false], [ownFuel, true]] as const) {
    await page.goto(`/?car=${car.id}&expense=${id}&tab=journal`);
    await expect(page.getByRole("dialog", { name: own ? "Изменить расход" : "Просмотр расхода", exact: true })).toBeVisible();
  }
  await page.goto(`/?car=${car.id}&tab=maintenance`);
  await expect(page.getByRole("tabpanel").first()).toBeVisible();
  await expect(page.getByRole("button", { name: "Записать работу или добавить задачу" })).toHaveCount(0);
});
