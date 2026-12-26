import type { SessionResponse } from "../../shared/types.ts";
import { loginWithCar } from "./fixtures/seed-car.ts";
import { expect, openCarTab, test } from "./garage.ts";

test("fresh Telegram launch opens both tabs and imports a priced winter tire set", async ({ page }) => {
  await page.route("https://telegram.org/**", route => route.abort());
  const path = await loginWithCar(page.request, 8432601);
  const carId = path.split("/").at(-1)!;
  const signed = new URLSearchParams({ hash: "test-signature", start_param: `c${carId}-tires-wheels` }).toString();
  const response = await page.request.get("/api/v1/auth/session");
  const session: SessionResponse = await response.json();
  expect(session.cars?.map(car => car.id)).toContain(Number(carId));
  await page.route("**/api/v1/auth/session", route => route.fulfill({ json: {
    authenticated: false, isAdmin: false, user: null, authModes: { ...session.authModes, telegramMiniApp: true },
  } }));
  const loginRequests: unknown[] = [];
  await page.route("**/api/v1/auth/telegram/miniapp", route => {
    loginRequests.push(route.request().postDataJSON());
    return route.fulfill({ json: session });
  });

  const garageRequests: string[] = [];
  page.on("request", request => {
    const path = new URL(request.url()).pathname;
    if (/^\/assets\/(App|SessionGate)-.*\.(js|css)$/.test(path)) garageRequests.push(path);
  });
  await page.goto(`/parts/#tgWebAppData=${encodeURIComponent(signed)}`);
  await expect(page.getByRole("combobox", { name: "Автомобиль" })).toHaveValue(carId);
  expect(garageRequests).toEqual([]);
  const tires = page.getByRole("button", { name: "Шины · Колёса Даром" });
  await expect(tires).toHaveAttribute("aria-pressed", "true");
  await page.getByRole("button", { name: "Запчасти · Autodoc" }).click();
  await expect(page.getByRole("heading", { name: "Пакет к ТО / Расходники" })).toBeVisible();
  await expect(page).toHaveURL(/zone=wheels/);
  await tires.click();
  expect(loginRequests).toEqual([{ initData: signed }]);

  await page.getByText("Импорт заказа Колёса Даром", { exact: true }).click();
  await page.getByLabel("Текст корзины или заказа").fill("Размер: 225/45 R18\nNokian Hakkapeliitta 10\nАртикул: N225\nЦена: 12 345,67 ₽");
  const destination = page.getByLabel("Куда сохранить");
  await expect(destination).toHaveValue("tires");
  await expect(destination.getByRole("option")).toHaveCount(3);
  await page.getByRole("combobox", { name: "Сезон", exact: true }).selectOption("winter");
  await page.getByLabel("Записать расход на шины").check();
  await page.getByRole("button", { name: "Сохранить как комплект шин" }).click();
  await expect(page.getByText("Комплект шин сохранён.")).toBeVisible();

  const tiresResponse = await (await page.request.get(path + "/tires")).json();
  const expensesResponse = await (await page.request.get(path + "/expenses")).json();
  expect(expensesResponse.items).toHaveLength(1);
  const [expense] = expensesResponse.items;
  expect(expense).toMatchObject({ category: "tires", amountKopecks: 1234567 });
  expect(tiresResponse.sets).toContainEqual(expect.objectContaining({
    season: "winter", model: "Nokian Hakkapeliitta 10", size: "225/45 R18",
    purchaseDate: expense.date,
  }));
});

test("Garage stock and service zones link to Parts", async ({ page }) => {
  await page.route("https://telegram.org/**", route => route.abort());
  const path = await loginWithCar(page.request, 8432602);
  const carId = path.split("/").at(-1)!;
  await page.route("**" + path + "/supplies", route => route.fulfill({ json: {
    items: [
      { id: 1, name: "Пустой запас", location: "garage", unit: "pcs", quantity: 0, purchaseDate: "2026-01-01", expenseId: null },
      { id: 2, name: "Полный запас", location: "garage", unit: "pcs", quantity: 1, purchaseDate: "2026-01-01", expenseId: null },
    ],
  } }));
  await page.goto("/");
  await openCarTab(page);
  const restock = page.getByRole("link", { name: "Докупить →" });
  await expect(restock).toHaveCount(1);
  await expect(restock).toHaveAttribute("href", `/parts/?car=${carId}&tab=parts`);

  await page.getByRole("group", { name: "Вид автомобиля" }).getByRole("button", { name: "Карта", exact: true }).click();
  await page.getByRole("button", { name: /^Колёса(?: |$)/ }).click();
  const zoneParts = page.getByRole("link", { name: "Открыть в Запчастях →" });
  await expect(zoneParts).toHaveAttribute("href", `/parts/?car=${carId}&tab=parts&zone=wheels`);
  await expect(page.getByRole("button", { name: "Детали и артикулы", exact: true })).toBeVisible();
  await zoneParts.click();
  await expect(page.getByRole("heading", { name: "Пакет к ТО / Расходники" })).toBeVisible();
});
