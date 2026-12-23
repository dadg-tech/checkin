import type { Route } from "@playwright/test";
import type { Expense, SearchResponse, ServiceLog } from "../../shared/types.ts";
import { expect, getActiveCar, test } from "./garage.ts";

function expense(id: number): Expense {
  const date = `2026-11-${String(Math.ceil(id / 16)).padStart(2, "0")}`;
  const createdAt = `${date}T10:${String(id % 16).padStart(2, "0")}:00Z`;
  return {
    id, date, category: id % 2 ? "wash" : "parking", amountKopecks: 35000 + id,
    liters: null, odometerKm: null, isFullTank: true, missedPrevious: false,
    comment: `Операция №${id}`, source: "manual", attachmentCount: 0, createdAt, updatedAt: createdAt,
  };
}

function result(query: string): SearchResponse {
  const item = { ...expense(1), id: 501, comment: `Результат «${query}»` };
  return { query, expenses: [item], serviceLogs: [], totalExpenseKopecks: item.amountKopecks };
}

test("длинный журнал остаётся доступен с клавиатуры, поздний ответ не заменяет новый поиск", async ({ page }) => {
  await page.route("https://telegram.org/**", (route) => route.abort());
  await page.clock.setFixedTime(new Date("2026-11-30T12:00:00Z"));
  const telegramId = 742329000 + page.viewportSize()!.width;
  await expect(await page.request.post("/api/v1/auth/dev-login", { data: { telegramId } })).toBeOK();
  const { path } = await getActiveCar(page.request);
  const items = Array.from({ length: 480 }, (_, i) => expense(480 - i));
  const job: ServiceLog = {
    id: 1, kind: "service", title: "Замена фильтра", doneDate: "2026-11-08",
    odometerKm: 82010, amountKopecks: null, comment: "", maintenanceItemId: null,
    issueId: null, expenseId: null, attachmentCount: 0,
    createdAt: "2026-11-08T11:00:00Z", updatedAt: "2026-11-08T11:00:00Z",
  };
  await page.route(`**${path}/expenses?*`, (route) => route.fulfill({ json: { items } }));
  await page.route(`**${path}/service-logs`, (route) => route.fulfill({ json: { items: [job] } }));
  let hold!: (route: Route) => void;
  const pending = new Promise<Route>((resolve) => { hold = resolve; });
  await page.route(`**${path}/search?*`, (route) => {
    const query = new URL(route.request().url()).searchParams.get("q") ?? "";
    if (query === "Масло") return hold(route);
    return route.fulfill({ json: result(query) });
  });

  await page.goto("/");
  const expenses = page.getByRole("tab", { name: "Расходы" });
  await expenses.click();
  const rows = page.locator(".journal-main .ios-row");
  await expect(rows).toHaveCount(items.length + 1);
  await rows.nth(1).press("Enter");
  const edit = page.getByRole("dialog", { name: "Редактировать запись" });
  await expect(edit.getByLabel("Заметка")).toHaveValue("Операция №478");
  await page.keyboard.press("Escape");
  await expect(edit).toBeHidden();
  await expect(rows.nth(1)).toBeFocused();
  const search = page.getByRole("searchbox", { name: "Поиск по расходам и ремонтам" });
  await search.fill("Шины");
  await expect(rows).toHaveText([/Результат «Шины»/]);
  await search.fill("Масло");
  // No previous results are actionable while the next request is being debounced.
  expect(await rows.count()).toBe(0);
  const late = await pending;
  await expect(rows).toHaveCount(0);
  await search.fill("Мо");
  await search.fill("Мойка");
  await expect(search).toBeFocused();
  await expect(rows).toHaveText([/Результат «Мойка»/]);
  await late.fulfill({ json: result("Масло") });

  await expenses.press("ArrowLeft");
  await expect(page.getByRole("tab", { name: "Сервис", exact: true })).toBeFocused();
  await page.keyboard.press("ArrowRight");
  await expect(expenses).toBeFocused();
  await expect(search).toHaveValue("Мойка");
  await expect(rows).toHaveText([/Результат «Мойка»/]);
  await page.getByRole("button", { name: "Очистить поиск" }).click();
  await expect(rows).toHaveCount(items.length + 1);
  await page.getByRole("button", { name: "Заказ-наряды" }).click();
  await expect(rows).toHaveText([/Замена фильтра/]);
});
