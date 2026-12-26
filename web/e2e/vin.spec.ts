import type { Page } from "@playwright/test";
import { expect, getActiveCar, openProfile, openServiceSection, test } from "./garage.ts";

const f30 = "WBA3A9C070VA00000";
const g20 = "WBA5R11000A123456";

async function signIn(page: Page, telegramId: number) {
  await page.route("https://telegram.org/**", (route) => route.abort());
  await expect(await page.request.post("/api/v1/auth/dev-login", { data: { telegramId } })).toBeOK();
  return getActiveCar(page.request);
}

test("при прогрессивной настройке BMW поиск по VIN остаётся локальным до сохранения паспорта", async ({ page }) => {
  const { path } = await signIn(page, 806001);
  await page.goto("/");
  await page.getByRole("tab", { name: "Ещё", exact: true }).click();
  await page.getByRole("button", { name: /^Мои авто/ }).click();
  await page.getByRole("dialog", { name: "Автомобили", exact: true })
    .getByRole("button", { name: "Завершить настройку", exact: true }).click();
  const setup = page.getByRole("dialog");
  await setup.getByRole("button", { name: "Пропустить настройку" }).click();
  await expect(setup).toBeHidden();

  const sent: string[] = [];
  page.on("request", (request) => {
    if ([request.url(), request.postData()].some((value) => value?.toUpperCase().includes(f30))) {
      sent.push(request.method() + " " + request.url());
    }
  });

  await openServiceSection(page);
  await page.getByRole("button", { name: "Указать VIN" }).click();
  const carSheet = page.getByRole("dialog", { name: "Автомобиль" });
  await expect(carSheet).toBeVisible();
  await carSheet.getByRole("button", { name: "Редактировать паспорт" }).click();

  const vin = carSheet.getByLabel("VIN", { exact: true });
  await vin.fill("WBAZZZZ000A123456");
  await expect(carSheet.getByText(/ZZZZ.*справочнике/)).toBeVisible();
  await vin.fill(f30.toLowerCase());
  await expect(carSheet.getByText("BMW 335i")).toBeVisible();
  expect(sent).toEqual([]);

  await carSheet.getByRole("button", { name: "Обновить модель и версию" }).click();
  await expect(carSheet.getByText(/изменятся при сохранении паспорта/)).toBeVisible();
  expect(await carSheet.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
  expect(sent).toEqual([]);

  await carSheet.getByRole("button", { name: "Сохранить паспорт" }).click();
  await expect(carSheet.getByText("Паспорт и профиль сохранены")).toBeVisible();
  expect(sent).toEqual(["PUT " + new URL(path + "/passport", page.url()).href]);

  await page.reload();
  const hero = page.getByRole("tabpanel", { name: "Авто", exact: true });
  await expect(hero).toContainText("BMW 335i");
  await expect(hero).toContainText("F30 · N55");
  expect(await (await page.request.get(path + "/passport")).json()).toMatchObject({ vin: f30, items: [] });
});

test("в гараже Pro добавление по VIN не меняет первую машину", async ({ page }) => {
  const first = await signIn(page, 987654321);
  const profile = await (await page.request.get(first.path)).json();
  const passport = await (await page.request.get(first.path + "/passport")).json();
  await page.goto("/");
  const garage = await openProfile(page, "garage");
  await garage.getByText("VIN и регистрация · необязательно", { exact: true }).click();
  await garage.getByRole("button", { name: "Найти BMW по VIN" }).click();
  await garage.getByLabel("VIN", { exact: true }).fill(g20);
  await garage.getByRole("button", { name: "Подставить данные" }).click();
  await expect(garage.getByLabel("Название новой машины")).toHaveValue("BMW 330i");
  const created = page.waitForResponse((r) => r.url().endsWith("/api/v1/cars") && r.request().method() === "POST");
  await garage.getByRole("button", { name: "Добавить машину" }).click();
  const response = await created;
  expect(response.status()).toBe(201);
  const path = `/api/v1/cars/${(await response.json()).car.id}`;
  expect(path).not.toBe(first.path);
  try {
    await expect(page.getByRole("tabpanel", { name: "Авто", exact: true })).toContainText("G20 · B48");
    expect(await (await page.request.get(path + "/passport")).json()).toMatchObject({ vin: g20, items: [] });
    expect(await (await page.request.get(first.path)).json()).toEqual(profile);
    expect(await (await page.request.get(first.path + "/passport")).json()).toEqual(passport);
  } finally {
    // Other specs use the same Pro account when Playwright reuses a worker.
    await expect(await page.request.post(path + "/archive")).toBeOK();
    await expect(await page.request.delete(path)).toBeOK();
  }
});
