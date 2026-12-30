import { expect, test } from "./garage.ts";

test("sample quote works before login and opens a real blank review after sign-in", async ({ page }) => {
  await page.route("https://telegram.org/**", route => route.abort());
  const events: string[] = [];
  page.on("response", response => {
    if (response.status() === 204 && response.url().endsWith("/analytics/events")) {
      events.push(response.request().postDataJSON().event);
    }
  });
  await page.goto("/");
  const disclosure = page.getByText("Проверить пример сметы", { exact: true });
  const sample = page.getByText(/за что ещё 100 ₽/);
  await expect(disclosure.locator("svg")).toBeVisible();
  await disclosure.click();
  await expect(sample).toBeVisible();
  await disclosure.click();
  await expect(sample).toBeHidden();
  await disclosure.click();
  await expect(sample).toBeVisible();
  const totals = page.locator(".auth-quote-totals dd");
  await expect(totals).toHaveText(["3 200 ₽", "3 300 ₽"]);
  await page.getByRole("checkbox", { name: /утилизацию/ }).check();
  await expect(totals).toHaveText(["3 300 ₽", "3 300 ₽"]);
  await expect(page.getByText(/Смета сходится/)).toBeVisible();
  await page.getByRole("checkbox", { name: /вторую строку/ }).check();
  await expect(page.getByText(/Фильтр указан дважды/)).toBeVisible();
  await page.getByRole("button", { name: "Спланировать расходы" }).click();
  await expect(page).toHaveURL(/action=forecast/);
  await page.getByRole("button", { name: "Открыть паспорт машины" }).click();
  await expect(page).toHaveURL(/action=passport/);
  await page.getByRole("button", { name: "Проверить смету СТО" }).click();
  await expect(page).toHaveURL(/action=estimate/);
  expect(events).toHaveLength(0);
  await page.getByRole("button", { name: "Открыть демогараж" }).click();
  const report = page.getByRole("dialog", { name: "Проверка сметы", exact: true });
  await expect(report.getByLabel("Строки сметы")).toHaveValue("");
  await expect.poll(() => events.filter(event => event.startsWith("login_goal_"))).toEqual(["login_goal_estimate"]);
  await expect(page).not.toHaveURL(/action=estimate/);
});
