import { expect, openCarSettings, test } from "./garage.ts";

const vin = "WVGZZZ5NZKW123456";
const oil = "VW 504 00, 4,8 л";
const policy = "А".repeat(120);

test("паспорт сохраняет VIN и расходники, копирует значения и удаляет строки", async ({ browserName, page, context, isMobile }) => {
  await page.route("https://telegram.org/**", (route) => route.abort());
  await page.goto("/");
  await page.getByRole("button", { name: "Открыть демогараж" }).click();
  await expect(page.getByRole("tab", { name: "Авто" })).toBeVisible();

  const dialog = await openCarSettings(page);
  const passport = dialog.getByRole("region", { name: "Паспорт машины" });
  const edit = passport.getByRole("button", { name: "Редактировать паспорт" });
  const save = passport.getByRole("button", { name: "Сохранить паспорт" });
  const add = passport.getByRole("button", { name: "Добавить строку" });
  const empty = passport.getByText("Паспорт пока пуст.");

  await expect(empty).toBeVisible();
  await expect(dialog.getByRole("region", { name: "Приложение" })).toHaveCount(0);
  await passport.getByRole("button", { name: "Заполнить паспорт" }).click();
  await expect(dialog.getByLabel("Госномер", { exact: true })).toHaveCount(1);
  const plate = "А123ВС77";
  await passport.getByLabel("Госномер", { exact: true }).fill(plate);
  const vinInput = passport.getByLabel("VIN", { exact: true });
  await vinInput.fill("12345");
  await add.click();
  await passport.getByLabel("Название 1", { exact: true }).fill("Моторное масло");
  await passport.getByLabel("Значение 1", { exact: true }).fill(oil);
  await add.click();
  await passport.getByLabel("Название 2", { exact: true }).fill("Полис");
  await passport.getByLabel("Значение 2", { exact: true }).fill(policy);
  await save.click();
  await expect(vinInput).toHaveAttribute("aria-invalid", "true");
  await expect(vinInput).toBeFocused();
  await expect(passport.getByLabel("Значение 1", { exact: true })).toHaveValue(oil);
  await vinInput.fill(vin.toLowerCase());
  await save.click();
  await expect(passport.getByText(vin, { exact: true })).toBeVisible();
  await expect(dialog.getByLabel("Госномер", { exact: true })).toHaveValue(plate);
  await expect(passport.getByText(plate, { exact: true })).toBeVisible();
  await expect(passport.getByText(policy, { exact: true })).toBeVisible();
  await expect.poll(() => dialog.evaluate((element) => element.scrollWidth - element.clientWidth)).toBe(0);

  await page.reload();
  await openCarSettings(page);
  await expect(passport.getByText(oil, { exact: true })).toBeVisible();
  if (browserName === "chromium") {
    await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  }
  const copyVIN = passport.getByRole("button", { name: "Копировать VIN" });
  if (isMobile) {
    await copyVIN.tap();
  } else {
    await copyVIN.press("Enter");
  }
  await expect(page.getByText("Скопировано", { exact: true })).toBeVisible();
  if (browserName === "chromium") {
    await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe(vin);
  }

  await edit.click();
  await passport.getByRole("button", { name: "Удалить строку 1" }).click();
  await passport.getByRole("button", { name: "Отмена", exact: true }).click();
  await expect(passport.getByText(oil, { exact: true })).toBeVisible();

  await edit.click();
  await passport.getByRole("button", { name: "Удалить строку 1" }).click();
  await save.click();
  await expect(passport.getByText(oil, { exact: true })).toHaveCount(0);
  await expect(passport.getByText(policy, { exact: true })).toBeVisible();
});
