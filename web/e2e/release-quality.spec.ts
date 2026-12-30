import AxeBuilder from "@axe-core/playwright";
import { closeProfile, expect, getActiveCar, openCompactMore, openExpense, openProfile, test } from "./garage.ts";

test("mobile garage accessibility, initial payload and foreign expense", async ({ page }) => {
  await page.route("https://telegram.org/**", route => route.abort());
  await expect(await page.request.post("/api/v1/auth/dev-login", { data: { telegramId: 718801 } })).toBeOK();
  await page.goto("/");
  const add = page.getByRole("button", { name: "Создать запись", exact: true });
  await expect(add).toBeVisible();
  const scriptBytes = await page.evaluate(() => performance.getEntriesByType("resource")
    .map(entry => entry as PerformanceResourceTiming)
    .filter(entry => entry.name.startsWith(location.origin) && new URL(entry.name).pathname.endsWith(".js"))
    .reduce((total, entry) => total + entry.decodedBodySize, 0));
  expect(scriptBytes).toBeGreaterThan(0);
  expect(scriptBytes).toBeLessThan(2 * 1024 * 1024);
  const { violations } = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag21a"]).analyze();
  expect.soft(violations.filter(v => v.impact === "critical" || v.impact === "serious")
    .map(v => [v.id, v.nodes.map(node => node.target)])).toEqual([]);
  const form = await openExpense(page);
  await openCompactMore(page);
  await form.getByText("Другая валюта", { exact: true }).click();
  await form.getByLabel("Сумма (USD)").fill("1.25");
  await form.getByLabel("RUB / USD").fill("93.5");
  await expect(form.getByRole("button", { name: /Применить.*116,88/ })).toBeEnabled();
  await form.getByLabel("RUB / USD").press("Enter");
  await expect(form.locator("#rec-amount")).toHaveValue(/116[.,]88/);
});

for (const theme of ["light", "dark"]) {
  test("webhook settings and one-time secret in " + theme, async ({ page }) => {
    await page.route("https://telegram.org/**", route => route.abort());
    await page.addInitScript(pref => localStorage.setItem("checkin_theme_pref", pref), theme);
    await expect(await page.request.post("/api/v1/auth/dev-login", { data: { telegramId: theme === "light" ? 718802 : 718803 } })).toBeOK();
    const { car } = await getActiveCar(page.request);
    await page.goto("/");
    const profile = await openProfile(page, "mcp");
    const panel = profile.getByRole("region", { name: "Отправка событий в приложения" });
    await expect(panel.getByRole("heading", { name: "Отправка событий в приложения" })).toBeVisible();
    await expect(panel.getByRole("button", { name: "Отправка событий в приложения" })).toHaveCount(0);
    const url = "https://example.org/" + "endpoint".repeat(12);
    await panel.getByLabel("HTTPS-адрес").fill(url);
    await panel.getByRole("combobox").selectOption(String(car.id));
    await expect(panel.getByRole("checkbox")).toHaveCount(5);
    await panel.getByRole("checkbox", { name: /expense.created/ }).check();
    const create = panel.getByRole("button", { name: "Подключить приложение" });
    await create.click();
    await expect(panel.getByRole("alert")).toContainText("WEBHOOK_SECRET_KEY");

    // The local server has no key. Simulate an enabled operator without sending external requests.
    const input = { url, carId: car.id, events: ["expense.created"] };
    const webhook = { ...input, id: 11, enabled: true };
    let deleted = false;
    await page.route("**/api/v1/webhooks**", async route => {
      const req = route.request();
      if (req.url().endsWith("/deliveries")) {
        await route.fulfill({ json: { items: [{ id: 1, eventType: "expense.created", status: "failed",
          lastError: "HTTP 502", createdAt: "2026-01-02T01:00:00Z" }] } });
      } else if (req.method() === "POST") {
        expect(req.postDataJSON()).toEqual(input);
        await route.fulfill({ status: 201, json: { webhook, secret: "test-signing-value".repeat(4) } });
      } else if (req.method() === "PATCH") {
        webhook.enabled = req.postDataJSON().enabled;
        await route.fulfill({ json: webhook });
      } else if (req.method() === "DELETE") {
        deleted = true;
        await route.fulfill({ status: 204 });
      } else {
        await route.fulfill({ json: { items: deleted ? [] : [webhook] } });
      }
    });
    await create.click();
    const secret = panel.getByLabel("Секрет для подписи", { exact: true });
    await expect(secret).toBeVisible();
    await profile.getByRole("button", { name: "Grok Bot", exact: true }).click();
    await expect(secret).toHaveValue("test-signing-value".repeat(4));
    await panel.getByRole("button", { name: /Копировать.*Секрет для подписи/ }).click();
    await expect(panel.getByRole("status").filter({ hasText: /Скопировано|вручную/ })).toBeVisible();
    await expect(panel.getByText(url)).toBeVisible();
    expect(await panel.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
    await panel.getByRole("button", { name: "Секрет сохранён" }).click();
    await expect(secret).toHaveCount(0);
    await closeProfile(page);
    await openProfile(page, "mcp");
    await expect(panel.getByText(url)).toBeVisible();
    await expect(secret).toHaveCount(0);
    await panel.getByRole("button", { name: "Отключить" }).click();
    await panel.getByRole("button", { name: "Включить" }).click();
    await panel.getByRole("button", { name: "Последние отправки" }).click();
    await expect(panel.getByText("Ошибка доставки")).toBeVisible();
    await expect(panel.getByText("HTTP 502")).toBeVisible();
    await panel.getByRole("button", { name: "Удалить" }).click();
    expect(deleted).toBe(false);
    expect(await panel.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
    await panel.getByRole("button", { name: "Подтвердить удаление" }).click();
    await expect(panel.getByText("Нет подключённых приложений.")).toBeVisible();
  });
}
