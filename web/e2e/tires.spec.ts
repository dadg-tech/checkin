import type { Locator } from "@playwright/test";
import { expect, getActiveCar, installTelegramBackButton, openCarTab, test } from "./garage.ts";

const km = (value: number) => `${new Intl.NumberFormat("ru-RU").format(value)}\u00a0км`;

function afterExistingReading(current: string | null, readingDate: string) {
  if (!current || current < readingDate) {
    return readingDate;
  }
  const parsed = new Date(`${current}T00:00:00Z`);
  parsed.setUTCDate(parsed.getUTCDate() + 1);
  return parsed.toISOString().slice(0, 10);
}

test("первая установка шин переживает офлайн, а Telegram Back сохраняет черновик до подтверждения", async ({ page, context }) => {
  test.skip(page.viewportSize()!.width >= 768, "Compact service tools only");
  await installTelegramBackButton(page);
  await page.route("https://telegram.org/**", route => route.abort());
  await expect(await page.request.post("/api/v1/auth/dev-login", { data: { telegramId: 752014002 } })).toBeOK();
  const { path } = await getActiveCar(page.request);
  await expect(await page.request.put(path + "/onboarding", { data: { name: "BMW 530i", odometerKm: 84312 } })).toBeOK();
  await page.goto("/");
  await page.getByRole("tab", { name: "Сервис", exact: true }).click();
  await page.getByRole("tab", { name: "Диагностика", exact: true }).click();
  await page.getByRole("button", { name: "Инструменты сервиса" }).click();
  await page.getByRole("dialog", { name: "Инструменты сервиса" }).getByRole("button", { name: "Шины", exact: true }).click();

  const tires = page.getByRole("dialog", { name: "Шины", exact: true });
  const install = tires.locator(".tire-quick-prompt");
  const season = install.getByRole("button", { name: "Зимние", exact: true });
  const reading = install.getByLabel("Одометр, км");
  const save = install.getByRole("button", { name: "Сохранить установку" });
  await season.click();
  await reading.fill("84500");
  await expect(save).toBeEnabled();
  await context.setOffline(true);
  await expect(save).toBeDisabled();
  await expect(install.getByRole("status")).toContainText("Нет подключения к интернету");
  await expect(reading).toHaveValue(/84\s?500/);
  await context.setOffline(false);
  await expect(save).toBeEnabled();
  await expect(reading).toHaveValue(/84\s?500/);
  await expect(season).toHaveAttribute("aria-pressed", "true");

  await tires.getByRole("group", { name: "Комплекты шин" }).getByRole("button", { name: /^Зимние/ }).click();
  const editor = page.getByRole("dialog", { name: "Зимние шины", exact: true });
  await editor.getByLabel("Модель").fill("Nokian Hakkapeliitta 10");
  await context.setOffline(true);
  await editor.getByLabel("Дата покупки").fill("2024-11-01");
  const purchase = editor.getByLabel("Расход на шины");
  await expect(purchase).toContainText("Нет сети");
  await expect(purchase).not.toContainText("Нет подходящих расходов");
  await context.setOffline(false);
  await expect(purchase).toContainText("Нет подходящих расходов");
  await expect(editor).toContainText("«Шины», «ТО и ремонт» или «Прочее»");
  const back = () => page.evaluate(() => window.dispatchEvent(new Event("telegram-back")));
  await back();
  const discard = page.getByRole("alertdialog", { name: "Закрыть без сохранения?" });
  await discard.getByRole("button", { name: "Продолжить ввод" }).click();
  await expect(editor.getByLabel("Модель")).toHaveValue("Nokian Hakkapeliitta 10");
  await back();
  await discard.getByRole("button", { name: "Не сохранять" }).click();
  await expect(editor).toBeHidden();
  await expect(tires).toBeVisible();
  await expect(reading).toHaveValue(/84\s?500/);

  await save.click();
  await expect(install).toBeHidden();
  await expect(tires.getByRole("button", { name: /^Зимние/ })).toContainText(km(84500));
});

