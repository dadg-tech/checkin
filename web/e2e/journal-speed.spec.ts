import type { Route } from "@playwright/test";
import type { Expense, SearchResponse, ServiceLog } from "../../shared/types.ts";
import { expect, getActiveCar, openJournal, test } from "./garage.ts";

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
  const navigation = page.getByRole("tablist", { name: "Разделы гаража" });
  const expenses = navigation.getByRole("tab", { name: "Расходы", exact: true });
  await openJournal(page);
  const rows = page.locator(".journal-main .ios-row");
  await expect(rows.first()).toContainText("Операция №479");
  expect(await rows.count()).toBeLessThan(items.length);
  await rows.nth(1).press("Enter");
  const edit = page.getByRole("dialog", { name: "Изменить расход" });
  await edit.getByRole("button", { name: "Добавить чек или комментарий" }).click();
  await expect(edit.getByLabel("Комментарий", { exact: true })).toHaveValue("Операция №478");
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

  const wide = page.viewportSize()!.width >= 768;
  await expect(page.locator(".app-viewport")).toHaveAttribute("data-layout", wide ? "wide" : "compact");
  if (wide) await expect(navigation).toHaveAttribute("aria-orientation", "vertical");
  await expenses.press(wide ? "ArrowUp" : "ArrowLeft");
  await expect(navigation.getByRole("tab", { name: "Помощник", exact: true })).toBeFocused();
  await page.keyboard.press(wide ? "ArrowDown" : "ArrowRight");
  await expect(expenses).toBeFocused();
  await expect(expenses).toHaveAttribute("aria-selected", "true");
  await openJournal(page);
  await expect(search).toHaveValue("Мойка");
  await expect(rows).toHaveText([/Результат «Мойка»/]);
  await page.getByRole("button", { name: "Очистить поиск" }).click();
  await expect(rows.first()).toContainText("Операция №479");
  const scroll = page.getByRole("main");
  // Reverse direction in the first frame with the oldest day on screen,
  // before a deferred row measurement can restore a stale scroll offset.
  const oldest = await scroll.evaluate(pane => new Promise<string | null>(resolve => {
    const observer = new MutationObserver(() => {
      if (!pane.querySelector('time[datetime="2026-11-01"]')) return;
      observer.disconnect();
      requestAnimationFrame(() => {
        const entries = pane.querySelectorAll(".journal-main .ios-row");
        const text = entries[entries.length - 1]?.textContent ?? null;
        pane.scrollTop = 0;
        resolve(text);
      });
    });
    observer.observe(pane, { childList: true, subtree: true });
    pane.scrollTop = pane.scrollHeight;
  }));
  expect(oldest).toContain("Операция №16");
  await expect(rows.first()).toContainText("Операция №479");
  await page.getByRole("combobox", { name: "Фильтр по категории" }).selectOption("jobs");
  await expect(rows).toHaveText([/Замена фильтра/]);
});
