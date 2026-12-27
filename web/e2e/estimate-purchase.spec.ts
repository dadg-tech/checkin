import { expect, getActiveCar, test } from "./garage.ts";

test("saved estimate resumes its test purchase and generates only after consent", async ({ page }) => {
  await page.route("https://telegram.org/**", route => route.abort());
  const telegramId = 783830000 + page.viewportSize()!.width;
  await expect(await page.request.post("/api/v1/auth/dev-login", { data: { telegramId } })).toBeOK();
  const { path } = await getActiveCar(page.request);
  await expect(await page.request.put(path + "/onboarding", { data: { name: "BMW 320Li", odometerKm: 65000 } })).toBeOK();
  const saved = await page.request.post(path + "/estimates", {
    headers: { "Idempotency-Key": crypto.randomUUID() },
    data: { text: "Фильтр 2 × 500 = 950\nФильтр 500\nИтого 1500" },
  });
  await expect(saved).toBeOK();
  const { id } = await saved.json();
  const actions: string[] = [];
  const events: string[] = [];
  page.on("request", request => {
    if (request.url().endsWith(path + "/analytics/events") && request.method() === "POST") {
      events.push(request.postDataJSON().event);
    }
  });
  const report = { summary: "Проверьте скидку на фильтр", duplicates: [], priceAndScopeFlags: [], questionsForMaster: ["Как рассчитана скидка?"] };
  let status = "available";
  await page.route("**" + path + "/estimates/review**", route => {
    const request = route.request();
    if (request.method() === "GET") {
      expect(new URL(request.url()).searchParams.get("estimateId")).toBe(String(id));
      return route.fulfill({ json: { status, priceKopecks: 19900, report: status === "ready" ? report : undefined,
        checkoutUrl: status === "pending" ? "https://example.invalid/checkout" : undefined } });
    }
    const body = request.postDataJSON();
    expect(body).toEqual({ estimateId: id, action: actions.length < 2 ? "checkout" : "generate", consent: true });
    actions.push(body.action);
    if (actions.length === 3) return route.fulfill({ status: 503, json: { code: "ai_unavailable" } });
    status = actions.length === 1 ? "pending" : actions.length === 2 ? "succeeded" : "ready";
    return route.fulfill({ json: { status, priceKopecks: 19900, provider: "review.example", report: status === "ready" ? report : undefined } });
  });
  const dialog = page.getByRole("dialog", { name: "Проверка сметы", exact: true });
  const open = async () => {
    await page.goto("/?car=" + path.split("/").at(-1) + "&action=estimate");
    await dialog.getByLabel("Сохранённые сметы").selectOption({ index: 1 });
  };
  await open();
  const questions = dialog.getByRole("region", { name: "Вопросы мастеру" });
  await questions.getByRole("checkbox").first().check();
  await expect(questions).toContainText("Обсудили 1 из");
  const checkout = dialog.getByRole("button", { name: /Тестовая оплата · 199\s₽/ });
  await expect(checkout).toBeVisible();
  await checkout.click();
  await expect(dialog.getByText(/Ждём подтверждения/)).toBeVisible();
  await open();
  await dialog.getByRole("button", { name: "Проверить статус оплаты" }).click();
  const send = dialog.getByRole("button", { name: "Отправить смету в ИИ" });
  await expect(send).toBeDisabled();
  await expect(dialog.getByText(/review.example/)).toBeVisible();
  expect(actions).toEqual(["checkout", "checkout"]);
  await dialog.getByLabel(/Согласен на передачу сметы/).check();
  await send.click();
  await expect(dialog.getByRole("alert")).toBeVisible();
  await send.click();
  await expect(dialog.getByText(report.summary)).toBeVisible();
  await open();
  await expect(dialog.getByText(report.summary)).toBeVisible();
  await dialog.getByLabel("Строки сметы").fill("Другие работы 1000");
  await expect(dialog.getByText(report.summary)).toHaveCount(0);
  expect(actions).toEqual(["checkout", "checkout", "generate", "generate"]);
  expect(events.filter(event => event === "estimate_checkout_started")).toHaveLength(1);
  expect(events.filter(event => event === "estimate_purchase_confirmed")).toHaveLength(1);
  expect(events).toContain("estimate_paid_report_shown");
});
