import type { APIRequestContext, Locator } from "@playwright/test";
import type { BmwClubReport, WorkOrderRecord } from "../../shared/types.ts";
import { currentMonthIso, shiftMonth } from "../src/lib/date.ts";
import { expect, getActiveCar, openQuickActions, openTools, test, withOwnerRequest } from "./garage.ts";

test("разбивка цены в визите остаётся в гараже после отзыва согласия в BMW Club", async ({ page }) => {
  await page.route("https://telegram.org/**", route => route.abort());
  const telegramId = 784230000 + page.viewportSize()!.width;
  await expect(await page.request.post("/api/v1/auth/dev-login", { data: { telegramId } })).toBeOK();
  const { path } = await getActiveCar(page.request);
  await expect(await page.request.put(path + "/onboarding", { data: { name: "BMW 520i", odometerKm: 65000 } })).toBeOK();
  await expect(await page.request.put(path + "/bmw-club", {
    data: { consent: true, variant: "G30/520I/B48", city: "Казань" },
  })).toBeOK();
  const payment = await page.request.post(path + "/expenses", {
    data: { category: "service", amountKopecks: 1500000, comment: "Масло и фильтр" },
  });
  await expect(payment).toBeOK();
  const { id } = await payment.json();
  const dialog = page.getByRole("dialog");
  async function openVisit() {
    await page.goto("/");
    await openTools(page, "overview");
    await page.getByRole("button", { name: /Масло и фильтр/ }).click();
    await dialog.getByText("Действия с расходом", { exact: true }).click();
    await dialog.getByRole("button", { name: "Заказ-наряд и работы" }).click();
  }
  await openVisit();
  await dialog.getByLabel("Строки наряда").fill("Замена масла 13000\nЗамена салонного фильтра 2000");
  const split = dialog.getByRole("button", { name: "Разделить работу и материалы" });
  await split.first().click();
  await expect(dialog.getByRole("combobox", { name: "Операция", exact: true })).toHaveValue("engine_oil");
  const labor = dialog.getByLabel("Только работа, ₽").first();
  const share = dialog.getByRole("checkbox", { name: /Подтверждаю цену/ });
  await expect(share.first()).not.toBeChecked();
  await labor.fill("13001");
  await expect(dialog.getByText("Цена работы превышает общую стоимость.")).toBeVisible();
  await expect(share.first()).toBeDisabled();
  await labor.fill("2500");
  await share.first().check();
  await labor.fill("2500,40");
  await expect(share.first()).not.toBeChecked();
  await expect(dialog.getByText(/Материалы · 10\s499,60/)).toBeVisible();
  await share.first().check();
  await dialog.locator("summary", { hasText: "Замена салонного фильтра" }).click();
  await split.click();
  await dialog.getByRole("button", { name: "Без материалов" }).last().click();
  const secondOperation = dialog.getByRole("combobox", { name: "Операция", exact: true }).last();
  await secondOperation.selectOption("engine_oil");
  await expect(share.last()).toBeDisabled();
  await secondOperation.selectOption("cabin_filter");
  await expect(share.last()).toBeEnabled();
  await expect(share.last()).not.toBeChecked();
  expect(await dialog.locator(".sheet-body").evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
  await dialog.getByRole("button", { name: "Подтвердить визит" }).click();
  await expect(dialog.getByText("Визит проведён")).toBeVisible();
  await openVisit();
  await expect(dialog.getByText("Замена моторного масла · Для статистики BMW Club")).toBeVisible();
  await expect(dialog.getByText("Замена салонного фильтра · Только в гараже")).toBeVisible();
  await expect(dialog.getByText(/Работа · 2\s500,40/)).toBeVisible();
  const record: WorkOrderRecord = await (await page.request.get(path + "/work-orders/" + id)).json();
  expect(Object.values(record.priceBreakdowns ?? {})).toEqual(expect.arrayContaining([
    { operation: "engine_oil", laborKopecks: 250040, materialsKopecks: 1049960, share: true },
    { operation: "cabin_filter", laborKopecks: 200000, materialsKopecks: 0, share: false },
  ]));
  expect((await (await page.request.get(path + "/expenses")).json()).items).toMatchObject([{ id, amountKopecks: 1500000 }]);
  await expect(await page.request.delete(path + "/bmw-club")).toBeOK();
  await openVisit();
  await expect(dialog.getByText("Замена моторного масла · Только в гараже")).toBeVisible();
  await expect(dialog.getByText(/Материалы · 10\s499,60/)).toBeVisible();
});

test("цены десяти владельцев попадают в BMW Club и в проверку сметы", async ({ page, baseURL }) => {
  await page.route("https://telegram.org/**", route => route.abort());
  const date = shiftMonth(currentMonthIso(), -2) + "-12";
  async function seedOwner(request: APIRequestContext, i: number) {
    const telegramId = 876400000 + page.viewportSize()!.width * 10 + i;
    await expect(await request.post("/api/v1/auth/dev-login", { data: { telegramId } })).toBeOK();
    const { path } = await getActiveCar(request);
    await expect(await request.put(path + "/onboarding", { data: { name: "BMW 320i", odometerKm: 65000 } })).toBeOK();
    await expect(await request.put(path + "/bmw-club", {
      data: { consent: true, variant: "F30/320I/N20", city: "Казань" },
    })).toBeOK();
    const laborKopecks = 100000 + 40000 * i;
    const paidKopecks = laborKopecks + 320000;
    const payment = await request.post(path + "/expenses", {
      data: { category: "service", date, amountKopecks: paidKopecks, comment: "Обслуживание" },
    });
    await expect(payment).toBeOK();
    const { id } = await payment.json();
    await expect(await request.post(path + "/work-orders", {
      headers: { "Idempotency-Key": "order-" + telegramId },
      data: { expenseId: id, paidDate: date, paidKopecks, works: [
        { title: "Замена масла", amountKopecks: laborKopecks,
          priceBreakdown: { operation: "engine_oil", laborKopecks, materialsKopecks: 0, share: true } },
        { title: "Замена салонного фильтра", amountKopecks: 320000,
          priceBreakdown: { operation: "cabin_filter", laborKopecks: 120000, materialsKopecks: 200000, share: true } },
      ] },
    })).toBeOK();
    return path;
  }
  await Promise.all(Array.from({ length: 8 }, (_, i) => withOwnerRequest(baseURL!, request => seedOwner(request, i))));
  const ninth = await seedOwner(page.request, 8);
  expect((await (await page.request.get(ninth + "/bmw-club")).json()).prices).toBeUndefined();
  await seedOwner(page.request, 9);
  await page.goto("/");
  await openTools(page, "overview");
  await page.getByRole("button", { name: "BMW Club", exact: true }).click();
  const dialog = page.getByRole("dialog");
  const oil = dialog.locator("details").filter({ hasText: /Замена моторного масла.*Казань/ });
  await expect(oil.locator("summary")).toContainText(/2\s800.*только работа.*10\+ владельцев/);
  await oil.locator("summary").click();
  await expect(oil.getByText(/1\s900.*3\s700/)).toBeVisible();
  const filter = dialog.locator("details").filter({ hasText: /Замена салонного фильтра.*Казань/ });
  await filter.locator("summary").click();
  await expect(filter).toContainText(/Работа.*1\s200.*Материалы.*2\s000/);
  expect(await dialog.locator(".sheet-body").evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
  await dialog.getByRole("button", { name: "Закрыть", exact: true }).click();
  await (await openQuickActions(page)).getByRole("button", { name: "Чек / Наряд" }).click();
  await dialog.getByRole("button", { name: "Проверить смету СТО" }).click();
  await dialog.getByLabel("Строки сметы").fill("Замена масла 5000\nЗамена салонного фильтра 4800");
  await dialog.getByRole("button", { name: "Проверить смету", exact: true }).click();
  await expect(dialog.getByRole("region", { name: "Цены BMW Club для строки 1" })).toContainText(/2\s800/);
  await expect(dialog.getByRole("region", { name: "Цены BMW Club для строки 1" })).not.toContainText("выше диапазона");
  await expect(dialog.getByRole("region", { name: "Цены BMW Club для строки 2" })).toContainText("выше диапазона даже с материалами");
  await expect(dialog.getByRole("region", { name: "Вопросы мастеру" })).toContainText("Строка 2. Какие дополнительные работы");
});

test("десятая подтверждённая цена пары дисков даёт сравнение только для строки того же состава", async ({ page, baseURL }) => {
  const { request } = page;
  await page.route("https://telegram.org/**", route => route.abort());
  const date = shiftMonth(currentMonthIso(), -1) + "-12";
  const title = "Замена пары передних дисков без колодок";
  const dialog = page.getByRole("dialog");
  async function capture(_name: string, anchor: Locator) {
    await anchor.evaluate(el => el.scrollIntoView({ block: "start", behavior: "instant" }));
    expect(await dialog.locator(".sheet-body").evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
  }
  async function payment(request: APIRequestContext, i: number) {
    const telegramId = 876500000 + page.viewportSize()!.width * 10 + i;
    await expect(await request.post("/api/v1/auth/dev-login", { data: { telegramId } })).toBeOK();
    const { path } = await getActiveCar(request);
    await expect(await request.put(path + "/onboarding", { data: { name: "BMW 530i", odometerKm: 65000 } })).toBeOK();
    await expect(await request.put(path + "/bmw-club", {
      data: { consent: true, variant: "G30/530I/B48", city: i < 9 ? "Уфа" : "Казань" },
    })).toBeOK();
    const paidKopecks = 6_300_000 + i * 100_000;
    const response = await request.post(path + "/expenses", { data: { category: "service", date, amountKopecks: paidKopecks } });
    await expect(response).toBeOK();
    return { path, paidKopecks, expenseId: (await response.json()).id };
  }
  await Promise.all(Array.from({ length: 9 }, (_, i) => withOwnerRequest(baseURL!, async (request) => {
    const { path, paidKopecks, expenseId } = await payment(request, i);
    const laborKopecks = i < 6 ? 1_000_000 : 2_000_000;
    await expect(await request.post(path + "/work-orders", {
      headers: { "Idempotency-Key": "discs-" + i },
      data: { expenseId, paidDate: date, paidKopecks, works: [{
        title, amountKopecks: paidKopecks,
        priceBreakdown: { operation: "front_discs", laborKopecks, materialsKopecks: paidKopecks - laborKopecks, share: true },
      }] },
    })).toBeOK();
  })));
  const { path, expenseId } = await payment(request, 9);
  async function prices() {
    const response = await request.get(path + "/bmw-club");
    await expect(response).toBeOK();
    return ((await response.json()) as BmwClubReport).prices;
  }
  const open = async () => (await openQuickActions(page)).getByRole("button", { name: "Чек / Наряд" }).click();
  await page.goto("/");
  await open();
  await dialog.getByLabel("Уже оплатили?").selectOption(String(expenseId));
  await capture("order-input", dialog.getByLabel("Строки наряда").locator(".."));
  await dialog.getByLabel("Строки наряда").fill(title + " 72000");
  await dialog.getByRole("button", { name: "Разделить работу и материалы" }).click();
  const operation = dialog.getByRole("combobox", { name: "Операция", exact: true });
  await expect(operation).toHaveValue("front_discs");
  await dialog.getByLabel("Только работа, ₽").fill("20000");
  const share = dialog.getByRole("checkbox", { name: /Подтверждаю цену/ });
  await expect(share).not.toBeChecked();
  await share.check();
  await operation.selectOption("rear_discs");
  await expect(share).not.toBeChecked();
  await operation.selectOption("front_discs");
  await share.check();
  expect(await prices()).toBeUndefined();
  await capture("order", dialog.getByLabel("Стоимость работы с деталями").locator(".."));
  await dialog.getByRole("button", { name: "Подтвердить визит" }).click();
  await expect(dialog.getByText("Визит проведён", { exact: true })).toBeVisible();
  const published = await prices();
  expect(published).toMatchObject([{ operation: "front_discs", withMaterials: true, city: "", owners: 10,
    total: { lowKopecks: 6_530_000, medianKopecks: 6_750_000, highKopecks: 6_980_000 } }]);
  await dialog.getByRole("button", { name: "Готово", exact: true }).click();
  await open();
  await dialog.getByRole("button", { name: "Проверить смету СТО" }).click();
  const input = dialog.getByLabel("Строки сметы");
  const check = dialog.getByRole("button", { name: "Проверить смету", exact: true });
  const help = dialog.locator("summary", { hasText: "Какие работы сравнивает BMW Club" });
  await help.click();
  await capture("catalogue", help);
  await help.click();
  await input.fill(title + " 85000");
  await check.click();
  const first = dialog.getByRole("region", { name: "Цены BMW Club для строки 1" });
  const basis = first.getByLabel("Состав цены в смете");
  await expect(basis).toHaveValue("");
  await expect(first).not.toContainText("к средней цене");
  await basis.selectOption("false");
  await expect(first).toContainText("Пока мало данных");
  await expect(first).not.toContainText(/67\s500|к средней цене/);
  await basis.selectOption("true");
  await expect(first).toContainText("+26% к средней цене");
  await dialog.getByRole("button", { name: "Изменить смету", exact: true }).click();
  await input.fill(title + " 85000\nЗамена антифриза 15000\nИтого 100000");
  await check.click();
  await expect(first).toContainText("+26% к средней цене");
  await expect(first).toContainText(/По всем городам.*10\+ владельцев/);
  await expect(first).toContainText(/85\s000.*67\s500.*Обычная вилка.*65\s300.*69\s800/);
  await expect(dialog.getByRole("region", { name: "Цены BMW Club для строки 2" })).toContainText("Пока мало данных");
  await capture("estimate", first);
  await first.locator("summary").click();
  await first.getByLabel("Из них работа").fill("15000");
  await expect(first.locator("details")).toContainText(/15\s000.*10\s000.*70\s000.*53\s500/);
  await capture("components", first.locator("summary"));
  await dialog.getByRole("button", { name: "Закрыть", exact: true }).click();
  await openTools(page, "overview");
  await page.getByRole("button", { name: "BMW Club", exact: true }).click();
  const details = dialog.locator("details").filter({ hasText: "Замена пары передних тормозных дисков" });
  await details.locator("summary").click();
  await expect(details).toContainText(/по всем городам.*10\+ владельцев.*Всего.*67\s500.*Работа.*10\s000.*Материалы.*53\s500/);
  await capture("club", details);
  expect(await prices()).toEqual(published);
  await dialog.getByRole("button", { name: "Отозвать согласие" }).click();
  await expect(dialog.getByText(/Согласие отозвано/)).toBeVisible();
  expect(await prices()).toBeUndefined();
});