test("сезонные шины сохраняют комплекты, переобувки и пробег", async ({ page }) => {
  await page.route("https://telegram.org/**", (route) => route.abort());
  await expect(await page.request.post("/api/v1/auth/dev-login", { data: { telegramId: 752014000 } })).toBeOK();
  await page.goto("/");
  await openCarTab(page);

  const tires = page.getByRole("region", { name: "Сезонные шины" });
  await page.locator('[data-section="tires-heading"]').scrollIntoViewIfNeeded();
  const sets = tires.getByRole("group", { name: "Комплекты шин" });
  const summer = sets.getByRole("button", { name: /^Летние/ });
  const winter = sets.getByRole("button", { name: /^Зимние/ });
  await expect(summer).toContainText("Указать данные");

  await winter.focus();
  await page.keyboard.press("Enter");
  const sheet = page.getByRole("dialog", { name: "Зимние шины" });
  await sheet.getByLabel("Модель").fill("Nokian Hakkapeliitta 10");
  await sheet.getByLabel("Размер").fill("205/55 R16");
  await sheet.getByLabel("Дата покупки").fill("2024-09-19");
  await sheet.getByLabel("Место хранения").fill("Склад у шиномонтажа");
  await sheet.getByRole("button", { name: "Сохранить" }).click();
  await expect(winter).toContainText("Склад у шиномонтажа");

  async function registerChange(season: "summer" | "winter", date: string, odometer: string) {
    await tires.getByRole("button", { name: "Записать смену" }).click();
    const changeSheet = page.getByRole("dialog", { name: "Записать переобувку" });
    await chooseSeason(changeSheet, season);
    await fillDate(changeSheet, date);
    await changeSheet.getByLabel("Одометр, км").fill(odometer);
    await changeSheet.getByRole("button", { name: "Сохранить" }).click();
    await expect(changeSheet).toBeHidden();
  }

  async function chooseSeason(changeSheet: Locator, season: "summer" | "winter") {
    const label = season === "summer" ? "Летние" : "Зимние";
    const combo = changeSheet.getByRole("combobox", { name: "Установленный комплект" });
    await combo.click();
    const listbox = page.getByRole("listbox", { name: "Установленный комплект" });
    await expect(listbox).toBeVisible();
    await listbox.getByRole("option", { name: label }).click();
    await expect(combo).toContainText(label);
    await expect(listbox).toBeHidden();
  }

  async function fillDate(changeSheet: Locator, iso: string) {
    const [year, month, day] = iso.split("-");
    const group = changeSheet.getByRole("group", { name: "Дата переобувки" });
    await group.getByLabel("День").fill(day!);
    await group.getByLabel("Месяц").fill(month!);
    await group.getByLabel("Год").fill(year!);
  }

  await tires.getByRole("button", { name: "Записать смену" }).click();
  const changeSheet = page.getByRole("dialog", { name: "Записать переобувку" });
  const seasonCombo = changeSheet.getByRole("combobox", { name: "Установленный комплект" });
  const dateGroup = changeSheet.getByRole("group", { name: "Дата переобувки" });
  const calendarTrigger = dateGroup.getByRole("button", { name: "Выбрать дату" });
  const calendar = page.getByRole("dialog", { name: "Выбрать дату" });
  const seasonListbox = page.getByRole("listbox", { name: "Установленный комплект" });

  await seasonCombo.click();
  await expect(seasonListbox).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(seasonListbox).toBeHidden();
  await expect(changeSheet).toBeVisible();
  await expect(seasonCombo).toBeFocused();

  await seasonCombo.focus();
  await page.keyboard.press("ArrowDown");
  await expect(seasonListbox).toBeVisible();
  await expect(seasonCombo).toHaveAttribute("aria-expanded", "true");
  await page.keyboard.press("ArrowDown");
  const winterOption = seasonListbox.getByRole("option", { name: "Зимние" });
  await expect(winterOption).toHaveAttribute("data-active", "true");
  const activeOptionId = await winterOption.getAttribute("id");
  await expect(seasonCombo).toHaveAttribute("aria-activedescendant", activeOptionId!);
  await page.keyboard.press("Enter");
  await expect(seasonListbox).toBeHidden();
  await expect(seasonCombo).toContainText("Зимние");
  await expect(seasonCombo).toHaveAttribute("aria-expanded", "false");
  await expect(seasonCombo).toBeFocused();

  await page.keyboard.press("ArrowDown");
  await expect(seasonListbox).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(seasonListbox).toBeHidden();
  await expect(changeSheet).toBeVisible();
  await expect(seasonCombo).toBeFocused();

  await calendarTrigger.click();
  await expect(calendar).toBeVisible();
  const todayCell = calendar.locator('[data-date][aria-current="date"]');
  await expect(todayCell).toBeFocused();
  await expect(todayCell).toHaveAttribute("tabindex", "0");
  const todayIsoValue = (await todayCell.getAttribute("data-date"))!;
  const dates = await calendar.locator("[data-date]").evaluateAll((elements) =>
    elements.map((element) => element.getAttribute("data-date") ?? ""));
  const futureIso = dates.find((date) => date > todayIsoValue);
  expect(futureIso).toBeTruthy();
  await expect(calendar.locator(`[data-date="${futureIso}"]`)).toBeDisabled();

  const previousDate = new Date(`${todayIsoValue}T00:00:00Z`);
  previousDate.setUTCDate(previousDate.getUTCDate() - 1);
  const previousIso = previousDate.toISOString().slice(0, 10);
  await page.keyboard.press("ArrowLeft");
  const previousCell = calendar.locator(`[data-date="${previousIso}"]`);
  await expect(previousCell).toBeFocused();
  await expect(previousCell).toHaveAttribute("tabindex", "0");
  await expect(todayCell).toHaveAttribute("tabindex", "-1");
  await page.keyboard.press("Escape");
  await expect(calendar).toBeHidden();
  await expect(calendarTrigger).toBeFocused();
  await expect(changeSheet).toBeVisible();

  await calendarTrigger.click();
  await expect(calendar).toBeVisible();
  for (let step = 0; step < 4; step += 1) {
    await page.keyboard.press("Tab");
    expect(await calendar.evaluate((dialog) => dialog.contains(document.activeElement))).toBe(true);
  }
  await page.keyboard.press("Shift+Tab");
  expect(await calendar.evaluate((dialog) => dialog.contains(document.activeElement))).toBe(true);
  await page.keyboard.press("Escape");
  await expect(calendar).toBeHidden();
  await expect(changeSheet).toBeVisible();
  await expect(calendarTrigger).toBeFocused();

  await calendarTrigger.click();
  await expect(calendar).toBeVisible();
  const today = new Date(`${todayIsoValue}T00:00:00Z`);
  const previousMonthLastIso = new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), 0))
    .toISOString().slice(0, 10);
  await calendar.getByRole("button", { name: "Предыдущий месяц" }).click();
  await calendar.locator(`[data-date="${previousMonthLastIso}"]`).click();
  await expect(calendar).toBeHidden();
  await expect(calendarTrigger).toBeFocused();
  const [pickedYear, pickedMonth, pickedDay] = previousMonthLastIso.split("-");
  await expect(dateGroup.getByLabel("День")).toHaveValue(pickedDay!);
  await expect(dateGroup.getByLabel("Месяц")).toHaveValue(pickedMonth!);
  await expect(dateGroup.getByLabel("Год")).toHaveValue(pickedYear!);

  await fillDate(changeSheet, "2024-02-28");
  await calendarTrigger.click();
  await expect(calendar.locator('[data-date="2024-02-28"]')).toBeFocused();
  await page.keyboard.press("ArrowRight");
  await expect(calendar.locator('[data-date="2024-02-29"]')).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(calendar).toBeHidden();
  await expect(dateGroup.getByLabel("День")).toHaveValue("29");

  await fillDate(changeSheet, "2024-11-06");
  await changeSheet.getByLabel("Одометр, км").fill("82000");
  await changeSheet.getByRole("button", { name: "Сохранить" }).click();
  await expect(changeSheet).toBeHidden();

  await registerChange("summer", "2025-04-09", "85900");
  await expect(winter).toContainText(km(3900));
  await expect(summer).toContainText("На машине");

  const { path } = await getActiveCar(page.request);
  const car = await page.request.get(path);
  expect(car.ok()).toBeTruthy();
  const { odometerUpdatedAt } = (await car.json()) as { odometerUpdatedAt: string | null };
  const reading = await page.request.post(`${path}/odometer`, {
    data: { recordedDate: afterExistingReading(odometerUpdatedAt, "2025-05-03"), odometerKm: 87400 },
  });
  expect(reading.status()).toBe(201);
  await page.reload();
  await openCarTab(page);
  await page.locator('[data-section="tires-heading"]').scrollIntoViewIfNeeded();
  await expect(winter).toContainText("Nokian Hakkapeliitta 10 · 205/55 R16");
  await expect(winter).toContainText("Покупка: 19 сен 2024");
  await expect(summer).toContainText(km(1500));

  await tires.getByText("История переобувок").click();
  const history = tires.getByRole("list", { name: "Переобувки" });
  await expect(history.getByRole("listitem").first()).toContainText("9 апр 2025");
  await history.getByRole("button", { name: /^Зимние/ }).click();
  const editSheet = page.getByRole("dialog", { name: "Исправить переобувку" });
  await editSheet.getByLabel("Одометр, км").fill("86000");
  await editSheet.getByRole("button", { name: "Сохранить" }).click();
  await expect(editSheet.getByRole("alert")).toContainText("Пробег не согласуется");
  await editSheet.getByLabel("Одометр, км").fill("82100");
  await editSheet.getByRole("button", { name: "Сохранить" }).click();
  await expect(editSheet).toBeHidden();
  await expect(winter).toContainText(km(3800));
  await expect(history.getByRole("button", { name: /^Зимние/ })).toContainText(km(82100));
  const bounds = (await tires.boundingBox())!;
  expect(bounds.x).toBeGreaterThanOrEqual(0);
  expect(bounds.x + bounds.width).toBeLessThanOrEqual(page.viewportSize()!.width);
  await page.addInitScript(() => localStorage.setItem("checkin_theme_pref", "system"));
  await page.emulateMedia({ colorScheme: "dark" });
  await page.reload();
  await openCarTab(page);
  await page.locator('[data-section="tires-heading"]').scrollIntoViewIfNeeded();
  await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
  await expect(tires.getByRole("heading")).toHaveCSS("color", "rgb(250, 250, 250)");
  await tires.getByText("История переобувок").click();
  await expect(history).toBeVisible();
});
