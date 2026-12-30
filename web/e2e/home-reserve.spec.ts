import type { Page } from "@playwright/test";
import { expect, getActiveCar, openSearch, test } from "./garage.ts";

async function openReserve(page: Page) {
  await page.locator("#tab-expenses").click();
  if (page.viewportSize()!.width < 768) {
    const button = page.locator("[data-show-reserve]");
    await button.click();
    await expect(button).toHaveAttribute("aria-expanded", "true");
  }
}

test("Expenses reserve itemizes bills for the active car and reports missing data", async ({ context, page, isMobile }) => {
  await page.route("https://telegram.org/**", route => route.abort());
  if (!isMobile) await page.addInitScript(() => localStorage.setItem("checkin.language", "en"));
  const label = (ru: string, en: string) => isMobile ? ru : en;
  await page.clock.setFixedTime(new Date("2027-02-01T12:00:00Z"));
  await expect(await page.request.post("/api/v1/auth/dev-login", { data: { telegramId: 987654331 } })).toBeOK();
  const first = await getActiveCar(page.request);
  await expect(await page.request.put(first.path + "/onboarding", {
    data: { name: "City car", odometerKm: 60_000 },
  })).toBeOK();
  const second = await page.request.post("/api/v1/cars", { data: { name: "Family car" } });
  await expect(second).toBeOK();
  const { car: family } = await second.json();
  const familyPath = "/api/v1/cars/" + family.id;
  await expect(await page.request.post(first.path + "/maintenance", {
    data: { kind: "service", title: "Brake check", dueDate: "2027-05-01", expectedAmountKopecks: 30_000 },
  })).toBeOK();
  const duplicate = await page.request.post(first.path + "/maintenance", {
    data: { kind: "service", title: "Brake check", intervalMonths: 4 },
  });
  await expect(duplicate).toBeOK();
  const { id: duplicateId } = await duplicate.json();
  await expect(await page.request.patch(first.path + "/maintenance/" + duplicateId, {
    data: { dueDate: null },
  })).toBeOK();
  await expect(await page.request.post(familyPath + "/maintenance", {
    data: { kind: "service", title: "Winter check", dueDate: "2027-10-01" },
  })).toBeOK();

  const bill = {
    id: 1, category: "parking", name: "Annual permit", recurrenceKind: "yearly", recurrenceMonth: 5, recurrenceDay: 1,
    nextDueDate: "2027-05-01", amountKopecks: 95_000, canManage: false,
  };
  await page.route("**" + first.path + "/templates", route => route.fulfill({ json: { items: [
    bill,
    { ...bill, id: 2, name: "Unknown bill", amountKopecks: null },
    { ...bill, id: 3, name: "Day 91 bill", recurrenceDay: 2, nextDueDate: "2027-05-02" },
  ] } }));
  let familyTemplatesAvailable = false;
  await page.route("**" + familyPath + "/templates", route => familyTemplatesAvailable
    ? route.fulfill({ json: { items: [] } })
    : route.fulfill({ status: 503, json: { error: { code: "unavailable", message: "Unavailable" } } }));

  await page.goto("/");
  const region = page.getByRole("region", { name: label("Резерв на 90 дней", "Reserve for 90 days") });
  if (isMobile) {
    await openSearch(page);
    const search = page.getByRole("dialog", { name: label("Поиск по приложению", "Search the app") });
    await expect(search.getByRole("combobox")).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(search).toBeHidden();
    await page.getByRole("tab", { name: label("Авто", "Car"), exact: true }).click();
  }
  const carPicker = page.getByRole("dialog", { name: label("Мои авто", "My cars"), exact: true });
  await page.getByRole("heading", { name: /City car|Family car/ }).getByRole("button").click();
  await carPicker.getByRole("button", { name: /City car/ }).click();
  await expect(region).toHaveCount(0);
  await openReserve(page);
  const rows = region.getByRole("listitem");
  await expect(rows).toHaveCount(3);
  await expect(region).toContainText(/1[\s,]250\s₽/);
  await expect(rows.filter({ hasText: "Annual permit" })).toContainText(label("регулярный платёж", "scheduled payment"));
  await expect(rows.filter({ hasText: "Unknown bill" })).toContainText(label("Без цены", "No price"));
  const permit = rows.filter({ hasText: "Annual permit" }).getByRole("button");
  await expect(permit).toHaveCount(1);
  await permit.click();
  const templates = page.getByRole("dialog", { name: label("Шаблоны", "Templates") });
  await expect(templates).toContainText("Annual permit");
  await page.keyboard.press("Escape");
  await expect(templates).toBeHidden();
  await expect(region.getByText("Day 91 bill")).toHaveCount(0);
  await expect(region.getByRole("button", { name: /Brake check/ })).toHaveCount(1);
  await expect(region.getByText(/(?:Укажите срок или пробег:|Set a due date or mileage:) Brake check/)).toBeVisible();
  expect(await region.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);

  await page.locator("#tab-overview").click();
  await page.getByRole("heading", { name: "City car", exact: true }).getByRole("button").click();
  await carPicker.getByRole("button", { name: "Family car" }).click();
  await openReserve(page);
  await expect(region).toContainText(label("Часть трат на ближайшие 90 дней недоступна.", "Some costs for the 90-day period are unavailable."));
  await expect(region).toContainText(label("Сумма предстоящих трат неизвестна", "Upcoming costs unknown"));
  await expect(rows).toHaveCount(0);
  await expect(region).not.toContainText("Annual permit");
  await context.setOffline(true);
  await expect(region.getByRole("status")).toContainText(label("Часть предстоящих трат недоступна без сети.", "Some upcoming costs are unavailable offline."));

  familyTemplatesAvailable = true;
  await context.setOffline(false);
  const retry = region.getByRole("button", { name: label("Повторить", "Retry") });
  if (await retry.isVisible()) await retry.click();
  await expect(region).toContainText(label("В ближайшие 90 дней плановых трат нет", "No planned costs in the next 90 days"));
  await expect(rows).toHaveCount(0);
});

