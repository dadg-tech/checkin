import type { Page } from "@playwright/test";
import type { CarsResponse, MaintenanceItem, SessionResponse } from "../../shared/types.ts";
import { formatOdometerKm } from "../src/lib/money.ts";
import { expect, getActiveCar, openProfile, test } from "./garage.ts";

const guestTelegramId = 701123456;
const whitelistTelegramId = 987654321;
const date = "2026-11-16";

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

  const switcher = page.getByRole("combobox", { name: "Выбрать машину" });
  await expect(page.getByRole("region", { name: "Карточка автомобиля" })).toContainText(car.name);
  await expect(switcher).toHaveCount(0);
  const garage = await openProfile(page);
  await expect(garage).toContainText("По приглашению");
  await expect(garage.getByText("Достигнут лимит активных машин.", { exact: false })).toBeVisible();
  await expect(garage.getByRole("button", { name: "Добавить машину" })).toHaveCount(0);
  await expect(garage.locator('a[href="/api/v1/backup"]')).toHaveCount(0);
  const rejected = await page.request.post("/api/v1/cars", { data: { name: "Лишняя машина" } });
  expect(rejected.status()).toBe(403);
  expect((await rejected.json()).error.code).toBe("car_limit_reached");

  await garage.getByRole("button", { name: `Архивировать «${car.name}»` }).click();
  await expect(page.getByRole("list", { name: "Архивные машины" })).toContainText(car.name);
  await page.reload();
  await expect(page.getByText("В гараже нет активных машин.")).toBeVisible();
  await expect(page.getByRole("switch", { name: "Ближайшие сроки" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Для продвинутых" })).toBeVisible();
  await page.getByRole("button", { name: `Открыть «${car.name}»` }).click();
  await expect(page.getByText(`${car.name} · в архиве`)).toBeVisible();
  await page.getByRole("tab", { name: "Расходы" }).click();
  await expect(page.getByText("История сохранена в архиве")).toBeVisible();

  const archivedGarage = await openProfile(page);
  await archivedGarage.getByLabel("Название новой машины").fill("Городской автомобиль");
  await archivedGarage.getByRole("button", { name: "Добавить машину" }).click();
  await expect(archivedGarage).toBeHidden();
  const nextGarage = await openProfile(page);
  const restore = nextGarage.getByRole("button", { name: `Восстановить «${car.name}»` });
  await expect(restore).toBeDisabled();
  await nextGarage.getByRole("button", { name: "Архивировать «Городской автомобиль»" }).click();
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
  await expect(await page.request.patch(first.path, { data: { name: firstName } })).toBeOK();
  await seedCar(page, first.path, "Мойка рабочей машины", 72_850);

  let garageListRequests = 0;
  page.on("request", (req) => {
    if (req.method() === "GET" && new URL(req.url()).pathname === "/api/v1/cars") garageListRequests++;
  });

  await page.goto("/");
  const hero = page.getByRole("region", { name: "Карточка автомобиля" });
  await expect(hero).toContainText(firstName);
  expect(garageListRequests).toBe(0);
  const switcher = page.getByRole("combobox", { name: "Выбрать машину" });
  await expect(switcher).toHaveCount(0);
  const garage = await openProfile(page);
  await expect(garage).toContainText("Постоянный доступ");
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

  await switcher.selectOption({ label: firstName });
  await expect(hero).toContainText(firstName);
  await expect(hero.getByRole("button", { name: /Пробег/ })).toContainText(formatOdometerKm(72_850));
  await page.getByRole("tab", { name: "Расходы" }).click();
  await expect(page.getByText("Мойка рабочей машины")).toBeVisible();
  await expect(page.getByText("Мойка семейной машины")).toHaveCount(0);

  // Opening the bare garage restores the last selected active car.
  await page.goto("/");
  await expect(switcher).toHaveValue(String(first.car.id));
  await page.getByRole("tab", { name: "Расходы" }).click();
  await expect(page.getByText("Мойка рабочей машины")).toBeVisible();
  let releaseExpenses!: () => void;
  const holdExpenses = new Promise<void>((resolve) => { releaseExpenses = resolve; });
  await page.route(`**${secondPath}/expenses?*`, async (route) => {
    await holdExpenses;
    await route.continue();
  }, { times: 1 });
  try {
    await switcher.selectOption({ label: secondName });
    await expect(switcher).toHaveValue(String(secondCar.id));
    await expect(page.getByText("Мойка рабочей машины")).toHaveCount(0);
  } finally {
    releaseExpenses();
  }
  await expect(page.getByText("Мойка семейной машины")).toBeVisible();
  await expect(page.getByText("Мойка рабочей машины")).toHaveCount(0);
  await page.getByRole("tab", { name: "Главная" }).click();
  await expect(hero.getByRole("button", { name: /Пробег/ })).toContainText(formatOdometerKm(12_345));
  const expense = page.getByRole("dialog", { name: "Новый расход" });
  const add = page.getByRole("button", { name: "Добавить расход", exact: true });
  const save = expense.getByRole("button", { name: "Сохранить", exact: true });
  await add.click();
  await expect(save).toHaveAccessibleDescription(secondName);
  await page.keyboard.press("Escape");
  await switcher.selectOption({ label: firstName });
  await expect(hero).toContainText(firstName);
  await add.click();
  await expect(save).toHaveAccessibleDescription(firstName);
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
  await expect(page.getByRole("dialog", { name: "Дело", exact: true }).getByLabel("Название"))
    .toHaveValue(item.title);
  expect(carReads).toEqual([secondPath]);
  await page.keyboard.press("Escape");
  await expect(switcher).toHaveValue(String(secondCar.id));
  const otherTab = await page.context().newPage();
  try {
    await otherTab.route("https://telegram.org/**", (route) => route.abort());
    await otherTab.goto(`/?car=${first.car.id}`);
    await expect(otherTab.getByRole("combobox", { name: "Выбрать машину" })).toHaveValue(String(first.car.id));
    await page.reload();
    await expect(switcher).toHaveValue(String(secondCar.id));
  } finally {
    await otherTab.close();
  }

  const settings = await openProfile(page);
  await settings.getByRole("button", { name: "Выйти", exact: true }).click();
  // Start measuring the next login only when the old garage has unmounted.
  const login = page.getByRole("button", { name: "Локальный вход (dev)" });
  await expect(login).toBeVisible();
  garageListRequests = 0;
  await login.click();
  await expect(hero).toBeVisible();
  expect(garageListRequests).toBe(0);
  await expect(switcher).toHaveCount(0);
  const otherAccountCar = await getActiveCar(page.request);
  await expect(hero).toContainText(otherAccountCar.car.name);
  expect(otherAccountCar.car.id).not.toBe(secondCar.id);
  carReads.length = 0;
  await page.goto(`/?car=${secondCar.id}&tab=maintenance&item=${item.id}`);
  await expect(page.getByText("Эта машина недоступна в вашем гараже.")).toBeVisible();
  expect(carReads).toEqual([otherAccountCar.path]);
  await expect(hero).not.toContainText(secondName);
  await expect(switcher).toHaveCount(0);
  await expect(page.getByRole("dialog", { name: "Дело", exact: true })).toHaveCount(0);
});
