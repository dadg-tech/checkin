import AxeBuilder from "@axe-core/playwright";
import { expect, test } from "./garage.ts";

test("mobile garage accessibility, initial payload and foreign expense", async ({ page }) => {
  await page.route("https://telegram.org/**", route => route.abort());
  await expect(await page.request.post("/api/v1/auth/dev-login", { data: { telegramId: 718801 } })).toBeOK();
  await page.goto("/");
  const add = page.getByRole("button", { name: "Добавить расход", exact: true });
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
  await add.click();
  const form = page.getByRole("dialog", { name: "Новый расход" });
  await form.getByRole("button", { name: /робег и заметка/ }).click();
  await form.getByText("Другая валюта", { exact: true }).click();
  await form.getByLabel("Сумма (USD)").fill("1.25");
  await form.getByLabel("RUB / USD").fill("93.5");
  await expect(form.getByRole("button", { name: /Применить.*116,88/ })).toBeEnabled();
  await form.getByLabel("RUB / USD").press("Enter");
  await expect(form.locator("#expense-amount")).toHaveValue(/116[.,]88/);
});