test("a real scheduled bill stays in Expenses while the garage shows the first-record prompt", async ({ page }) => {
  await page.route("https://telegram.org/**", route => route.abort());
  await expect(await page.request.post("/api/v1/auth/dev-login", { data: { telegramId: 783610119 } })).toBeOK();
  const { path } = await getActiveCar(page.request);
  await expect(await page.request.put(path + "/onboarding", { data: { skip: true } })).toBeOK();
  await expect(await page.request.post(path + "/templates", {
    data: {
      name: "First scheduled bill", category: "parking", amountKopecks: 12_300,
      recurrenceKind: "monthly", recurrenceDay: 15,
    },
  })).toBeOK();
  await page.goto("/");
  await expect(page.getByRole("heading", { name: "Первая запись" })).toBeVisible();
  for (const name of ["Камера", "Голос", "Файл"]) await expect(page.getByRole("button", { name, exact: true })).toBeVisible();
  const reserve = page.getByRole("region", { name: "Резерв на 90 дней" });
  await expect(reserve).toHaveCount(0);
  await openReserve(page);
  const bill = reserve.getByRole("listitem").filter({ hasText: "First scheduled bill" }).first();
  await expect(bill).toContainText(/123\s₽/);
});

test("calendar costs survive missing mileage and summary and suspected duplicates open the budget", async ({ page }) => {
  await page.route("https://telegram.org/**", route => route.abort());
  await page.clock.setFixedTime(new Date("2027-02-01T12:00:00Z"));
  await expect(await page.request.post("/api/v1/auth/dev-login", { data: { telegramId: 783610120 } })).toBeOK();
  const { path } = await getActiveCar(page.request);
  await expect(await page.request.put(path + "/onboarding", { data: { skip: true } })).toBeOK();
  await expect(await page.request.post(path + "/maintenance", {
    data: { kind: "service", title: "Brake check", dueDate: "2027-04-01", expectedAmountKopecks: 30_000 },
  })).toBeOK();
  for (const endpoint of ["/summary?*", "/odometer"]) {
    await page.route("**" + path + endpoint, route => route.fulfill({ status: 503, json: {
      error: { code: "unavailable", message: "Unavailable" },
    } }));
  }
  await page.route("**" + path + "/templates", route => route.fulfill({ json: { items: [{
    id: 1, category: "service", name: "Brake check", recurrenceKind: "yearly", recurrenceMonth: 4, recurrenceDay: 1,
    nextDueDate: "2027-04-01", amountKopecks: 30_000,
  }] } }));

  await page.goto("/");
  const reserve = page.getByRole("region", { name: "Резерв на 90 дней" });
  await openReserve(page);
  await expect(reserve.getByRole("listitem")).toHaveCount(1);
  await expect(reserve.getByRole("button", { name: /Brake check.*цена из плана.*300\s₽/ })).toBeVisible();
  await expect(reserve.getByText("Часть трат на ближайшие 90 дней недоступна.")).toBeVisible();
  await expect(reserve.getByText(/Некоторые регулярные платежи могут совпадать/)).toBeVisible();
  await reserve.getByRole("button", { name: "Сверить бюджет" }).click();
  const forecast = page.getByRole("dialog", { name: "Прогноз расходов" });
  await expect(forecast.getByText("Бюджет расходов", { exact: true })).toBeVisible();
});

