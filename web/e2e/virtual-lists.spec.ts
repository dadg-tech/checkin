import { expect, getActiveCar, test } from "./garage.ts";

test("long journals retain selection across windows and history reaches its oldest entry", async ({ page }) => {
  const width = page.viewportSize()!.width;
  test.skip(width >= 768, "Compact journal");
  await page.route("https://telegram.org/**", route => route.abort());
  await page.clock.setFixedTime(new Date("2026-12-29T12:00:00Z"));
  await expect(await page.request.post("/api/v1/auth/dev-login", { data: { telegramId: 783910000 + width } })).toBeOK();
  const { path } = await getActiveCar(page.request);
  for (let index = 0; index < 64; index++) {
    await expect(await page.request.post(path + "/expenses", { data: {
      amountKopecks: 10000, category: "parking", date: index ? "2026-12-15" : "2026-12-01", comment: `Парковка №${index}`,
    } })).toBeOK();
  }
  await page.goto("/");
  await page.locator("#tab-expenses").click();
  await page.locator(".mobile-journal-link").click();
  await expect(page.locator("[data-journal-count]")).toContainText("64");
  await page.locator("[data-journal-select]").click();
  const rows = page.locator(".journal-item .op-row");
  await rows.first().click();
  await expect(rows.first()).toHaveAttribute("aria-pressed", "true");
  expect(await rows.count()).toBeLessThan(64);
  const scroll = page.locator(".mobile-scroll");
  await scroll.evaluate(el => { el.scrollTop = el.scrollHeight; });
  await expect(rows.last()).toContainText("Парковка №0");
  await expect(rows.last()).toBeInViewport();
  await scroll.evaluate(el => { el.scrollTop = 0; });
  await expect(rows.first()).toHaveAttribute("aria-pressed", "true");
  await page.locator(".journal-selection-done").click();
  await page.getByRole("button", { name: "Инструменты журнала" }).click();
  await page.getByRole("button", { name: "История автомобиля" }).click();
  await page.getByRole("button", { name: "Показать ещё" }).click();
  const history = page.locator(".history-entry");
  await expect(history.first()).toHaveAttribute("aria-setsize", "64");
  expect(await history.count()).toBeLessThan(64);
  await scroll.evaluate(el => { el.scrollTop = el.scrollHeight; });
  await expect(history.last()).toHaveAttribute("aria-posinset", "64");
  await expect(history.last()).toContainText("Парковка №0");
});
