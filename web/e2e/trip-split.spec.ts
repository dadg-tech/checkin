import { expect, getActiveCar, openCarTab, test } from "./garage.ts";

test("участники делят чеки поровну, исключают личные траты и видят расчёт после финиша", async ({ page }) => {
  await page.route("https://telegram.org/**", (route) => route.abort());
  const telegramId = 745880000 + page.viewportSize()!.width;
  await expect(await page.request.post("/api/v1/auth/dev-login", { data: { telegramId } })).toBeOK();
  const { path } = await getActiveCar(page.request);
  const started = await page.request.post(`${path}/trips`, {
    headers: { "Idempotency-Key": "weekend" },
    data: { name: "Суздаль", odometerKm: 70000 },
  });
  await expect(started).toBeOK();
  const { id } = await started.json();
  for (const [category, amountKopecks] of [["parking", 10000], ["wash", 5401], ["fuel", 7700]]) {
    await expect(await page.request.post(`${path}/expenses`, { data: { category, amountKopecks } })).toBeOK();
  }
  await page.goto("/");
  await openCarTab(page);
  const open = page.getByRole("button", { name: /Режим путешествия/ });
  const sheet = page.getByRole("dialog");
  const button = (name: string) => sheet.getByRole("button", { name, exact: true });
  const split = button("Общие расходы и переводы");
  const save = button("Сохранить расчёт");
  await open.click();
  await split.click();
  await button("Разделить расходы").click();
  await sheet.getByRole("textbox", { name: "Участник 1", exact: true }).fill("Миша");
  await sheet.getByRole("textbox", { name: "Участник 2", exact: true }).fill("Даша");
  await button("+ Добавить участника").click();
  await sheet.getByRole("textbox", { name: "Участник 3", exact: true }).fill("Даша");
  await expect(save).toBeDisabled();
  await sheet.getByRole("textbox", { name: "Участник 3", exact: true }).fill("Игорь");
  const parking = sheet.getByRole("group", { name: /Парковка/ });
  const wash = sheet.getByRole("group", { name: /Мойка/ });
  await parking.getByLabel("Кто платил").selectOption({ label: "Миша" });
  await wash.getByLabel("Кто платил").selectOption({ label: "Даша" });
  await wash.getByRole("checkbox", { name: "Даша" }).uncheck();
  const fits = () => sheet.locator(".sheet-body").evaluate((el) => el.scrollWidth <= el.clientWidth);
  expect(await fits()).toBe(true);
  await save.click();
  await expect(sheet).toContainText(/Игорь → Миша\s*39,65\s₽/);
  await expect(sheet).toContainText(/Игорь → Даша\s*20,68\s₽/);
  await expect(sheet).toContainText("2 из 3");
  expect(await fits()).toBe(true);
  await expect(await page.request.post(`${path}/trips/${id}/finish`, {
    data: { odometerKm: 70300 },
  })).toBeOK();
  await page.reload();
  await openCarTab(page);
  await open.click();
  await sheet.getByRole("button", { name: /Суздаль/ }).click();
  await split.click();
  await expect(sheet).toContainText(/154,01\s₽/);
  await button("Изменить расчёт").click();
  await expect(wash.getByRole("checkbox", { name: "Даша" })).not.toBeChecked();
  await expect(wash.getByLabel("Кто платил")).toHaveValue("2");
  await save.click();
  await button("Назад").click();
  await expect(sheet).toContainText(/231,01\s₽/);
});

test("конфликт расчёта сохраняет черновик до подтверждения обновления", async ({ page }) => {
  await page.route("https://telegram.org/**", (route) => route.abort());
  await expect(await page.request.post("/api/v1/auth/dev-login", {
    data: { telegramId: 745881000 + page.viewportSize()!.width },
  })).toBeOK();
  const { path } = await getActiveCar(page.request);
  const started = await page.request.post(path + "/trips", {
    headers: { "Idempotency-Key": "split-conflict" },
    data: { name: "Выходные", odometerKm: 50000 },
  });
  await expect(started).toBeOK();
  const { id } = await started.json();
  const splitPath = path + "/trips/" + id + "/split";
  const initial = await page.request.get(splitPath);
  await expect(initial).toBeOK();
  const { revision } = await initial.json();

  await page.goto("/");
  await openCarTab(page);
  await page.getByRole("button", { name: /Режим путешествия/ }).click();
  const sheet = page.getByRole("dialog");
  const button = (name: string) => sheet.getByRole("button", { name, exact: true });
  await button("Общие расходы и переводы").click();
  await button("Разделить расходы").click();
  const first = sheet.getByRole("textbox", { name: "Участник 1", exact: true });
  await first.fill("Миша");
  await sheet.getByRole("textbox", { name: "Участник 2", exact: true }).fill("Даша");
  await expect(await page.request.put(splitPath, {
    data: { revision, participants: ["Анна", "Егор"], payments: [] },
  })).toBeOK();

  const save = button("Сохранить расчёт");
  await save.click();
  await expect(sheet.getByRole("alert")).toHaveText("Данные изменились.");
  await expect(first).toHaveValue("Миша");
  await expect(save).toBeDisabled();
  await button("Обновить расчёт").click();
  const confirmation = page.getByRole("alertdialog");
  await expect(confirmation.getByRole("button", { name: "Отмена" })).toBeFocused();
  await confirmation.getByRole("button", { name: "Отмена" }).click();
  await expect(first).toHaveValue("Миша");
  await button("Обновить расчёт").click();
  await confirmation.getByRole("button", { name: "Подтвердить" }).click();
  await expect(sheet.getByText("Анна", { exact: true })).toBeVisible();
  await expect(sheet.getByText("Егор", { exact: true })).toBeVisible();
});
