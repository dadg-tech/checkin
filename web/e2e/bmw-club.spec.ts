import type { BmwClubReport } from "../../shared/types.ts";
import { expect, getActiveCar, openCarTab, test } from "./garage.ts";

test("BMW Club требует согласия, скрывает малую выборку и позволяет отозвать согласие", async ({ page }) => {
  await page.route("https://telegram.org/**", route => route.abort());
  const telegramId = 783900000 + page.viewportSize()!.width;
  await expect(await page.request.post("/api/v1/auth/dev-login", { data: { telegramId } })).toBeOK();
  const { path } = await getActiveCar(page.request);
  await expect(await page.request.put(path + "/onboarding", { data: { name: "BMW 320Li", odometerKm: 84000 } })).toBeOK();
  const dialog = page.getByRole("dialog", { name: "BMW Club" });
  async function openClub() {
    await page.goto("/");
    await openCarTab(page);
    await page.getByRole("button", { name: "BMW Club", exact: true }).click();
    await expect(dialog).toBeVisible();
  }
  async function consent(): Promise<BmwClubReport> {
    const response = await page.request.get(path + "/bmw-club");
    await expect(response).toBeOK();
    return response.json();
  }

  await openClub();
  const agreement = dialog.getByRole("checkbox", { name: /Разрешаю учитывать данные/ });
  await expect(agreement).not.toBeChecked();
  const join = dialog.getByRole("button", { name: "Участвовать в сравнении" });
  await dialog.getByRole("combobox", { name: "Кузов" }).selectOption("G28");
  await dialog.getByRole("combobox", { name: "Модификация и двигатель" }).selectOption("G28/320LI/B48");
  await expect(join).toBeDisabled();
  await agreement.check();
  await dialog.getByRole("combobox", { name: "Город для сравнения" }).selectOption("Казань");
  await expect(agreement).not.toBeChecked();
  expect((await consent()).variant).toBe("");
  await agreement.check();
  await join.click();
  await expect(dialog.getByText("Ждём данные владельцев")).toBeVisible();
  const report = await consent();
  expect(report.variant).toBe("G28/320LI/B48");
  expect(report.city).toBe("Казань");
  expect(report.monthlyKopecks).toBeUndefined();
  const range = { lowKopecks: 100000, medianKopecks: 120000, highKopecks: 150000 };
  const job = {
    operation: "engine_oil", owners: 10, city: "", withMaterials: false,
    total: range, labor: range, materials: range,
  } as const;
  const prices: BmwClubReport["prices"] = [
    job,
    { ...job, city: "Казань" },
    { ...job, withMaterials: true },
    { ...job, operation: "front_pads", owners: 9 },
    { ...job, operation: "rear_pads", city: "Москва" },
  ];
  await page.route("**" + path + "/bmw-club", route => route.fulfill({
    json: { ...report, prices, annualKopecks: { owners: 10, value: 14500000 } },
  }), { times: 1 });
  await openClub();
  await expect(dialog.getByText(/Участие включено/)).toBeVisible();
  await expect(dialog.getByText(/Виды работ с ценами — 1. Из них по городу — 1/)).toBeVisible();
  await expect(dialog.getByText(/145\s?000\s?₽/)).toBeVisible();
  await expect(dialog.locator("summary").filter({ hasText: "Замена моторного масла" })).toHaveCount(3);
  await expect(dialog.getByText(/Замена (передних|задних) тормозных колодок/)).toHaveCount(0);
  await dialog.getByRole("button", { name: "Отозвать согласие" }).click();
  await expect(dialog.getByText(/Согласие отозвано/)).toBeVisible();
  await expect(agreement).not.toBeChecked();
  expect((await consent()).variant).toBe("");
  expect(await dialog.evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
});
