import type { Page } from "@playwright/test";
import { test, expect, getActiveCar, openProfile } from "./garage.ts";

async function settings(page: Page, telegramId: number) {
  await page.route("https://telegram.org/**", route => route.abort());
  await expect(await page.request.post("/api/v1/auth/dev-login", { data: { telegramId } })).toBeOK();
  const { path } = await getActiveCar(page.request);
  await expect(await page.request.patch(path, { data: { name: "Migration car" } })).toBeOK();
  await page.goto("/");
  const car = await openProfile(page, "backup");
  const guide = car.locator(".recovery-guide");
  await guide.locator("summary").click();
  return { guide, path };
}

test("English recovery steps keep operator archives and keys out of the browser", async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem("checkin.language", "en"));
  const { guide } = await settings(page, 927612);
  await guide.getByRole("combobox").selectOption("backup");
  await expect(guide).toContainText("checkin backup");
  await expect(guide).toContainText("health.sh");
  await expect(guide).toContainText("does not verify upload encryption keys");
  await expect(guide).toContainText("run checkin restore --new-instance in isolation with the current deletion registry and all upload encryption keys used by the backup");
  await guide.getByRole("combobox").selectOption("restore");
  await expect(guide).toContainText("restore --new-instance --deletion-registry");
  await expect(guide).toContainText("does not yet exist");
  await expect(guide.locator("input,textarea")).toHaveCount(0);
  expect(await guide.evaluate(node => node.scrollWidth <= node.clientWidth)).toBe(true);
});

test("Fuelio category mapping and source metadata stay local until explicit preview", async ({ page }) => {
  const { guide, path } = await settings(page, 927613);
  await guide.getByRole("button", { name: /Fuelio/ }).click();
  const sheet = page.getByRole("dialog");
  // WebKit may omit file bytes from Playwright request events. Inspect the
  // actual multipart payload before fetch and count network requests separately.
  const uploads = await page.evaluateHandle(() => {
    const original = window.fetch;
    const bodies: string[] = [];
    window.fetch = async (input, init) => {
      const url = input instanceof Request ? input.url : String(input);
      if (url.includes("/expenses/csv/preview") && init?.body instanceof FormData) {
        bodies.push(await new Response(init.body).text());
      }
      return original.call(window, input, init);
    };
    return bodies;
  });
  const sent: string[] = [];
  page.on("request", request => {
    if (request.url().includes("/expenses/csv/")) sent.push(request.url());
  });
  await sheet.getByLabel("Источник данных").selectOption("fuelio");
  await sheet.getByLabel("Порядок даты").selectOption("dmy");
  await page.keyboard.press("Escape");
  const discard = page.getByRole("alertdialog", { name: "Закрыть без сохранения?" });
  await discard.getByRole("button", { name: "Продолжить ввод" }).click();
  await expect(sheet.getByLabel("Порядок даты")).toHaveValue("dmy");
  await sheet.getByLabel("Порядок даты").selectOption("ymd");
  const data = [
    "## Vehicle", "Name,ImportCSVDateFormat,TankCount", "PrivateCarName,yyyy-MM-dd,1",
    "## Log", "Data,Odo (mi),Fuel (us gallons),Full,Price (optional),Notes (optional),Missed,TankNumber",
    "2025-01-03,12000,10,1,31.25,Fuel,0,1",
    "## CostCategories", "CostTypeID,Name", "2,Custom",
    "## Costs", "CostTitle,Date,Odo,CostTypeID,Notes,Cost,isTemplate", "Oil,2025-01-25,12500,2,Filter,70,0",
  ].join("\n");
  await sheet.getByLabel("Исходный CSV").setInputFiles({ name: "personal.csv", mimeType: "text/csv", buffer: Buffer.from(data) });
  await expect(sheet.getByRole("alert")).toContainText("Исправьте ошибки");
  await sheet.getByLabel("Пробег в файле").selectOption("mi");
  await sheet.getByLabel("Объём в файле").selectOption("us-gal");
  await sheet.getByLabel("Custom").selectOption("service");
  await sheet.getByLabel("Источник данных").selectOption("lubelogger-repair");
  await discard.getByRole("button", { name: "Продолжить ввод" }).click();
  await expect(sheet.getByLabel("Источник данных")).toHaveValue("fuelio");
  await expect(sheet.getByLabel("Custom")).toHaveValue("service");
  const send = sheet.getByRole("button", { name: "Сверить с журналом" });
  await expect(send).toBeDisabled();
  await sheet.getByRole("checkbox").check();
  expect(sent).toHaveLength(0);
  await send.click();
  const confirm = sheet.getByRole("button", { name: "Добавить 2 записи" });
  await expect(confirm).toBeEnabled();
  expect(sent).toHaveLength(1);
  const bodies = await uploads.jsonValue();
  expect(bodies).toHaveLength(1);
  expect(bodies[0]).not.toMatch(/personal.csv|PrivateCarName|Custom/);
  expect(bodies[0]).toContain("2025-01-03,fuel,31.25,37.854,19312");
  const records = async () => (await page.request.get(path + "/expenses?month=2025-01")).json();
  expect((await records()).items).toHaveLength(0);
  await confirm.click();
  await expect(sheet.getByText("Расходы добавлены")).toBeVisible();
  expect((await records()).items).toEqual(expect.arrayContaining([
    expect.objectContaining({ category: "fuel", amountKopecks: 3125, liters: 37.854, odometerKm: 19312 }),
    expect.objectContaining({ category: "service", amountKopecks: 7000, comment: "Oil — Filter" }),
  ]));
});

