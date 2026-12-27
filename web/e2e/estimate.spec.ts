import { expect, getActiveCar, openQuickActions, test } from "./garage.ts";
import { todayIso } from "../src/lib/date.ts";

test("estimate lines and discussed questions recover in the originating tab", async ({ page }) => {
  await page.route("https://telegram.org/**", route => route.abort());
  const telegramId = 783870000 + page.viewportSize()!.width;
  await expect(await page.request.post("/api/v1/auth/dev-login", { data: { telegramId } })).toBeOK();
  const { path } = await getActiveCar(page.request);
  await expect(await page.request.put(path + "/onboarding", { data: { name: "BMW 320Li", odometerKm: 65000 } })).toBeOK();
  const open = async () => {
    await page.goto("/?action=estimate");
    return page.getByRole("dialog", { name: "Проверка сметы", exact: true });
  };
  let dialog = await open();
  const text = "Фильтр 1400\nФильтр 1400\nИтого 2900";
  await dialog.getByLabel("Строки сметы").fill(text);
  await dialog.getByRole("button", { name: "Проверить смету", exact: true }).click();
  await dialog.getByRole("checkbox", { name: /Что объясняет разницу/ }).check();
  dialog = await open();
  await expect(dialog.getByLabel("Строки сметы")).toHaveValue(text);
  await expect(dialog.getByRole("checkbox", { name: /Что объясняет разницу/ })).toBeChecked();
  await expect(dialog.getByText(/Источник: введённые строки/)).toBeVisible();
});

test("a cold account change removes the departed account's workshop drafts", async ({ page }) => {
  await page.route("https://telegram.org/**", route => route.abort());
  const telegramId = 783890000 + page.viewportSize()!.width;
  await expect(await page.request.post("/api/v1/auth/dev-login", { data: { telegramId } })).toBeOK();
  const { path } = await getActiveCar(page.request);
  await expect(await page.request.put(path + "/onboarding", { data: { name: "BMW 320Li", odometerKm: 65000 } })).toBeOK();
  await page.goto("/?action=estimate");
  const dialog = page.getByRole("dialog", { name: "Проверка сметы", exact: true });
  await dialog.getByLabel("Строки сметы").fill("Приватная смета 1900");
  const drafts = () => page.evaluate(() => Object.keys(sessionStorage).filter(key => key.startsWith("checkin:workshop-draft:")));
  await expect.poll(drafts).toHaveLength(1);
  await expect(await page.request.post("/api/v1/auth/dev-login", { data: { telegramId: telegramId + 10000 } })).toBeOK();
  await page.reload();
  await expect.poll(drafts).toHaveLength(0);
});

