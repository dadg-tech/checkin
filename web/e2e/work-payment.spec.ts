import type { Expense, ServiceMapResponse } from "../../shared/types.ts";
import { expect, getActiveCar, openCarTab, openServiceSection, test } from "./garage.ts";

test("ТО и ремонт по узлу привязываются к записанным платежам без новых расходов", async ({ page }) => {
  await page.route("https://telegram.org/**", route => route.abort());
  await expect(await page.request.post("/api/v1/auth/dev-login", {
    data: { telegramId: 8147000 + page.viewportSize()!.width },
  })).toBeOK();
  const { path } = await getActiveCar(page.request);
  await expect(await page.request.patch(path, { data: { name: "BMW 530i", spec: "2020" } })).toBeOK();
  await expect(await page.request.post(path + "/maintenance", {
    data: { kind: "service", title: "Замена масла", intervalMonths: 12, dueDate: "2025-05-01" },
  })).toBeOK();
  async function pay(comment: string, amountKopecks: number, date: string, odometerKm: number): Promise<Expense> {
    const saved = await page.request.post(path + "/expenses", {
      data: { category: "service", comment, amountKopecks, date, odometerKm },
    });
    await expect(saved).toBeOK();
    return saved.json();
  }
  const oil = await pay("Оплата ТО", 1245050, "2026-03-07", 42000);
  const brakes = await pay("Ремонт", 4350000, "2026-06-17", 44321);
  await page.goto("/?tab=maintenance");
  await openServiceSection(page);
  await page.getByRole("button", { name: "Выполнено: Замена масла" }).click();
  const work = page.getByRole("dialog", { name: "Отметить работу" });
  await work.getByLabel("Стоимость, ₽").fill("12450,50");
  await work.getByLabel("Платёж за работу").selectOption(String(oil.id));
  await expect(work.getByLabel("Стоимость, ₽")).toHaveCount(0);
  await expect(work.getByLabel("Дата работы")).toHaveValue(oil.date);
  await expect(work.getByLabel("Пробег, км", { exact: true })).toHaveValue("42000");
  await expect(work.getByLabel("Категория расхода")).toHaveCount(0);
  await work.getByRole("button", { name: "Записать" }).press("Enter");
  await expect(work).toBeHidden();

  await openCarTab(page);
  await page.getByRole("group", { name: "Вид автомобиля" }).getByRole("button", { name: "Карта", exact: true }).click();
  const map = page.getByRole("region", { name: "История по узлам" });
  await map.getByRole("group", { name: "Карта узлов BMW" }).getByRole("button", { name: "Тормоза" }).click();
  await map.getByRole("button", { name: "Записать ремонт" }).click();
  const repair = page.getByRole("dialog", { name: "Записать ремонт" });
  await repair.getByLabel("Название работы").fill("Замена колодок");
  const payments = repair.getByLabel("Платёж за работу");
  await expect(payments.getByRole("option", { name: /Оплата ТО/ })).toHaveCount(0);
  await payments.selectOption(String(brakes.id));
  await expect(repair.getByLabel("Стоимость, ₽")).toHaveCount(0);
  await expect(repair.getByLabel("Дата ремонта")).toHaveValue(brakes.date);
  await expect(repair.getByLabel("Пробег, км")).toHaveValue("44321");
  expect(await repair.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
  await repair.getByRole("button", { name: "Сохранить" }).click();
  await expect(repair).toBeHidden();
  const result: ServiceMapResponse = await (await page.request.get(path + "/service-map")).json();
  expect(result.expenses).toHaveLength(0);
  expect(result.logs).toMatchObject([
    { expenseId: brakes.id, amountKopecks: brakes.amountKopecks, title: "Замена колодок" },
    { expenseId: oil.id, amountKopecks: oil.amountKopecks, title: "Замена масла" },
  ]);
  expect(await (await page.request.get(path + "/summary?period=all")).json()).toMatchObject({
    totalKopecks: brakes.amountKopecks + oil.amountKopecks, entryCount: 2, serviceVisitCount: 2,
  });
});