test("LubeLogger repairs with decimal commas preview and cancel without writing", async ({ page }) => {
  const { guide, path } = await settings(page, 927614);
  await guide.getByRole("button", { name: /Fuelio/ }).click();
  const sheet = page.getByRole("dialog");
  await sheet.getByLabel("Источник данных").selectOption("lubelogger-repair");
  await sheet.getByLabel("Десятичный знак").selectOption(",");
  await sheet.getByLabel("Разделитель колонок").selectOption(";");
  await sheet.getByLabel("Порядок даты").selectOption("dmy");
  await sheet.getByLabel("Исходный CSV").setInputFiles({ name: "repair.csv", mimeType: "text/csv",
    buffer: Buffer.from("Date;Description;Cost;Odometer\n31/01/2025;Brake pads;123,45;10200") });
  await sheet.getByRole("checkbox").check();
  await sheet.getByRole("button", { name: "Сверить с журналом" }).click();
  await expect(sheet.getByRole("region", { name: "Итоги проверки" })).toContainText("123,45");
  await page.keyboard.press("Escape");
  await expect(sheet).toHaveCount(0);
  expect((await (await page.request.get(path + "/expenses?month=2025-01")).json()).items).toHaveLength(0);
});

test("five years of LubeLogger fuel history reconcile once and replay as duplicates", async ({ page }) => {
  const { guide, path } = await settings(page, 927616);
  await guide.getByRole("button", { name: /Fuelio/ }).click();
  const sheet = page.getByRole("dialog");
  const rows = ["Date,Odometer,FuelConsumed,Cost,IsFillToFull,MissedFuelUp,Notes"];
  for (let i = 0; i < 60; i++) {
    const month = i % 12 + 1;
    const year = 2021 + Math.floor(i / 12);
    rows.push([month + "/15/" + year, 10000 + 500 * i, 20, "42.75", i ? "true" : "", false, "Synthetic"].join(","));
  }
  async function preview() {
    await sheet.getByLabel("Источник данных").selectOption("lubelogger-fuel");
    await sheet.getByLabel("Исходный CSV").setInputFiles({ name: "five-years.csv", mimeType: "text/csv", buffer: Buffer.from(rows.join("\n")) });
    await sheet.getByRole("checkbox").check();
    const response = page.waitForResponse(r => r.url().endsWith("/expenses/csv/preview"));
    await sheet.getByRole("button", { name: "Сверить с журналом" }).click();
    return (await response).json();
  }
  expect(await preview()).toMatchObject({ ready: 60, duplicates: 0, totalKopecks: 256500 });
  await sheet.getByRole("button", { name: /Добавить 60/ }).click();
  await expect(sheet.getByText("Расходы добавлены")).toBeVisible();
  await sheet.getByRole("button", { name: "Загрузить другой файл" }).click();
  expect(await preview()).toMatchObject({ ready: 0, duplicates: 60 });
  const first = await page.request.get(path + "/expenses?month=2021-01");
  expect((await first.json()).items[0].tankStatus).toBe("unknown");
  for (const month of ["2021-01", "2023-06", "2025-12"]) {
    expect(await (await page.request.get(path + "/summary?month=" + month)).json())
      .toMatchObject({ entryCount: 1, totalKopecks: 4275, totalLiters: 20 });
  }
});
