import type { Locator, Page } from "@playwright/test";
import type { CarsResponse, MaintenanceItem, SessionResponse } from "../../shared/types.ts";
import { formatOdometerKm } from "../src/lib/money.ts";
import { closeProfile, expect, expenseAmount, getActiveCar, openExpense, openProfile, test } from "./garage.ts";

const guestTelegramId = 701123456;
const whitelistTelegramId = 987654321;
const date = "2026-11-16";

async function openCarPicker(page: Page) {
  await page.getByRole("tab", { name: "Ещё", exact: true }).click();
  await page.getByRole("button", { name: /^Мои авто/ }).click();
  const picker = page.getByRole("dialog", { name: "Автомобили", exact: true });
  await expect(picker).toBeVisible();
  return picker;
}

function carChoices(picker: Locator) {
  return picker.locator(".more-car-picker > div").first().getByRole("button");
}

async function expectOnlyCar(page: Page, name: string) {
  const picker = await openCarPicker(page);
  const choices = carChoices(picker);
  await expect(choices).toHaveCount(1);
  await expect(choices).toContainText(name);
  await expect(choices).toHaveAttribute("aria-current", "true");
  await closeProfile(page);
}

async function openExpenseHistory(page: Page) {
  await page.getByRole("tab", { name: "Расходы" }).click();
  await page.getByRole("button", { name: "Журнал операций", exact: true }).click();
  await expect(page.getByRole("region", { name: "Список операций" })).toBeVisible();
}

async function signIn(page: Page, telegramId: number) {
  const response = await page.request.post("/api/v1/auth/dev-login", { data: { telegramId } });
  await expect(response).toBeOK();
  const session: SessionResponse = await response.json();
  expect(session.user?.telegramId).toBe(telegramId);
  return session.user!;
}

async function seedCar(page: Page, path: string, comment: string, odometerKm: number) {
  const expense = await page.request.post(`${path}/expenses`, {
    data: { category: "wash", amountKopecks: 100_000, date, comment, odometerKm },
    headers: { "Idempotency-Key": "car-specific-test" },
  });
  expect(expense.status()).toBe(201);
}

