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
  await openClub();
  await expect(dialog.getByText(/Участие включено/)).toBeVisible();
  await dialog.getByRole("button", { name: "Отозвать согласие" }).click();
  await expect(dialog.getByText(/Согласие отозвано/)).toBeVisible();
  await expect(agreement).not.toBeChecked();
  expect((await consent()).variant).toBe("");
  expect(await dialog.evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
});
