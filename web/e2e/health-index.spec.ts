import { expect, getActiveCar, test } from "./garage.ts";

test("индекс пересчитывается после изменения проблемы и ведёт к исходной записи", async ({ page }) => {
  await page.route("https://telegram.org/**", route => route.abort());
  await expect(await page.request.post("/api/v1/auth/dev-login", { data: { telegramId: 743220113 } })).toBeOK();
  const { path } = await getActiveCar(page.request);
  await expect(await page.request.post(`${path}/issues`, {
    data: { title: "Стук спереди", severity: "high" },
  })).toBeOK();
  await page.goto("/");
  await page.getByRole("tab", { name: "Авто", exact: true }).click();
  await expect(page.getByText("Для индекса здоровья нужен план ТО.")).toBeVisible();

  await expect(await page.request.post(`${path}/maintenance`, {
    data: { kind: "service", title: "Замена масла", dueDate: "2020-01-01" },
  })).toBeOK();
  await page.goto("/");
  await page.getByRole("tab", { name: "Авто", exact: true }).click();
  const index = page.getByRole("region", { name: "Индекс здоровья" });
  const button = index.getByRole("button", { name: /Индекс здоровья/ });
  await expect(button).toContainText("45 из 100");
  await button.press("Enter");
  await expect(button).toHaveAttribute("aria-expanded", "true");
  await expect(index).toContainText("−35");
  await expect(index).toContainText("−20");
  expect(await index.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);

  await index.getByRole("button", { name: /Стук спереди/ }).click();
  const issue = page.getByRole("dialog", { name: "Проблема", exact: true });
  await issue.getByLabel("Важность").selectOption("low");
  await issue.getByRole("button", { name: "Сохранить" }).click();
  await expect(issue).toBeHidden();
  await expect(button).toContainText("75 из 100");
  await index.getByRole("button", { name: /Замена масла/ }).click();
  await expect(page.getByRole("dialog", { name: "Дело", exact: true })).toBeVisible();
});