test("согласованная смета из PDF сохраняется к проблеме один раз без расхода и работ", async ({ page }) => {
  await page.route("https://telegram.org/**", route => route.abort());
  const telegramId = 783800000 + page.viewportSize()!.width;
  await expect(await page.request.post("/api/v1/auth/dev-login", { data: { telegramId } })).toBeOK();
  const { path } = await getActiveCar(page.request);
  await expect(await page.request.put(path + "/onboarding", { data: { name: "BMW 320Li", odometerKm: 65000 } })).toBeOK();
  const issue = await page.request.post(path + "/issues", { data: { title: "Утечка масла" } });
  await expect(issue).toBeOK();
  const { id } = await issue.json();
  const journal = async () => {
    const expenses = await page.request.get(path + "/expenses?month=" + todayIso().slice(0, 7));
    const service = await page.request.get(path + "/service-logs");
    await expect(expenses).toBeOK();
    await expect(service).toBeOK();
    return [(await expenses.json()).items, (await service.json()).items];
  };
  const before = await journal();
  const observations: { event: string; draftId: string }[] = [];
  page.on("response", response => {
    if (response.status() !== 204 || !response.url().endsWith(path + "/analytics/events")) return;
    const body = response.request().postDataJSON();
    if (body.event.startsWith("estimate_")) observations.push(body);
  });
  await page.goto("/");
  const open = async () => {
    await (await openQuickActions(page)).getByRole("button", { name: "Чек / Наряд", exact: true }).click();
    await page.getByRole("button", { name: "Проверить смету СТО", exact: true }).click();
  };
  await open();
  const dialog = page.getByRole("dialog", { name: "Проверка сметы", exact: true });
  const lines = dialog.getByLabel("Строки сметы");
  const document = "%PDF-1.4\n1 0 obj\nstream\nBT (Замена масла 1800) Tj (Фильтр 1400) Tj (Итого 3300) Tj ET\nendstream\nendobj\n%%EOF";
  await dialog.getByLabel("Файл сметы").setInputFiles({
    name: "estimate.pdf", mimeType: "application/pdf", buffer: Buffer.from(document),
  });
  await expect(lines).toHaveValue(/Замена масла 1800\s+Фильтр 1400\s+Итого 3300/);
  const check = dialog.getByRole("button", { name: "Проверить смету", exact: true });
  await check.click();
  await expect(dialog.getByText(/Сумма в смете выше на 100\s₽/)).toBeVisible();
  const questions = dialog.getByRole("region", { name: "Вопросы мастеру" });
  await expect(questions).toContainText("Что объясняет разницу");
  await expect(questions.getByRole("button", { name: "Скопировать вопросы" })).toBeVisible();
  const corrected = (await lines.inputValue()).replace("3300", "3200");
  await lines.fill(corrected);
  await expect(dialog.getByText(/Сумма в смете выше/)).toHaveCount(0);
  await expect(questions).toHaveCount(0);
  await check.click();
  await expect(dialog.getByText("Суммы совпадают.")).toBeVisible();
  await expect(questions).toContainText("Сколько отдельно стоят работа и материалы");
  await expect(questions).not.toContainText("Что объясняет разницу");
  const target = dialog.getByLabel("Дело ТО или проблема");
  await target.selectOption({ label: "Утечка масла" });
  await page.route("**" + path + "/estimates", async route => {
    expect((await route.fetch()).status()).toBe(201);
    await route.abort("connectionreset");
  }, { times: 1 });
  const save = dialog.getByRole("button", { name: "Сохранить смету", exact: true });
  await save.click();
  await expect(dialog.getByRole("alert")).toContainText("Нет связи с сервером");
  await save.click();
  await expect(dialog.getByText(/Смета сохранена/)).toBeVisible();
  await expect.poll(() => observations.filter(item => item.event === "estimate_save_confirmed")).toHaveLength(1);
  const flow = observations.find(item => item.event === "estimate_save_confirmed")!.draftId;
  await expect.poll(() => observations.filter(item => item.draftId === flow).map(item => item.event).sort())
    .toEqual(["estimate_report_shown", "estimate_reviewed", "estimate_save_confirmed", "estimate_started"]);
  await expect.poll(() => new Set(observations.map(item => item.draftId)).size).toBe(2);
  await page.reload();
  await open();
  const saved = dialog.getByLabel("Сохранённые сметы");
  await expect(saved.locator("option")).toHaveCount(2);
  await saved.selectOption({ index: 1 });
  await expect(lines).toHaveValue(corrected);
  await expect(dialog.getByText(/Источник: введённые строки/)).toBeVisible();
  await expect(target).toHaveValue(`issue:${id}`);
  await expect(dialog.getByRole("button", { name: "Провести визит" })).toBeEnabled();
  await expect(save).toHaveCount(0);
  await dialog.getByRole("button", { name: "Очистить", exact: true }).click();
  await expect(lines).toHaveValue("");
  expect(await journal()).toEqual(before);
});

test("estimate links open the selected garage once without writing an expense", async ({ page }) => {
  await page.route("https://telegram.org/**", route => route.abort());
  const telegramId = 783810000 + page.viewportSize()!.width;
  await expect(await page.request.post("/api/v1/auth/dev-login", { data: { telegramId } })).toBeOK();
  const { path, car } = await getActiveCar(page.request);
  await expect(await page.request.put(path + "/onboarding", { data: { name: "BMW 320Li", odometerKm: 65000 } })).toBeOK();
  const expenses = () => page.request.get(path + "/expenses?month=" + todayIso().slice(0, 7)).then(r => r.json());
  const before = await expenses();
  await page.goto("/?car=" + car.id + "&action=estimate");
  const dialog = page.getByRole("dialog", { name: "Проверка сметы", exact: true });
  await expect(dialog.getByLabel("Строки сметы")).toBeVisible();
  await expect(page).not.toHaveURL(/action=estimate/);
  await page.reload();
  await expect(page.locator(".app-viewport[data-platform]")).toBeVisible();
  await expect(dialog).toHaveCount(0);
  await page.goto("/?action=forecast");
  await expect(page.getByRole("dialog", { name: "Прогноз расходов", exact: true })).toBeVisible();
  expect(await expenses()).toEqual(before);
});
