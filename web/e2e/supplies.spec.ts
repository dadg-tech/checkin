import { loginWithCar } from "./fixtures/seed-car.ts";
import { expect, installTelegramBackButton, openCarTab, openServiceSection, test } from "./garage.ts";

test("склад учитывает покупку один раз и возвращает списанное при удалении ТО", async ({ page }) => {
  await page.route("https://telegram.org/**", (route) => route.abort());
  await installTelegramBackButton(page);
  const path = await loginWithCar(page.request, 7811000 + page.viewportSize()!.width);
  await expect(await page.request.post(`${path}/maintenance`, {
    data: { title: "Замена масла", kind: "service", intervalMonths: 12, dueDate: "2025-10-01" },
  })).toBeOK();
  await expect(await page.request.post(`${path}/supplies`, {
    headers: { "Idempotency-Key": "filter" },
    data: { name: "Масляный фильтр", location: "garage", unit: "pcs", quantity: 1 },
  })).toBeOK();
  await page.goto("/?tab=maintenance");
  await openServiceSection(page);
  await expect(page.getByText("Замена масла", { exact: true }).filter({ visible: true })).toHaveCount(1);
  await expect(page.locator(".plan-recommendations > summary")).toBeVisible();
  await expect(page.locator(".plan-recommendations")).not.toHaveAttribute("open");
  await openCarTab(page);
  const list = page.locator(".supply-list-embedded");
  await expect(list.getByRole("heading", { name: /Расходники/ })).toBeVisible();
  await expect(list).toContainText("Масляный фильтр");
  await list.getByRole("button", { name: "Добавить расходник" }).click();
  const add = page.getByRole("dialog", { name: "Новый расходник" });
  await add.getByLabel("Название").fill("Масло 5W-30");
  await add.getByLabel("Артикул", { exact: true }).fill("005-OIL");
  await add.getByLabel("Единица").selectOption("ml");
  await add.getByLabel("Количество, л").fill("4");
  await add.getByLabel("Место хранения").selectOption("trunk");
  await add.getByLabel("Сумма покупки, ₽").fill("3200,05");
  await page.keyboard.press("Escape");
  await page.getByRole("alertdialog").getByRole("button", { name: "Продолжить ввод" }).click();
  await expect(add.getByLabel("Количество, л")).toHaveValue("4");
  await expect(add.getByLabel("Сумма покупки, ₽")).toHaveValue("3200,05");
  let release!: () => void;
  const response = new Promise<void>(resolve => { release = resolve; });
  await page.route("**/supplies", async (route) => {
    expect((await route.fetch()).status()).toBe(201);
    await response;
    await route.abort("connectionreset");
  }, { times: 1 });
  await add.getByRole("button", { name: "Сохранить" }).click();
  try {
    await expect(add.locator("form")).toHaveAttribute("aria-busy", "true");
    await page.evaluate(() => window.dispatchEvent(new Event("telegram-back")));
    await expect(add).toBeVisible();
    await expect(add.getByLabel("Название")).toHaveValue("Масло 5W-30");
  } finally {
    release();
  }
  await expect(add.getByLabel("Сумма покупки, ₽")).toBeDisabled();
  await add.getByRole("button", { name: "Повторить" }).click();
  await expect(add).toBeHidden();
  await expect(list).toContainText(/Масло 5W-30.*005-OIL.*Багажник.*4\sл/);
  const summary = async () => (await page.request.get(`${path}/summary?period=all`)).json();
  expect(await summary()).toMatchObject({ totalKopecks: 320005, entryCount: 1, serviceVisitCount: 0 });

  await openServiceSection(page);
  await page.getByRole("button", { name: "Выполнено: Замена масла" }).click();
  const work = page.getByRole("dialog", { name: "Отметить работу" });
  const picker = work.getByLabel("Списать расходник");
  await picker.selectOption(await picker.getByRole("option", { name: /Масло 5W-30/ }).elementHandle());
  const oil = work.getByLabel(/^Масло 5W-30/);
  await oil.fill("4,1");
  const save = work.getByRole("button", { name: "Записать" });
  await expect(save).toBeDisabled();
  await oil.fill("3,75");
  await picker.selectOption(await picker.getByRole("option", { name: /Масляный фильтр/ }).elementHandle());
  await work.getByLabel("Доплата, ₽").fill("500");
  expect(await work.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
  await save.click();
  await expect(work).toBeHidden();
  await openServiceSection(page, "История");
  const history = page.getByRole("region", { name: "История ремонтов и ТО" });
  await expect(history).toContainText(/Масло 5W-30 SKU: 005-OIL × 3,75\sл/);
  await expect(history).toContainText(/Масляный фильтр × 1\sшт/);
  expect(await summary()).toMatchObject({ totalKopecks: 370005, entryCount: 2, serviceVisitCount: 1 });
  await openCarTab(page);
  await expect(list).toContainText(/0,25\sл/);
  await expect(list).not.toContainText("Масляный фильтр");
  expect(await list.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);

  await openServiceSection(page, "История");
  const entry = history.getByRole("button", { name: /Замена масла/ });
  await expect(history.getByRole("button", { name: /Удалить/ })).toHaveCount(0);
  await entry.press("Enter");
  const details = page.getByRole("dialog", { name: "ТО", exact: true });
  await details.getByRole("button", { name: "Удалить из истории" }).click();
  await expect(details).toContainText("Расходники вернутся на склад");
  await details.getByRole("button", { name: "Готово" }).click();
  await entry.click();
  await expect(details.getByRole("button", { name: "Удалить", exact: true })).toHaveCount(0);
  await details.getByRole("button", { name: "Удалить из истории" }).click();
  await details.getByRole("button", { name: "Удалить", exact: true }).click();
  await expect(history).not.toContainText("Замена масла");
  await openCarTab(page);
  await expect(list).toContainText(/Масло 5W-30.*4\sл/);
  await expect(list).toContainText("Масляный фильтр");
  expect(await summary()).toMatchObject({ totalKopecks: 370005, entryCount: 2 });
});