test("гараж показывает лимит и сохраняет доступ к архивным машинам", async ({ page }) => {
  await page.route("https://telegram.org/**", (route) => route.abort());
  await page.clock.setFixedTime(new Date(`${date}T12:00:00Z`));
  const guest = await signIn(page, guestTelegramId);
  expect(guest.carLimit).toBe(1);
  const { car, path } = await getActiveCar(page.request);
  await seedCar(page, path, "История сохранена в архиве", 51_200);
  await page.goto("/");

  await expect(page.getByRole("tabpanel", { name: "Авто", exact: true })).toContainText(car.name);
  await expectOnlyCar(page, car.name);
  const security = await openProfile(page, "security");
  await expect(security).toContainText("По приглашению");
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: "Резервная копия", exact: true }).click();
  const backup = page.getByRole("dialog", { name: "Резервная копия", exact: true });
  await expect(backup.getByText(/Полную резервную копию с вложениями создаёт администратор/)).toBeVisible();
  await expect(backup.locator('a[href="/api/v1/backup"]')).toHaveCount(0);
  const garage = await openProfile(page, "garage");
  const limitHint = garage.getByText("Достигнут лимит активных машин.", { exact: false });
  await expect(limitHint).toBeVisible();
  await expect(garage.getByRole("button", { name: "Добавить машину" })).toHaveCount(0);
  const rejected = await page.request.post("/api/v1/cars", { data: { name: "Лишняя машина" } });
  expect(rejected.status()).toBe(403);
  expect((await rejected.json()).error.code).toBe("car_limit_reached");

  const archive = garage.getByRole("button", { name: `Архивировать «${car.name}»` });
  const confirmation = garage.getByRole("group", { name: `Архивировать «${car.name}»` });
  await garage.locator(".garage-car-name[aria-current]").click();
  await expect(confirmation).toBeHidden();
  expect((await archive.boundingBox())!.height).toBeGreaterThanOrEqual(44);
  await archive.click();
  await expect(confirmation).toContainText(`Перенести «${car.name}» в архив?`);
  await expect(confirmation).toContainText("в разделе «Архив»");
  await expect(limitHint).toBeHidden();
  await expect(confirmation.getByRole("button", { name: "Архивировать", exact: true })).toBeVisible();
  await confirmation.getByRole("button", { name: "Отмена" }).click();
  await expect(limitHint).toBeVisible();
  await expect(garage.getByRole("list", { name: "Активные машины" })).toContainText(car.name);
  await archive.click();
  await confirmation.getByRole("button", { name: "Архивировать", exact: true }).click();
  await expect(page.getByRole("list", { name: "Архивные машины" })).toContainText(car.name);
  await page.reload();
  await expect(page.getByText("В гараже нет активных машин.")).toBeVisible();
  await expect(page.getByRole("switch", { name: "Ближайшие сроки" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Для продвинутых" })).toBeVisible();
  await page.getByRole("button", { name: `Открыть «${car.name}»` }).click();
  await expect(page.getByRole("heading", { name: car.name, exact: true })).toBeVisible();
  await expect(page.getByRole("status").filter({ hasText: "Автомобиль в архиве" })).toBeVisible();
  await expect(page.getByRole("link", { name: "Продлить подписку" })).toHaveCount(0);
  await openExpenseHistory(page);
  await expect(page.getByRole("button", { name: "Новый расход", exact: true })).toHaveCount(0);
  await expect(page.getByText("История сохранена в архиве")).toBeVisible();

  const archivedGarage = await openProfile(page, "garage");
  await archivedGarage.getByLabel("Название новой машины").fill("Городской автомобиль");
  await archivedGarage.getByRole("button", { name: "Добавить машину" }).click();
  await expect(archivedGarage).toBeHidden();
  const nextGarage = await openProfile(page, "garage");
  const restore = nextGarage.getByRole("button", { name: `Восстановить «${car.name}»` });
  await expect(restore).toBeDisabled();
  await nextGarage.getByRole("button", { name: "Архивировать «Городской автомобиль»" }).click();
  await nextGarage.getByRole("button", { name: "Архивировать", exact: true }).click();
  await expect(restore).toBeEnabled();
  await restore.click();
  await expect(nextGarage.getByRole("list", { name: "Активные машины" })).toContainText(car.name);
});

test("переключает машины, запоминает выбор и открывает дело по ссылке на нужной машине", async ({ page }) => {
  await page.route("https://telegram.org/**", (route) => route.abort());
  await page.clock.setFixedTime(new Date(`${date}T12:00:00Z`));
  const whitelisted = await signIn(page, whitelistTelegramId);
  expect(whitelisted.carLimit).toBe(5);
  const first = await getActiveCar(page.request);
  const firstName = "Рабочая машина";
  const secondName = "Семейная машина";
  await expect(await page.request.put(first.path + "/onboarding", { data: { name: firstName, odometerKm: 72_850 } })).toBeOK();
  await seedCar(page, first.path, "Мойка рабочей машины", 72_850);

  let garageListRequests = 0;
  page.on("request", (req) => {
    if (req.method() === "GET" && new URL(req.url()).pathname === "/api/v1/cars") garageListRequests++;
  });

  await page.goto("/");
  const hero = page.getByRole("tabpanel", { name: "Авто", exact: true });
  await expect(hero).toContainText(firstName);
  expect(garageListRequests).toBe(0);
  async function selectCar(name: string) {
    const picker = await openCarPicker(page);
    await carChoices(picker).filter({ hasText: name }).click();
    await expect(picker).toBeHidden();
    await expect(hero.getByRole("heading", { name, exact: true })).toBeVisible();
  }
  async function expectSelectedCar(tab: Page, name: string) {
    const picker = await openCarPicker(tab);
    await expect(carChoices(picker).and(picker.locator('[aria-current="true"]'))).toContainText(name);
    await closeProfile(tab);
  }
  await expectOnlyCar(page, firstName);
  const security = await openProfile(page, "security");
  await expect(security).toContainText("Постоянный доступ");
  const garage = await openProfile(page, "garage");
  await expect(garage).toContainText("1 из 5 активных");
  await garage.getByLabel("Название новой машины").fill(secondName);
  await garage.getByRole("button", { name: "Добавить машину" }).click();
  await expect(hero).toContainText(secondName);

  const carsResponse = await page.request.get("/api/v1/cars");
  await expect(carsResponse).toBeOK();
  const { cars }: CarsResponse = await carsResponse.json();
  const secondCar = cars.find((car) => car.name === secondName)!;
  const secondPath = `/api/v1/cars/${secondCar.id}`;
  await seedCar(page, secondPath, "Мойка семейной машины", 12_345);
  const maintenance = await page.request.post(`${secondPath}/maintenance`, {
    data: { kind: "service", title: "Сменить семейной машине масло", intervalMonths: 6, dueDate: date },
  });
  await expect(maintenance).toBeOK();
  const item: MaintenanceItem = await maintenance.json();

  await selectCar(firstName);
  await expect(hero).toContainText(firstName);
  await expect(hero.getByRole("button", { name: /Пробег/ })).toContainText(formatOdometerKm(72_850));
  if (page.viewportSize()!.width === 320) {
    for (const [direction, name] of [[1, secondName], [-1, firstName]] as const) {
      const head = page.locator(".auto-head");
      await head.hover();
      const box = (await head.boundingBox())!;
      const x = box.x + box.width / 2;
      const y = box.y + box.height / 2;
      await page.mouse.move(x + direction * 55, y);
      await page.mouse.down();
      await page.mouse.move(x - direction * 55, y, { steps: 6 });
      await page.mouse.up();
      await page.waitForFunction(({ direction, name }) => {
        const panel = document.getElementById("mobile-view");
        return panel?.textContent?.includes(name) && new DOMMatrix(getComputedStyle(panel).transform).m41 * direction > 0;
      }, { direction, name }, { timeout: 2500 });
      await expect(hero).toHaveCSS("transform", "none");
    }
  }
  await openExpenseHistory(page);
  const firstExpense = page.getByRole("button", { name: /Мойка рабочей машины/ });
  const secondExpense = page.getByRole("button", { name: /Мойка семейной машины/ });
  await expect(firstExpense).toBeVisible();
  await expect(secondExpense).toHaveCount(0);

  // Opening the bare garage restores the last selected active car.
  await page.goto("/");
  await expectSelectedCar(page, firstName);
  await openExpenseHistory(page);
  await expect(firstExpense).toBeVisible();
  let releaseExpenses!: () => void;
  const holdExpenses = new Promise<void>((resolve) => { releaseExpenses = resolve; });
  await page.route(`**${secondPath}/expenses?*`, async (route) => {
    await holdExpenses;
    await route.continue();
  }, { times: 1 });
  try {
    await selectCar(secondName);
    await expect(page).toHaveURL(new RegExp(`[?&]car=${secondCar.id}(?:&|$)`));
    await openExpenseHistory(page);
    await expect(firstExpense).toHaveCount(0);
  } finally {
    releaseExpenses();
  }
  await expect(secondExpense).toBeVisible();
  await expect(firstExpense).toHaveCount(0);
  await page.getByRole("tab", { name: "Авто" }).click();
  await expect(hero.getByRole("button", { name: /Пробег/ })).toContainText(formatOdometerKm(12_345));
  const expense = await openExpense(page);
  const carContext = expenseAmount(page);
  await expect(carContext).toHaveAccessibleDescription(new RegExp(`^${secondName}`));
  await page.keyboard.press("Escape");
  await selectCar(firstName);
  await expect(hero).toContainText(firstName);
  await openExpense(page);
  await expect(carContext).toHaveAccessibleDescription(new RegExp(`^${firstName}`));
  await expect(expense.getByText(firstName, { exact: true })).toBeInViewport({ ratio: 1 });
  await page.keyboard.press("Escape");

  // The initial read must use the link, even before the garage bundle arrives.
  const carReads: string[] = [];
  page.on("request", request => {
    const path = new URL(request.url()).pathname;
    if (request.method() === "GET" && /^\/api\/v1\/cars\/\d+$/.test(path)) carReads.push(path);
  });
  let releaseGarage!: () => void;
  const holdGarage = new Promise<void>(resolve => { releaseGarage = resolve; });
  await page.route("**/assets/App-*.js", async route => {
    await holdGarage;
    await route.continue();
  }, { times: 1 });
  try {
    await page.goto(`/?car=${secondCar.id}&tab=maintenance&item=${item.id}`, { waitUntil: "commit" });
    await expect.poll(() => carReads).toEqual([secondPath]);
  } finally {
    releaseGarage();
  }
  await expect(page.getByRole("dialog", { name: "Задача", exact: true }).getByLabel("Название"))
    .toHaveValue(item.title);
  expect(carReads).toEqual([secondPath]);
  await page.keyboard.press("Escape");
  await expectSelectedCar(page, secondName);
  const otherTab = await page.context().newPage();
  try {
    await otherTab.route("https://telegram.org/**", (route) => route.abort());
    await otherTab.goto(`/?car=${first.car.id}`);
    await expectSelectedCar(otherTab, firstName);
    await page.reload();
    await expectSelectedCar(page, secondName);
  } finally {
    await otherTab.close();
  }

  const settings = await openProfile(page);
  await settings.getByRole("button", { name: "Выйти", exact: true }).click();
  // Start measuring the next login only when the old garage has unmounted.
  const login = page.getByRole("button", { name: "Открыть демогараж" });
  await expect(login).toBeVisible();
  garageListRequests = 0;
  await login.click();
  await expect(hero).toBeVisible();
  expect(garageListRequests).toBe(0);
  const otherAccountCar = await getActiveCar(page.request);
  await expect(hero).toContainText(otherAccountCar.car.name);
  await expectOnlyCar(page, otherAccountCar.car.name);
  expect(otherAccountCar.car.id).not.toBe(secondCar.id);
  carReads.length = 0;
  await page.goto(`/?car=${secondCar.id}&tab=maintenance&item=${item.id}`);
  await expect(page.getByText("Эта машина недоступна в вашем гараже.")).toBeVisible();
  expect(carReads).toEqual([otherAccountCar.path]);
  await expect(hero).not.toContainText(secondName);
  await expect(page.getByRole("dialog", { name: "Задача", exact: true })).toHaveCount(0);
  await expectOnlyCar(page, otherAccountCar.car.name);
});
