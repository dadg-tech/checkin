import { expect, getActiveCar, test } from "./garage.ts";

test.beforeEach(async ({ page }) => {
  await page.clock.setFixedTime(new Date("2026-12-19T12:00:00Z"));
  await page.route("https://telegram.org/**", route => route.abort());
  const telegramId = 749683000 + page.viewportSize()!.width;
  await expect(await page.request.post("/api/v1/auth/dev-login", { data: { telegramId } })).toBeOK();
  const { path } = await getActiveCar(page.request);
  await expect(await page.request.put(path + "/onboarding", { data: { skip: true } })).toBeOK();
  for (const date of ["2026-11-02", "2026-12-12"]) {
    await expect(await page.request.post(path + "/expenses", {
      data: { category: "fuel", amountKopecks: 300000, liters: 40, date },
    })).toBeOK();
  }
  await page.goto("/");
  await page.locator("#tab-expenses").click();
  await expect(page.locator(".mobile-month-total strong")).toBeVisible();
});

test("month changes announce pending transactions and window a dense day", async ({ page }) => {
  test.skip(page.viewportSize()!.width >= 768, "Compact ledger only");
  await expect(page.locator(".spend-day").first()).toBeVisible();
  let resume!: () => void;
  const waiting = new Promise<void>(resolve => { resume = resolve; });
  await page.route(/\/expenses\?.*month=2026-11/, async route => {
    const response = await route.fetch();
    const { items } = await response.json();
    await waiting;
    await route.fulfill({ response, json: {
      items: Array.from({ length: 125 }, (_, i) => ({ ...items[0], id: i + 1, comment: "Entry " + (i + 1) })),
    } });
  });
  await page.locator(".expense-month").selectOption("2026-11");
  const status = page.locator(".spend").getByRole("status").filter({ hasText: "Загружаем операции" });
  try {
    await expect(status).toBeVisible();
    await expect(page.locator(".spend-day")).toHaveCount(0);
  } finally {
    resume();
  }
  const rows = page.locator(".spend-day button");
  await expect(rows.first()).toContainText("Entry 1");
  await expect(status).toHaveCount(0);
  expect(await rows.count()).toBeLessThan(50);
  await expect.poll(async () => {
    await page.locator("#garage-content").evaluate(el => { el.scrollTop = el.scrollHeight; });
    return rows.last().textContent();
  }).toContain("Entry 125");
});

test("expense tools compare the selected month and return to the active report row", async ({ page }) => {
  const picker = page.locator(".expense-month");
  await picker.focus();
  await picker.selectOption("2026-11");
  await expect(page.locator(".mobile-month-total strong")).toBeVisible();
  await expect(picker).toBeFocused();
  const reports = page.locator(".expense-report");
  if (page.viewportSize()!.width < 768) await page.locator("[data-show-report]").click();
  else {
    const trend = (await page.locator(".m-chart").boundingBox())!;
    expect((await reports.boundingBox())!.y).toBeLessThan(trend.y);
    expect((await page.locator(".money-metrics").boundingBox())!.y).toBeLessThan(trend.y);
  }
  const open = reports.getByRole("button", { name: "Аналитика и выписки" });
  await open.press("Enter");
  const tools = page.getByRole("dialog", { name: "Аналитика и выписки" });
  const compare = tools.getByRole("button", { name: /Сравнение периодов/ });
  await compare.click();
  await expect(page.getByRole("dialog", { name: /Сравнение периодов/ })).toContainText("1 ноя – 30 ноя");
  await expect(page.locator(".expenses-compare-filters select").first()).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(compare).toBeFocused();
  const ownership = tools.getByRole("button", { name: /Стоимость владения/ });
  await ownership.click();
  await page.getByRole("dialog", { name: /Стоимость владения/ }).getByRole("button", { name: "Назад", exact: true }).click();
  await expect(ownership).toBeFocused();
  await tools.getByRole("button", { name: "Продиктовать несколько расходов" }).click();
  await expect(page.getByRole("dialog", { name: "Голосовые расходы" })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(reports.getByRole("button", { name: /Карточка итогов.*Ноябрь 2026/ })).toBeVisible();
  for (const format of ["csv", "xlsx"]) {
    const file = page.waitForEvent("download");
    await reports.getByRole("button", { name: format === "csv" ? /Скачать все расходы в CSV/ : /Скачать все расходы в Excel/ }).click();
    const download = await file;
    expect(download.suggestedFilename()).toMatch(new RegExp("expenses-.*\\." + format + "$"));
    expect(await download.failure()).toBeNull();
  }
  await reports.getByRole("button", { name: /Карточка итогов/ }).click();
  await expect(page.getByRole("dialog", { name: "Итоги" })).toBeVisible();
});

test("expense chart shows whole months at enlarged text and the total fits in landscape", async ({ page }) => {
  test.skip(page.viewportSize()!.width >= 768, "Compact layout");
  await page.setViewportSize({ width: 375, height: 720 });
  await page.evaluate(() => { document.documentElement.style.fontSize = "110%"; });
  const columns = page.locator(".chart-col");
  await expect(columns).toHaveCount(7);
  await expect.poll(() => columns.evaluateAll(nodes => nodes.every(node => {
    const plot = node.parentElement!.getBoundingClientRect();
    const b = node.getBoundingClientRect();
    return b.right <= plot.left + 1 || b.left >= plot.right - 1 || (b.left >= plot.left - 1 && b.right <= plot.right + 1);
  }))).toBe(true);
  await page.setViewportSize({ width: 568, height: 320 });
  await expect(page.locator(".mobile-month-total strong")).toBeInViewport({ ratio: 0.99 });
  await page.locator(".spend-heading > button").click();
  await expect(page.locator(".spend-controls")).toBeInViewport({ ratio: 0.99 });
});
