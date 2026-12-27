import { expect, getActiveCar, test } from "./garage.ts";

test("saved estimate resumes its purchase and generates only after consent", async ({ page }) => {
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
  const quote = { priceId: "catalog-offer", priceKopecks: 19900, sandbox: false };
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
      return route.fulfill({ json: { status, ...quote, report: status === "ready" ? report : undefined,
        checkoutUrl: status === "pending" ? "https://example.invalid/checkout" : undefined } });
    }
    const body = request.postDataJSON();
    expect(body).toEqual({ estimateId: id, consent: true, ...(actions.length < 2
      ? { action: "checkout", ...quote } : { action: "generate" }) });
    actions.push(body.action);
    if (actions.length === 3) return route.fulfill({ status: 503, json: { code: "ai_unavailable" } });
    status = actions.length === 1 ? "pending" : actions.length === 2 ? "succeeded" : "ready";
    return route.fulfill({ json: { status, ...quote, provider: "review.example", report: status === "ready" ? report : undefined } });
  });
  const dialog = page.getByRole("dialog", { name: "Проверка сметы", exact: true });
  const link = "/?car=" + path.split("/").at(-1) + "&action=estimate";
  const open = async () => {
    await page.goto(link);
    await dialog.getByLabel("Сохранённые сметы").selectOption({ value: String(id) });
  };
  await open();
  const questions = dialog.getByRole("region", { name: "Вопросы мастеру" });
  await questions.getByRole("checkbox").first().check();
  await expect(questions).toContainText("Обсудили 1 из");
  const checkout = dialog.getByRole("button", { name: /Оплатить разбор · 199\s₽/ });
  await expect(checkout).toBeVisible();
  await expect(dialog.getByText(/Тестовая оплата/)).toHaveCount(0);
  await checkout.click();
  await expect(dialog.getByText(/Ждём подтверждения/)).toBeVisible();
  await page.goto(link);
  await dialog.getByRole("button", { name: "Вернуться к разбору сметы №" + id }).click();
  await expect(dialog.getByRole("button", { name: /Продолжить оплату · 199\s₽/ })).toBeVisible();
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
  await page.goto(link + "&estimateId=" + id);
  await expect(dialog.getByLabel("Сохранённые сметы")).toHaveValue(String(id));
  await expect(dialog.getByText(report.summary)).toBeVisible();
  await expect(page).not.toHaveURL(/estimateId=/);
  await dialog.getByLabel("Строки сметы").fill("Другие работы 1000");
  await expect(dialog.getByText(report.summary)).toHaveCount(0);
  expect(actions).toEqual(["checkout", "checkout", "generate", "generate"]);
  expect(events.filter(event => event === "estimate_checkout_started")).toHaveLength(1);
  expect(events.filter(event => event === "estimate_purchase_confirmed")).toHaveLength(1);
  expect(events).toContain("estimate_paid_report_shown");
});

test("checkout requires a complete quote and disables payment after a refund", async ({ page }) => {
  await page.route("https://telegram.org/**", route => route.abort());
  const telegramId = 783840000 + page.viewportSize()!.width;
  await expect(await page.request.post("/api/v1/auth/dev-login", { data: { telegramId } })).toBeOK();
  const { path } = await getActiveCar(page.request);
  await expect(await page.request.put(path + "/onboarding", { data: { name: "BMW 320Li", odometerKm: 65000 } })).toBeOK();
  const saved = await page.request.post(path + "/estimates", {
    headers: { "Idempotency-Key": crypto.randomUUID() }, data: { text: "Фильтр 500" },
  });
  await expect(saved).toBeOK();
  const { id } = await saved.json();
  const link = "/?car=" + path.split("/").at(-1) + "&action=estimate";
  let valid = false;
  await page.route("**" + path + "/estimates/review**", route => {
    if (route.request().method() === "POST") {
      expect(route.request().postDataJSON()).toEqual({ estimateId: id, action: "checkout", consent: true, priceKopecks: 34900, priceId: "updated", sandbox: true });
      return route.fulfill({ json: { status: "refunded" } });
    }
    return route.fulfill({ json: { status: "available", priceKopecks: 34900, priceId: valid ? "updated" : undefined, sandbox: true } });
  });
  const dialog = page.getByRole("dialog", { name: "Проверка сметы", exact: true });
  await page.goto(link);
  await dialog.getByLabel("Сохранённые сметы").selectOption({ value: String(id) });
  await expect(dialog.getByText(/Тестовая оплата/)).toBeVisible();
  const checkout = dialog.getByRole("button", { name: /Оплатить разбор/ });
  await expect(checkout).toHaveCount(0);
  valid = true;
  await dialog.getByRole("button", { name: "Проверить статус оплаты" }).click();
  await expect(checkout).toContainText(/349\s₽/);
  await checkout.click();
  await expect(dialog.getByText(/Деньги возвращены/)).toBeVisible();
  await expect(checkout).toHaveCount(0);
  await page.route("**" + path + "/assistant", route => route.fulfill({ json: { available: true, estimateAuditAvailable: true } }));
  await page.goto(link);
  await dialog.getByLabel("Сохранённые сметы").selectOption({ value: String(id) });
  await expect(dialog.getByRole("button", { name: /Аудит сметы через ИИ/ })).toBeVisible();
  await expect(checkout).toHaveCount(0);
});
