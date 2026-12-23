import type { CreateExpenseRequest, Expense } from "../../shared/types.ts";
import { formatKopecks } from "../src/lib/money.ts";
import { expect, getActiveCar, test } from "./garage.ts";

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
    await page.getByRole("tab", { name: "Расходы", exact: true }).click();
    await page.getByRole("button", { name: "Аналитика", exact: true }).click();
    const summary = page.getByRole("region", { name: "Итог за месяц" });
    await expect(summary).toContainText(formatKopecks(220001));
    await expect(summary).toContainText(`${formatKopecks(1100, { alwaysShowKopecks: true })}/км`);
    await expect(summary).toContainText("200 км");
    const kopecks = { alwaysShowKopecks: true };
    await expect(summary).not.toContainText("Стоимость дня");
    await expect(page.getByRole("group", { name: "Последние дни с расходами" })).toHaveCount(0);
    const ownership = summary.getByRole("button", { name: "Стоимость владения" });
    await ownership.press("Enter");
    await expect(ownership).toHaveAttribute("aria-pressed", "true");
    // The July insurance still accrues in February. Other payments stay at face value.
    await expect(summary).toContainText("Документы и страховка 729 ₽");
    await expect(summary).toContainText("2 929,01 ₽");
    await expect(summary).toContainText("14,65 ₽/км");
    await expect(summary).toContainText("101,00 ₽/день");
    await expect(summary.getByRole("checkbox", { name: /Изменение цены авто/ })).toBeDisabled();
    await summary.getByRole("button", { name: "По оплате" }).click();

    const periods = page.getByRole("group", { name: "Период сводки" });
    const year = periods.getByRole("button", { name: "Год", exact: true });
    await year.press("Enter");
    await expect(year).toHaveAttribute("aria-pressed", "true");
    const yearSummary = page.getByRole("region", { name: "Итог за год" });
    await expect(yearSummary).toContainText("2024");
    await expect(yearSummary).toContainText(formatKopecks(300001));
    await expect(yearSummary).toContainText(`${formatKopecks(1500, kopecks)}/км`);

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
    const categoryChart = categories.getByRole("img", { name: "Круговая диаграмма расходов по категориям" });
    await expect(categoryChart).toBeVisible();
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
    await compare.getByRole("button", { name: "Свой период" }).click();
    await compare.getByLabel("Начало периода сравнения", { exact: true }).fill("2024-02-01");
    await expect(compare).toContainText("Укажите корректные границы периодов");
    await compare.getByLabel("Конец периода сравнения", { exact: true }).fill("2024-02-04");
    await expect(compare).toContainText("Процент не определён: база 0 ₽");
    await expect(compare).toContainText(`+${formatKopecks(40000)}`);
    await compare.getByRole("button", { name: "К прошлому мес.", exact: true }).click();
    await category.selectOption("");

    const largest = page.getByRole("region", { name: "Крупнейшие расходы" });
    await largest.getByRole("button", { name: /Замена колодок/ }).click();
    const editor = page.getByRole("dialog", { name: "Редактировать запись" });
    await editor.getByLabel(/Сумма в рублях/).fill("2400,02");
    await editor.getByRole("button", { name: "Сохранить", exact: true }).click();
    await expect(editor).toBeHidden();
    await expect(summary).toContainText(formatKopecks(280002));
    await expect(summary).toContainText(`${formatKopecks(1400, { alwaysShowKopecks: true })}/км`);
    await expect(history.getByRole("button", { name: /Февраль 2024.*2\s800,02\s₽/ })).toBeVisible();
    await expect(compare).toContainText(`+${formatKopecks(200002)}`);
    await expect(largest.getByRole("button", { name: /Замена колодок/ })).toContainText(formatKopecks(240002));
    await year.click();
    await expect(yearSummary).toContainText(formatKopecks(360002));
    await periods.getByRole("button", { name: "Месяц", exact: true }).click();

    await categories.getByRole("button", { name: /ТО и ремонт/ }).click();
    await expect(page.getByRole("tab", { name: "Расходы" })).toHaveAttribute("aria-selected", "true");
    await expect(page.getByRole("button", { name: "Операции", exact: true })).toHaveAttribute("aria-pressed", "true");
    await expect(page.getByRole("tabpanel").getByRole("button", { name: /Замена колодок/ })).toBeVisible();
    await expect(page.getByRole("tabpanel").locator(".journal-main").getByRole("button", { name: /Топливо/ })).toHaveCount(0);
    await page.getByRole("button", { name: "Аналитика", exact: true }).click();

    // Inspecting another month in the trend chart offers a one-tap jump without switching prematurely.
    await history.getByRole("button", { name: "12 месяцев", exact: true }).click();
    await july.click();
    const openInspectedMonth = history.getByRole("button", { name: "Открыть месяц", exact: true });
    await expect(openInspectedMonth).toBeVisible();
    await openInspectedMonth.click();
    await expect(summary).toContainText(formatKopecks(920050));

    // Overview stays anchored to the current month (Feb 2024) even while Analytics browses July 2023.
    await page.getByRole("tab", { name: "Главная", exact: true }).click();
    const heroCard = page.getByRole("region", { name: "Карточка автомобиля" });
    await expect(heroCard).toContainText("Февраль 2024");
    await expect(heroCard).toContainText(formatKopecks(280002));

    await page.getByRole("tab", { name: "Расходы", exact: true }).click();
    await page.getByRole("button", { name: "Аналитика", exact: true }).click();
    const monthPicker = page.getByRole("group", { name: "Выбор месяца" });
    // Jump back to Feb 2024 via trend chart, then step back to Jan 2024 and Dec 2023.
    await monthPicker.getByRole("button", { name: "Следующий месяц" }).click();
    for (let i = 0; i < 6; i += 1) {
      await monthPicker.getByRole("button", { name: "Следующий месяц" }).click();
    }
    await expect(summary).toContainText(formatKopecks(280002));
    await monthPicker.getByRole("button", { name: "Предыдущий месяц" }).click();
    await expect(summary).toContainText(formatKopecks(80000));
    await expect(categoryChart).toBeVisible();
    await expect(categories.getByRole("listitem").filter({ hasText: "Топливо" })).toContainText("100%");
    await monthPicker.getByRole("button", { name: "Предыдущий месяц" }).click();
    await expect(summary.getByText(formatKopecks(0), { exact: true })).toBeVisible();
    await expect(summary).toContainText("Стоимость км—");
    await expect(categoryChart).toHaveCount(0);
    await expect(largest).toContainText("Нет расходов за выбранный месяц");
    await expect.poll(() => page.getByRole("main").evaluate((el) => el.scrollWidth - el.clientWidth)).toBe(0);
  } finally {
    for (const id of ids) {
      await page.request.delete(`${path}/expenses/${id}`);
    }
  }
});