test("a garage without a service plan shows one prompt until work is planned", async ({ page }) => {
  await page.route("https://telegram.org/**", route => route.abort());
  await expect(await page.request.post("/api/v1/auth/dev-login", {
    data: { telegramId: 783610200 + page.viewportSize()!.width },
  })).toBeOK();
  const { path } = await getActiveCar(page.request);
  await expect(await page.request.put(path + "/onboarding", { data: { name: "City car", odometerKm: 60_000 } })).toBeOK();
  const today = new Date().toISOString().slice(0, 10);
  await expect(await page.request.post(path + "/expenses", {
    data: { category: "wash", amountKopecks: 80_000, date: today },
  })).toBeOK();
  await page.goto("/");
  const prompt = page.getByRole("button", { name: /План ТО не задан/ });
  const reserve = page.getByRole("region", { name: "Резерв на 90 дней" });
  await expect(prompt).toContainText("Добавьте работы, чтобы видеть сроки и траты");
  await expect(page.getByText("Загружаем предстоящие траты…")).toHaveCount(0);
  await expect(reserve).toHaveCount(0);
  await prompt.click();
  await expect(page.getByRole("heading", { name: "План обслуживания" })).toBeVisible();

  await expect(await page.request.post(path + "/maintenance", {
    data: { kind: "service", title: "Замена масла", dueDate: today, expectedAmountKopecks: 700_000 },
  })).toBeOK();
  await page.goto("/");
  await expect(page.locator(".auto-id")).toBeVisible();
  await expect(prompt).toHaveCount(0);
  await expect(reserve).toHaveCount(0);
  await openReserve(page);
  const job = reserve.getByRole("listitem").filter({ hasText: "Замена масла" });
  await expect(job).toHaveCount(1);
  await expect(job).toContainText(/7\s000\s₽/);
  await expect(reserve.getByText(/Ближайшие известные траты/)).toHaveCount(0);
  if (page.viewportSize()!.width < 768) {
    await expect(page.locator("[data-show-reserve]")).toContainText(/7\s000\s₽/);
    await expect(reserve.locator(".home-reserve-total")).toHaveCount(0);
  }
});

test("pricing one job in the reserve updates the total and keeps other jobs unpriced", async ({ page }) => {
  await page.route("https://telegram.org/**", route => route.abort());
  await page.clock.setFixedTime(new Date("2027-02-01T12:00:00Z"));
  await expect(await page.request.post("/api/v1/auth/dev-login", { data: { telegramId: 783610121 } })).toBeOK();
  const { path } = await getActiveCar(page.request);
  await expect(await page.request.put(path + "/onboarding", { data: { skip: true } })).toBeOK();
  for (const title of ["Oil", "Brakes"]) {
    await expect(await page.request.post(path + "/maintenance", {
      data: { kind: "service", title, dueDate: "2027-02-20" },
    })).toBeOK();
  }
  await page.goto("/");
  await openReserve(page);
  const reserve = page.getByRole("region", { name: "Резерв на 90 дней" });
  await expect(reserve).toContainText("Цены пока не указаны");
  await reserve.getByRole("button", { name: "Указать цену · Oil" }).click();
  const price = reserve.getByRole("textbox");
  await price.fill("0,001");
  await reserve.getByRole("button", { name: "Сохранить" }).click();
  await expect(reserve.getByRole("alert")).toBeVisible();
  await price.fill("123,50");
  await page.context().setOffline(true);
  await expect(reserve.getByRole("button", { name: "Сохранить" })).toBeDisabled();
  await page.context().setOffline(false);
  await expect(price).toHaveValue("123,50");
  await reserve.getByRole("button", { name: "Сохранить" }).click();
  await expect(reserve.locator(".home-reserve-total")).toHaveText(/123,50\s₽/);
  await expect(reserve).toContainText(/Ближайшие известные траты · 20 фев · 123,50\s₽/);
  await expect(reserve).toContainText(/В среднем 41,17\s₽ в месяц за 90 дней/);
  await expect(reserve.getByRole("listitem").filter({ hasText: "Oil" })).toContainText("цена из плана");
  await expect(reserve).toContainText("Без цены: 1");
  await expect(reserve.getByRole("button", { name: "Указать цену · Brakes" })).toBeVisible();
});
