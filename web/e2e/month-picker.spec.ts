import type { Expense } from "../../shared/types.ts";
import { expect, getActiveCar, test } from "./garage.ts";

test("выбор месяца показывает расходы, доступен с клавиатуры и возвращает к текущему месяцу", async ({ page }) => {
  await page.clock.setFixedTime(new Date("2025-03-15T12:00:00Z"));
  await page.route("https://telegram.org/**", (route) => route.abort());
  await expect(await page.request.post("/api/v1/auth/dev-login", { data: { telegramId: 805071 } })).toBeOK();
  const { path } = await getActiveCar(page.request);
  const result = await page.request.post(`${path}/expenses`, {
    data: { category: "wash", amountKopecks: 70000, date: "2024-09-03", comment: "Осенняя мойка" },
  });
  await expect(result).toBeOK();
  const expense: Expense = await result.json();

  try {
    await page.goto("/");
    await page.getByRole("tab", { name: "Расходы" }).click();
    const picker = page.getByRole("group", { name: "Выбор месяца" });
    const current = picker.getByRole("button", { name: "Март 2025" });
    await current.press("Enter");
    const calendar = page.getByRole("dialog", { name: "Выбрать месяц" });
    const march = calendar.getByRole("button", { name: "Март 2025" });
    await expect(march).toBeFocused();
    await expect(march).toHaveAttribute("aria-current", "date");
    await expect(march).toHaveAttribute("aria-pressed", "true");
    await expect(calendar.getByRole("button", { name: "Апрель 2025" })).toBeDisabled();
    await expect(calendar.getByRole("button", { name: "Следующий год" })).toBeDisabled();
    await page.keyboard.press("ArrowLeft");
    await expect(calendar.getByRole("button", { name: "Февраль 2025" })).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(calendar).toBeHidden();
    await expect(current).toBeFocused();

    await current.click();
    await calendar.getByRole("button", { name: "Предыдущий год" }).click();
    const september = calendar.getByRole("button", { name: "Сентябрь 2024, есть расходы" });
    await expect(september).toBeInViewport({ ratio: 1 });
    await expect(calendar.getByRole("button", { name: "Август 2024" })).toBeEnabled();
    expect(await calendar.evaluate((el) => el.scrollWidth - el.clientWidth)).toBe(0);
    await september.click();
    await expect(picker).toContainText("Сентябрь 2024");
    await expect(page.getByText(/Осенняя мойка/)).toBeVisible();

    await page.getByRole("tab", { name: "Расходы", exact: true }).click();
    await page.getByRole("button", { name: "Аналитика", exact: true }).click();
    await picker.getByRole("button", { name: "Сентябрь 2024" }).click();
    await expect(september).toHaveAttribute("aria-pressed", "true");
    await calendar.getByRole("button", { name: "Этот месяц" }).click();
    await expect(calendar).toBeHidden();
    await expect(current).toBeFocused();
    await expect(picker.getByRole("button", { name: "Следующий месяц" })).toBeDisabled();
  } finally {
    await page.request.delete(`${path}/expenses/${expense.id}`);
  }
});
