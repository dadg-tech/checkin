import type { CreateExpenseRequest, Expense } from "../../shared/types.ts";
import { formatKopecks } from "../src/lib/money.ts";
import { chooseCostMode, expect, expenseAmount, expenseSave, getActiveCar, openAnalytics, openVehicleView, test } from "./garage.ts";

test("mobile chart month opens the selected journal clear of the add button", async ({ page }) => {
  const width = page.viewportSize()!.width;
  test.skip(width >= 768, "Compact expenses only");
  await page.clock.setFixedTime(new Date("2026-12-12T12:00:00Z"));
  await page.route("https://telegram.org/**", route => route.abort());
  await expect(await page.request.post("/api/v1/auth/dev-login", { data: { telegramId: 749652000 + width } })).toBeOK();
  const { path } = await getActiveCar(page.request);
  await expect(await page.request.put(path + "/onboarding", { data: { name: "BMW 530i", odometerKm: 84312 } })).toBeOK();
  for (const date of ["2026-11-10", "2026-12-10"]) {
    await expect(await page.request.post(path + "/expenses", {
      data: { category: "wash", amountKopecks: 98700, date, comment: date },
    })).toBeOK();
  }
  await page.goto("/");
  await page.locator("#tab-expenses").click();
  const current = page.locator(".chart-col.cur");
  await expect(current).toBeVisible();
  const journal = page.locator(".mobile-month-total .mobile-journal-link");
  await expect(journal).toContainText("Журнал");
  await expect(journal).toHaveAccessibleName(/987\s₽.*Журнал операций/);
  await expect(current).toHaveAccessibleName(/дек 2026.*987/);
  await expect(page.locator(".mobile-month-total")).toContainText("1–12 декабря против 1–12 ноября");
  await expect(page.locator(".chart-col")).toHaveCount(7);
  expect(await page.locator(".chart-col").evaluateAll(nodes => nodes.every(node => node.getBoundingClientRect().width >= 44))).toBe(true);
  await expect.poll(() => page.getByRole("main").evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
  await expect.poll(() => current.evaluate(el => {
    const plot = el.parentElement!.getBoundingClientRect();
    const bar = el.getBoundingClientRect();
    return bar.left >= plot.left - 1 && bar.right <= plot.right + 1;
  })).toBe(true);
  await current.press("ArrowLeft");
  await expect(page.getByRole("heading", { name: "Динамика", exact: true })).toBeVisible();
  await expect(page.locator(".expense-month")).toHaveValue("2026-12");
  const open = page.locator(".chart-readout").getByRole("button", { name: /ноябрь 2026.*987/i });
  await expect(open).toContainText("Открыть операции за ноябрь 2026");
  await expect(open).toHaveAccessibleDescription("Открыть месяц");
  const add = page.getByRole("button", { name: "Новый расход", exact: true });
  for (const size of ["100%", "200%"]) {
    await page.evaluate(size => { document.documentElement.style.fontSize = size; }, size);
    await open.scrollIntoViewIfNeeded();
    const row = (await open.boundingBox())!;
    expect(row.height).toBeGreaterThanOrEqual(44);
    expect(row.x + row.width).toBeLessThanOrEqual((await add.boundingBox())!.x);
  }
  await open.tap();
  await expect(page.locator("[data-journal-period]")).toHaveValue("2026-11");
  await expect(page.locator(".op-row")).toHaveCount(1);
  await expect(page.locator(".op-row")).toContainText("2026-11-10");
  await add.tap();
  await expect(page.getByRole("dialog", { name: "Новый расход" })).toBeVisible();
});

test("annual cost distinguishes rounded and exact amounts and distances", async ({ page }) => {
  const width = page.viewportSize()!.width;
  await page.clock.setFixedTime(new Date("2026-12-12T12:00:00Z"));
  await page.route("https://telegram.org/**", route => route.abort());
  await expect(await page.request.post("/api/v1/auth/dev-login", { data: { telegramId: 749654000 + width } })).toBeOK();
  const { path } = await getActiveCar(page.request);
  await expect(await page.request.put(path + "/onboarding", { data: { skip: true } })).toBeOK();
  await expect(await page.request.post(path + "/expenses", {
    data: { category: "wash", amountKopecks: 98700, date: "2026-12-10" },
  })).toBeOK();
  const annualSummary = { month: "2026-12", availableMonths: ["2026-12"], totalKopecks: 0, distanceKm: 0,
    distanceCoverage: { complete: true, fromDate: "2026-01-01", toDate: "2026-12-12" },
    entryCount: 1, fuelCount: 0, totalLiters: 0, serviceVisitCount: 0, byCategory: [] };
  await page.route(url => url.pathname.endsWith("/summary") && url.searchParams.get("period") === "year",
    route => route.fulfill({ json: annualSummary }));
  async function openAnnual() {
    await page.goto("/");
    await page.locator("#tab-expenses").click();
    if (width < 768) await page.locator("[data-show-report]").click();
    await page.locator("[data-report=annual]").click();
    const sheet = page.getByRole("dialog", { name: "Годовой отчёт 2026" });
    await expect(sheet.locator(".annual-period")).toBeVisible();
    return sheet;
  }
  for (const [totalKopecks, distanceKm, distance, result] of [
    [1058900, 1050, "km", "≈ 10,08"],
    [1050000, 1050, "km", "= 10,00"],
    [15625, 18, "mi", "11,2 ми ≈ 13,97"],
    [1562500, 12573, "mi", "7 812,5 ми = 2,00"],
  ] as const) {
    annualSummary.totalKopecks = totalKopecks;
    annualSummary.distanceKm = distanceKm;
    if (distance === "mi") await page.evaluate(() => localStorage.setItem("checkin.region.v1", JSON.stringify({ distance: "mi" })));
    const sheet = await openAnnual();
    await expect(sheet.locator("dt")).toContainText(["Пробег · 1 января – 12 декабря"]);
    await expect(sheet.locator(".annual-cost-details summary")).toBeVisible();
    await sheet.locator(".annual-cost-details summary").click();
    await expect(sheet.locator(".annual-cost-details p")).toContainText(result);
    const sharing = sheet.locator(".annual-report");
    await sharing.locator("summary").click();
    await expect(sharing.locator(".annual-report-preview")).not.toContainText("₽");
    await expect(sharing.getByRole("button", { name: "Скачать TXT" })).toBeVisible();
    await sharing.getByRole("checkbox").check();
    await expect(sharing.locator(".annual-report-preview")).toContainText(distance === "mi" ? "На милю" : "На километр");
  }

  annualSummary.distanceCoverage = { complete: false, fromDate: "2026-05-12", toDate: "2026-05-19" };
  annualSummary.distanceKm = 200;
  await page.evaluate(() => localStorage.removeItem("checkin.region.v1"));
  const partial = await openAnnual();
  await expect(partial).toContainText("Пробег за часть года · 12–19 мая");
  await expect(partial).toContainText("200 км");
  await expect(partial).toContainText("Для расчёта нужны показания пробега на начало и конец периода.");
  await expect(partial.locator(".annual-cost-details")).toHaveCount(0);
  const sharing = partial.locator(".annual-report");
  await sharing.locator("summary").click();
  await sharing.getByRole("checkbox").check();
  await expect(sharing.locator(".annual-report-preview")).toContainText("12–19 мая");
  await expect(sharing.locator(".annual-report-preview")).toContainText("₽");
  await expect(partial).not.toContainText(/На километр|На милю/);
});

test("аналитика показывает динамику, сравнивает периоды и обновляется после правки", async ({ page }) => {
  await page.clock.setFixedTime(new Date("2024-02-22T12:00:00Z"));
  await page.route("https://telegram.org/**", (route) => route.abort());
  const session = await page.request.post("/api/v1/auth/dev-login", { data: { telegramId: 805001 } });
  await expect(session).toBeOK();
  const { path } = await getActiveCar(page.request);

  const entries = [
    { category: "service", date: "2024-02-05", amountKopecks: 180001, odometerKm: 84000, comment: "Замена колодок" },
    { category: "fuel", date: "2024-02-08", amountKopecks: 15000, liters: 3 },
    { category: "fuel", date: "2024-02-08", amountKopecks: 25000, liters: 5.5, odometerKm: 84200 },
    { category: "fuel", date: "2024-01-02", amountKopecks: 80000, liters: 17 },
    { category: "insurance", date: "2023-07-11", amountKopecks: 920050 },
  ] satisfies CreateExpenseRequest[];

  const ids: number[] = [];
  try {
    for (const data of entries) {
      const response = await page.request.post(`${path}/expenses`, { data });
      await expect(response).toBeOK();
      const expense: Expense = await response.json();
      ids.push(expense.id);
    }

    const trendRoute = `**${path}/analytics/monthly?*`;
    await page.route(trendRoute, (route) => route.fulfill({ status: 503 }));
    await page.goto("/");
    await openAnalytics(page);
    const summary = page.getByRole("region", { name: "Итог за месяц" });
    await expect(summary).toContainText(formatKopecks(220001));
    await expect(summary).toContainText("+175% к тем же дням прошлого месяца");
    await expect(summary).toContainText("Пробег за часть месяца");
    await expect(summary).not.toContainText("₽/км");
    await expect(summary).toContainText("200 км");
    const kopecks = { alwaysShowKopecks: true };
    await expect(summary).not.toContainText("Стоимость дня");
    await expect(page.getByRole("group", { name: "Последние дни с расходами" })).toHaveCount(0);
    await chooseCostMode(page, "ownership");
    // The July insurance still accrues in February. Other payments stay at face value.
    await expect(summary).toContainText("Документы и страховка 729 ₽");
    await expect(summary).toContainText("2 929,01 ₽");
    await expect(summary).toContainText("14,65 ₽/км");
    await expect(summary).toContainText("101,00 ₽/день");
    await expect(summary.getByRole("checkbox", { name: /Изменение цены авто/ })).toBeDisabled();
    await chooseCostMode(page, "cash");

    const periods = page.getByRole("group", { name: "Период сводки" });
    const year = periods.getByRole("button", { name: "Год", exact: true });
    await year.press("Enter");
    await expect(year).toHaveAttribute("aria-pressed", "true");
    const yearSummary = page.getByRole("region", { name: "Итог за год" });
    await expect(yearSummary).toContainText("2024");
    await expect(yearSummary).toContainText(formatKopecks(300001));
    await expect(yearSummary).toContainText("Пробег за часть года · 5–8 февраля");
    await expect(yearSummary).toContainText("200 км");
    await expect(yearSummary).not.toContainText("₽/км");

    await periods.getByRole("button", { name: "Всё время", exact: true }).click();
    const lifetime = page.getByRole("region", { name: "Итог за всё время" });
    await expect(lifetime).toContainText(formatKopecks(1220051));
    await expect(lifetime).toContainText(`${formatKopecks(6100, kopecks)}/км`);
    await periods.getByRole("button", { name: "Месяц", exact: true }).click();
    await expect(summary).toContainText(formatKopecks(220001));

    const history = page.getByRole("region", { name: "Динамика расходов" });
    const retryTrend = history.getByRole("button", { name: "Повторить", exact: true });
    await expect(retryTrend).toBeVisible();
    await page.unroute(trendRoute);
    await retryTrend.click();
    const july = history.getByRole("button", { name: /Июль 2023.*9\s200,50\s₽/ });
    await history.getByRole("button", { name: "6 месяцев", exact: true }).click();
    await expect(july).toHaveCount(0);
    await history.getByRole("button", { name: "12 месяцев", exact: true }).click();
    await july.press("Enter");
    await expect(july).toHaveAttribute("aria-pressed", "true");
    await expect(summary).toContainText(formatKopecks(220001));
    const gap = history.getByRole("button", { name: /Декабрь 2023.*0\s₽/ });
    await gap.click();
    await expect(gap).toHaveAttribute("aria-pressed", "true");

    const categories = page.getByRole("region", { name: "Категории", exact: true });
    await expect(categories.getByRole("listitem").filter({ hasText: "ТО и ремонт" })).toContainText("82%");
    await expect(categories.getByRole("listitem").filter({ hasText: "Топливо" })).toContainText("18%");
    const compare = page.getByRole("region", { name: "Сравнение периодов" });
    await expect(compare).toContainText(formatKopecks(80000));
    await expect(compare).toContainText(`+${formatKopecks(140001)}`);
    await compare.getByText("Разбивка по категориям", { exact: true }).click();
    await expect(compare.getByRole("heading", { name: "Топливо", exact: true })).toBeVisible();
    const category = compare.getByLabel("Категория сравнения");
    await category.selectOption("fuel");
    await expect(compare).toContainText("−50%");
    const comparisonPeriod = compare.getByRole("combobox", { name: "Период сравнения" });
    await comparisonPeriod.selectOption("custom");
    await compare.getByLabel("Начало периода сравнения", { exact: true }).fill("2024-02-01");
    await expect(compare).toContainText("Укажите корректные границы периодов");
    await compare.getByLabel("Конец периода сравнения", { exact: true }).fill("2024-02-04");
    await expect(compare).toContainText("Процент не определён: база 0 ₽");
    await expect(compare).toContainText(`+${formatKopecks(40000)}`);
    await comparisonPeriod.selectOption("month_prev");
    await category.selectOption("");

    const largest = page.getByRole("region", { name: "Крупнейшие расходы" });
    await largest.getByRole("button", { name: /Замена колодок/ }).click();
    const editor = page.getByRole("dialog", { name: "Изменить расход" });
    await expenseAmount(page).fill("2400,02");
    await expenseSave(page).click();
    await expect(editor).toBeHidden();
    await expect(summary).toContainText(formatKopecks(280002));
    await expect(summary).toContainText("Пробег за часть месяца");
    await expect(summary).not.toContainText("₽/км");
    await expect(history.getByRole("button", { name: /Февраль 2024.*2\s800,02\s₽/ })).toBeVisible();
    await expect(compare).toContainText(`+${formatKopecks(200002)}`);
    await expect(largest.getByRole("button", { name: /Замена колодок/ })).toContainText(formatKopecks(240002));
    await year.click();
    await expect(yearSummary).toContainText(formatKopecks(360002));
    await periods.getByRole("button", { name: "Месяц", exact: true }).click();

    await categories.getByRole("button", { name: /ТО и ремонт/ }).click();
    await expect(page.getByRole("tab", { name: "Расходы" })).toHaveAttribute("aria-selected", "true");
    if (page.viewportSize()!.width < 768) {
      await expect(page.getByRole("combobox", { name: "Категория операций" })).toHaveValue("service");
    } else {
      await expect(page.getByRole("group", { name: "Категория операций" })
        .getByRole("button", { name: "Сервис", exact: true })).toHaveAttribute("aria-pressed", "true");
    }
    const operations = page.getByRole("region", { name: "Список операций" });
    await expect(operations.getByRole("button", { name: /Замена колодок/ })).toBeVisible();
    await expect(operations.getByRole("button", { name: /Топливо/ })).toHaveCount(0);
    await openAnalytics(page);

    // Inspecting another month in the trend chart offers a one-tap jump without switching prematurely.
    await history.getByRole("button", { name: "12 месяцев", exact: true }).click();
    await july.click();
    const openInspectedMonth = history.getByRole("button", { name: "Открыть месяц", exact: true });
    await expect(openInspectedMonth).toBeVisible();
    await openInspectedMonth.click();
    await expect(summary).toContainText(formatKopecks(920050));

    // Overview stays anchored to the current month (Feb 2024) even while Analytics browses July 2023.
    await page.getByRole("tab", { name: "Авто", exact: true }).click();
    await expect(page.getByRole("button", { name: /^Итог за месяц/ })).toContainText(formatKopecks(280002));
    const heroCard = await openVehicleView(page);
    await expect(heroCard).toContainText("Февраль 2024");
    await expect(heroCard).toContainText(formatKopecks(280002));

    await openAnalytics(page);
    const monthPicker = page.getByRole("group", { name: "Выбор месяца" });
    await expect(monthPicker).toContainText("Июль 2023");
    // Step forward to Feb 2024, then back to Jan 2024 and Dec 2023.
    await monthPicker.getByRole("button", { name: "Следующий месяц" }).click();
    for (let i = 0; i < 6; i += 1) {
      await monthPicker.getByRole("button", { name: "Следующий месяц" }).click();
    }
    await expect(summary).toContainText(formatKopecks(280002));
    await monthPicker.getByRole("button", { name: "Предыдущий месяц" }).click();
    await expect(summary).toContainText(formatKopecks(80000));
    await expect(summary).not.toContainText("к предыдущему месяцу");
    await expect(categories.getByRole("listitem").filter({ hasText: "Топливо" })).toContainText("100%");
    await monthPicker.getByRole("button", { name: "Предыдущий месяц" }).click();
    await expect(summary.getByText(formatKopecks(0), { exact: true })).toBeVisible();
    await expect(summary).toContainText("Стоимость км—");
    await expect(categories).toContainText("За месяц нет расходов");
    await expect(largest).toContainText("Нет расходов за выбранный месяц");
    await expect.poll(() => page.getByRole("main").evaluate((el) => el.scrollWidth - el.clientWidth)).toBe(0);
  } finally {
    for (const id of ids) {
      await page.request.delete(`${path}/expenses/${id}`);
    }
  }
});

test("insurance keeps its category color across the garage, spending charts and operations in both themes", async ({ page }) => {
  const width = page.viewportSize()!.width;
  await page.clock.setFixedTime(new Date("2026-12-12T12:00:00Z"));
  await page.addInitScript(() => localStorage.setItem("checkin_theme_pref", "system"));
  await page.route("https://telegram.org/**", route => route.abort());
  await expect(await page.request.post("/api/v1/auth/dev-login", { data: { telegramId: 779674000 + width } })).toBeOK();
  const { path } = await getActiveCar(page.request);
  await expect(await page.request.put(path + "/onboarding", { data: { name: "BMW 530i", odometerKm: 84312 } })).toBeOK();
  for (const data of [
    { category: "wash", amountKopecks: 20000, date: "2026-12-10" },
    { category: "insurance", amountKopecks: 60000, date: "2026-12-11", comment: "Policy" },
  ]) await expect(await page.request.post(path + "/expenses", { data })).toBeOK();
  await page.goto("/");
  for (const colorScheme of ["light", "dark"] as const) {
    await page.emulateMedia({ colorScheme });
    await expect(page.locator("html")).toHaveAttribute("data-theme", colorScheme);
    const insurance = await page.locator('.home-month-bar[data-category="insurance"]').evaluate(el => getComputedStyle(el).color);
    await expect(page.locator(".home-month-latest-ico")).toHaveCSS("color", insurance);
    await page.locator("#tab-expenses").click();
    if (width < 768) {
      await expect(page.locator(".spend-day button").filter({ hasText: "Policy" }).locator("span").first()).toHaveCSS("color", insurance);
      await page.getByRole("button", { name: "Аналитика расходов" }).click();
      await expect(page.locator(".spend-legend button span").first()).toHaveCSS("background-color", insurance);
      await expect(page.locator(".spend-plot circle").first()).toHaveCSS("stroke", insurance);
      await page.getByRole("button", { name: "Столбцы" }).click();
      await expect(page.locator(".spend-plot rect").first()).toHaveCSS("fill", insurance);
    } else {
      const category = page.locator('.mobile-category-list [data-category="insurance"]');
      await expect(category.locator(".ic").first()).toHaveCSS("color", insurance);
      await expect(page.locator(".mobile-expenses-categories .stackbar i").first()).toHaveCSS("background-color", insurance);
      await category.click();
      await expect(page.locator(".journal-item .op-ico").first()).toHaveCSS("color", insurance);
    }
    await page.locator("#tab-overview").click();
  }
});

test("mobile expense breakdown filters totals and days and opens the matching record", async ({ page }) => {
  const width = page.viewportSize()!.width;
  test.skip(width >= 768, "Compact expenses only");
  await page.clock.setFixedTime(new Date("2026-12-03T12:00:00Z"));
  await page.route("https://telegram.org/**", route => route.abort());
  await expect(await page.request.post("/api/v1/auth/dev-login", { data: { telegramId: 749658000 + width } })).toBeOK();
  const { path } = await getActiveCar(page.request);
  await expect(await page.request.put(path + "/onboarding", { data: { name: "BMW 530i", odometerKm: 84312 } })).toBeOK();
  for (const data of [
    { category: "wash", amountKopecks: 20000, date: "2026-12-03", comment: "Wash" },
    { category: "parking", amountKopecks: 60000, date: "2026-12-02", comment: "Parking" },
    { category: "wash", amountKopecks: 10000, date: "2026-11-30", comment: "November" },
  ]) await expect(await page.request.post(path + "/expenses", { data })).toBeOK();
  await page.goto("/");
  await page.locator("#tab-expenses").click();
  const summary = page.locator(".spend");
  await expect(summary.locator(".mobile-month-total strong")).toContainText("800");
  await summary.getByRole("button", { name: "Аналитика расходов" }).click();
  await expect(summary.locator(".spend-plot")).toContainText("75%");
  await expect(summary.getByRole("img", { name: /Парковка 75%, Мойка 25%/ })).toBeVisible();
  await summary.getByRole("button", { name: "Неделя", exact: true }).click();
  await expect(summary.locator(".mobile-month-total strong")).toContainText("900");
  await expect(summary.locator(".spend-day")).toHaveCount(3);
  await expect(summary.locator(".spend-week")).toContainText("27 ноября – 3 декабря");
  await summary.getByRole("button", { name: "Месяц", exact: true }).click();
  await expect(summary.locator(".mobile-month-total strong")).toContainText("800");
  await summary.getByRole("button", { name: "Столбцы" }).click();
  await expect(summary.locator(".spend-plot rect")).toHaveCount(2);
  await expect(summary.getByRole("img", { name: /Парковка 75%, Мойка 25%/ })).toBeVisible();
  await expect(summary.locator(".spend-plot")).toContainText("Парковка");
  await expect(summary.locator(".spend-plot")).toContainText("Мойка");
  await expect(summary.getByRole("button", { name: "Кольцо" })).toHaveAttribute("aria-pressed", "false");
  const category = summary.locator(".spend-legend button").filter({ hasText: "600" });
  await category.click();
  await expect(summary.getByRole("img", { name: /Парковка 100%/ })).toBeVisible();
  await summary.getByRole("button", { name: "Сбросить фильтр по категории «Парковка»" }).press("Enter");
  await expect(category).toBeFocused();
  await expect(category).toHaveAttribute("aria-pressed", "false");
  await category.press("Enter");
  await expect(summary.locator(".mobile-month-total strong")).toContainText("600");
  await expect(summary.locator(".spend-day")).toHaveCount(1);
  await summary.getByRole("button", { name: /Parking/ }).click();
  await expect(page.locator("[data-edit-expense]")).toBeVisible();
  await page.keyboard.press("Escape");
  await summary.locator(".expense-month").selectOption("2026-11");
  await expect(summary.locator(".mobile-month-total strong")).toContainText("100");
  await expect(summary.locator(".spend-day")).toContainText("November");
  expect(await summary.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
});

test("mobile expenses show the timeline before days and append older days on scroll without repeats", async ({ page }) => {
  const width = page.viewportSize()!.width;
  test.skip(width >= 768, "Compact expenses only");
  await page.clock.setFixedTime(new Date("2026-12-12T12:00:00Z"));
  await page.route("https://telegram.org/**", route => route.abort());
  await expect(await page.request.post("/api/v1/auth/dev-login", { data: { telegramId: 749659000 + width } })).toBeOK();
  const { path } = await getActiveCar(page.request);
  await expect(await page.request.put(path + "/onboarding", { data: { name: "BMW 530i", odometerKm: 84312 } })).toBeOK();
  const dates = Array.from({ length: 11 }, (_, i) => "2026-12-" + String(11 - i).padStart(2, "0"));
  for (const date of dates) {
    await expect(await page.request.post(path + "/expenses", {
      data: { category: "wash", amountKopecks: 12300, date, comment: date },
    })).toBeOK();
  }
  await page.goto("/");
  await page.locator("#tab-expenses").click();
  const timeline = page.locator(".m-chart");
  const days = page.locator(".spend-day");
  await expect(timeline).toBeVisible();
  await expect(days.first()).toContainText(dates[0]!);
  const add = await page.locator(".tabbar .tab-plus").boundingBox();
  const list = await page.locator(".mobile-scroll").boundingBox();
  const dock = await page.locator(".tabbar").boundingBox();
  expect(list!.y + list!.height).toBeGreaterThanOrEqual(dock!.y + dock!.height);
  expect(add!.y + add!.height).toBeLessThan(dock!.y);
  expect([3, 10]).toContain(await days.count());
  expect(await timeline.evaluate(chart => chart.getBoundingClientRect().bottom <=
    document.querySelector(".spend-day")!.getBoundingClientRect().top)).toBe(true);

  const scroll = page.locator(".mobile-scroll");
  await expect.poll(async () => {
    await scroll.evaluate(el => { el.scrollTop = el.scrollHeight; });
    return days.count();
  }).toBe(dates.length);
  await expect(days.locator("button b")).toHaveText(dates);
  await days.last().scrollIntoViewIfNeeded();
  await expect(days.last()).toBeInViewport();
  await scroll.evaluate(el => { el.scrollTop = el.scrollHeight; });
  await expect.poll(async () => (await days.last().boundingBox())!.y + (await days.last().boundingBox())!.height)
    .toBeLessThanOrEqual(add!.y);
  await expect(page.locator(".spend").getByRole("button", { name: "Показать ещё", exact: true })).toHaveCount(0);
});
