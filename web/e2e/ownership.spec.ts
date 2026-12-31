import { expect, getActiveCar, openAnalytics, openCarTab, openQuickActions, test } from "./garage.ts";
import { todayIso } from "../src/lib/date.ts";

test("прогноз и помощник показывают один план, проверка сметы сохраняет черновик", async ({ page }) => {
  await page.route("https://telegram.org/**", route => route.abort());
  const telegramId = 783610000 + page.viewportSize()!.width;
  await expect(await page.request.post("/api/v1/auth/dev-login", { data: { telegramId } })).toBeOK();
  const { path } = await getActiveCar(page.request);
  await expect(await page.request.put(path + "/onboarding", { data: { name: "BMW 320Li", odometerKm: 65000 } })).toBeOK();
  const maintenance = await page.request.post(path + "/maintenance", { data: {
    title: "Замена масла", kind: "service", intervalMonths: 4, dueDate: todayIso(new Date(Date.now() + 86_400_000)), expectedAmountKopecks: 900000,
  } });
  await expect(maintenance).toBeOK();
  const { id: maintenanceItemId } = await maintenance.json();
  const sent: unknown[] = [];
  await page.route("**" + path + "/assistant", async route => {
    if (route.request().method() === "GET") return route.fulfill({ json: { available: true, provider: "ai.example" } });
    sent.push(route.request().postDataJSON());
    return route.fulfill({ json: { answer: "Уточните стоимость фильтра." } });
  });
  await page.addInitScript(() => {
    localStorage.setItem("checkin.quick-controls.v1", JSON.stringify(["camera", "wash", "parking", "fuel", "receipt"]));
  });
  await page.goto("/");
  const forecast = page.getByRole("button", { name: /Прогноз расходов/ });
  await expect(forecast).toHaveCount(0);
  await openAnalytics(page);
  const opener = page.getByRole("button", { name: /^(Аналитика и выписки|Analytics & statements)$/ });
  const showReport = page.locator("[data-show-report]");
  await expect(opener.or(showReport).first()).toBeVisible();
  if (!await opener.isVisible() && await showReport.isVisible()) {
    await showReport.click();
  }
  await opener.click();
  await page.getByRole("button", { name: /Прогноз (расходов|обслуживания)/ }).click();
  const dialog = page.getByRole("dialog");
  await expect(dialog).toContainText(/Средний резерв в месяц — 3\s000\s₽/);
  await dialog.getByText("Бюджет расходов").click();
  const running = dialog.getByLabel(/Расходы на поездки за месяц/);
  await running.fill("5000");
  await expect(dialog).toContainText(/Откладывать в месяц 8\s000\s₽/);
  await dialog.getByRole("button", { name: "12 мес." }).click();
  await expect(dialog).toContainText(/27\s000\s₽/);
  await expect(dialog.getByText(/Замена масла/)).toHaveCount(3);
  await expect(dialog).toContainText(/87\s000\s₽/);
  await expect(dialog).toContainText(/Откладывать в месяц 7\s250\s₽/);
  await running.fill("0");
  await expect(dialog).toContainText(/Откладывать в месяц 2\s250\s₽/);
  await dialog.getByRole("button", { name: "Закрыть" }).click();
  await openCarTab(page);
  await page.getByRole("button", { name: "Спросить о моей BMW" }).click();
  await expect(dialog.getByRole("button", { name: /Замена масла/ })).toBeVisible();
  await dialog.getByLabel("Вопрос о машине").fill("Сколько отложить на 3 месяца?");
  await dialog.getByRole("button", { name: "Спросить", exact: true }).click();
  await expect(dialog).toContainText(/Резерв в месяц — 3\s000\s₽/);
  await dialog.getByRole("button", { name: "Проверить смету" }).click();
  const draft = "Замена масла 1800\nЗамена масла 2000\nИтого 4000";
  await dialog.getByLabel("Строки сметы").fill(draft);
  await dialog.getByRole("button", { name: "Проверить смету" }).click();
  await expect(dialog.getByText(/Проверьте повтор со строкой 1/)).toBeVisible();
  await dialog.getByRole("button", { name: "Обсудить с помощником" }).click();
  await expect(dialog).toContainText(/Разница 200\s₽/);
  await dialog.getByRole("button", { name: "Обсудить с ИИ" }).click();
  await expect(dialog).toContainText("ai.example");
  await dialog.getByLabel("Данные для ответа").fill("В смете две похожие работы");
  expect(sent).toHaveLength(0);
  await dialog.getByRole("button", { name: "Отправить в ИИ" }).click();
  await expect(dialog).toContainText("Уточните стоимость фильтра.");
  expect(sent).toEqual([{ consent: true, question: "Что уточнить по смете?", facts: "В смете две похожие работы" }]);
  await dialog.getByRole("button", { name: "Открыть смету" }).click();
  await expect(dialog.getByLabel("Строки сметы")).toHaveValue(draft);
  await page.keyboard.press("Escape");
  await (await openQuickActions(page)).getByRole("button", { name: "Чек / Наряд", exact: true }).click();
  await page.getByRole("button", { name: "Проверить смету СТО" }).click();
  await expect(dialog.getByLabel("Строки сметы")).toHaveValue("");
  const agreed = "Замена масла 9 500";
  await dialog.getByLabel("Строки сметы").fill(agreed);
  await dialog.getByRole("button", { name: "Проверить смету", exact: true }).click();
  await dialog.getByLabel("Дело ТО или проблема").selectOption({ label: "Замена масла" });
  await dialog.getByRole("button", { name: "Провести визит" }).click();
  await expect(dialog).toContainText(/Согласовано\s*9\s500\s₽/);
  await expect(dialog.getByLabel("Сумма платежа, ₽")).toHaveValue("");
  const estimates = await page.request.get(path + "/estimates");
  await expect(estimates).toBeOK();
  expect((await estimates.json()).items).toEqual([
    expect.objectContaining({ text: agreed, maintenanceItemId, expenseId: null }),
  ]);
});
