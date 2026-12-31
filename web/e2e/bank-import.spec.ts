import type { Page } from "@playwright/test";
import type { BankHistory, BankItem, Expense } from "../../shared/types.ts";
import { expect, getActiveCar, openAnalytics, test } from "./garage.ts";

async function login(page: Page, telegramId: number) {
  await page.route("https://telegram.org/**", (route) => route.abort());
  await expect(await page.request.post("/api/v1/auth/dev-login", { data: { telegramId } })).toBeOK();
  return getActiveCar(page.request);
}

async function openBankReports(page: Page) {
  await openAnalytics(page);
  const summary = page.getByText("Отчёты и импорт", { exact: true });
  if (await summary.locator("..").getAttribute("open") === null) await summary.click();
  return page.getByRole("button", { name: "Загрузить выписку из банка" });
}

const csv = {
  name: "операции.csv",
  mimeType: "text/csv",
  buffer: Buffer.from(`Дата операции;Номер карты;Статус;Сумма операции;Валюта операции;Категория;MCC;Описание
06.04.2026 09:47:00;*7685;OK;-2850,50;RUB;АЗС;5541;TATNEFT
05.04.2026 12:35:00;*7685;OK;-90;RUB;Парковки;7523;MOSPARKING
05.04.2026 19:35:00;*7685;OK;-90;RUB;Парковки;7523;MOSPARKING
05.04.2026 20:10:00;*7685;OK;-450;RUB;Продукты;5411;Личная покупка
04.04.2026 12:00:00;*7685;OK;-1050;RUB;Переводы;;Перевод СБП
04.04.2026 11:00:00;*7685;OK;30;RUB;Возврат;7542;Другая мойка
31.03.2026 09:30:00;*7685;OK;-1300;RUB;ТО;7538;FIT SERVICE`),
};

test("invalid notification stays editable in English and cancellation returns to Journal tools", async ({ page, context }) => {
  await page.addInitScript(() => localStorage.setItem("checkin.language", "en"));
  await login(page, 743551000 + page.viewportSize()!.width);
  await page.goto("/");
  await page.getByRole("tab", { name: "Expenses", exact: true }).click();
  await page.getByRole("button", { name: /Journal of transactions$/ }).click();
  const tools = page.getByRole("button", { name: "Journal tools" });
  const open = async () => {
    await tools.click();
    await page.getByRole("button", { name: "Bank statement reconciliation" }).click();
  };
  await open();
  const notice = page.getByLabel("Purchase notification");
  const read = page.getByRole("button", { name: "Read notification" });
  await notice.fill("park 400");
  await context.setOffline(true);
  await page.evaluate(() => window.dispatchEvent(new Event("offline")));
  await expect(page.getByRole("button", { name: "Choose statement" })).toBeDisabled();
  await expect(read).toBeDisabled();
  await expect(page.getByText("Connect to the internet to reconcile a bank statement.")).toBeVisible();
  await context.setOffline(false);
  await page.evaluate(() => window.dispatchEvent(new Event("online")));
  await expect(notice).toHaveValue("park 400");
  for (let attempt = 0; attempt < 2; attempt++) {
    await read.click();
    await expect(notice).toBeFocused();
    await expect(notice).toHaveValue("park 400");
    await expect(notice).toHaveAccessibleDescription(/merchant and amount in rubles/);
  }
  await page.keyboard.press("Escape");
  await expect(tools).toBeFocused();
  await open();
  await expect(notice).toHaveValue("");
  await notice.fill("Payment 400 RUB Shell");
  await read.click();
  await expect(page.getByRole("dialog", { name: "Reconciliation" })).toBeVisible();
  await page.getByRole("button", { name: "Back", exact: true }).click();
  await expect(notice).toHaveValue("");
});

test("сверка Т-Банка сохраняет только выбранный месяц и чек, повтор и отмена безопасны", async ({ page }) => {
  const { path } = await login(page, 991271);
  const response = await page.request.post(`${path}/expenses`, {
    data: { date: "2026-04-06", amountKopecks: 285050, category: "fuel", liters: 42, comment: "Мой чек" },
  });
  await expect(response).toBeOK();
  const receipt: Expense = await response.json();
  const body: string[] = [];
  const keys: string[] = [];
  await page.route("**/bank-imports", async (route) => {
    const req = route.request();
    if (req.method() !== "POST") return route.continue();
    body.push(req.postData()!);
    keys.push(req.headers()["idempotency-key"]!);
    if (body.length === 1) {
      await expect(await route.fetch()).toBeOK();
      await route.fulfill({ status: 500, body: "" });
    } else if (body.length === 2) {
      await route.abort();
    } else await route.continue();
  });
  await page.goto("/");
  const open = await openBankReports(page);
  await open.press("Enter");
  const dialog = page.getByRole("dialog");
  const load = () => dialog.getByLabel("Выписка банка").setInputFiles(csv);
  await load();
  const confirmMonth = dialog.getByRole("checkbox", { name: /Отметить месяц сверенным/ });
  await expect(confirmMonth).toHaveCount(0);
  await dialog.getByLabel("Период импорта").selectOption("2026-04");
  await expect(dialog.getByText("Остальные покупки · 1")).toBeHidden();
  await dialog.getByText("Все операции", { exact: true }).click();
  await expect(dialog.getByText("Возвраты · 1")).toBeVisible();
  await expect(dialog.getByText("Остальные покупки · 1")).toBeVisible();
  await expect(dialog.getByText(/В журнале .*Мой чек/)).toBeVisible();
  await expect(dialog.getByRole("checkbox", { name: "Татнефть" })).not.toBeChecked();
  await confirmMonth.check();
  await dialog.getByRole("checkbox", { name: "Татнефть" }).check();
  await expect(confirmMonth).not.toBeChecked();
  await expect(dialog.getByLabel("Действие при совпадении")).toHaveValue("link");
  const parking = dialog.getByRole("button", { name: "Парковка · 2" });
  await expect(parking).toBeVisible();
  expect((await parking.boundingBox())!.height).toBeGreaterThanOrEqual(44);
  await parking.click();
  await expect(dialog.getByRole("button", { name: "Связать с журналом" })).toBeVisible();
  await parking.click();
  expect(await dialog.locator(".sheet-body").evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
  expect(body).toHaveLength(0);
  await dialog.getByLabel("Пробег, км (необязательно)", { exact: true }).first().fill("84000");
  await confirmMonth.check();
  await dialog.getByRole("button", { name: /Добавить 180\s₽/ }).click();
  const retry = dialog.getByRole("button", { name: "Повторить сохранение" });
  await expect(retry).toBeEnabled();
  await expect(confirmMonth).toBeDisabled();
  await retry.click();
  await retry.click();
  await dialog.getByRole("button", { name: "К расходам" }).click();
  expect(keys[0]).toBeTruthy();
  expect(keys).toEqual([keys[0], keys[0], keys[0]]);
  expect(body).toEqual([body[0], body[0], body[0]]);
  expect(body[0]).not.toMatch(/Личная покупка|FIT SERVICE|\*7685|Возврат|СБП|Мой чек/);
  const items: BankItem[] = JSON.parse(body[0]!).items;
  expect(JSON.parse(body[0]!).reconciliation).toMatchObject({ month: "2026-04", revision: expect.any(Number) });
  expect(items).toHaveLength(3);
  expect(items.filter(item => item.odometerKm === 84000)).toHaveLength(1);
  expect(items.find((i) => i.category === "fuel")?.linkExpenseId).toBe(receipt.id);
  await openAnalytics(page);
  await expect(page.getByRole("region", { name: "Итог за месяц" })).toContainText(/3\s030,50\s₽/);
  const badge = page.getByRole("region", { name: "Итог за месяц" }).getByText(/Сверено по выписке от/);
  await expect(badge).toBeVisible();
  await (await openBankReports(page)).click();
  await load();
  await expect(dialog.getByText("Уже учтены · 3")).toBeHidden();
  await dialog.getByText("Все операции", { exact: true }).click();
  await expect(dialog.getByText("Уже учтены · 3")).toBeVisible();
  await dialog.getByRole("button", { name: "Назад" }).click();
  await dialog.getByRole("button", { name: "Отменить последнюю загрузку" }).click();
  await dialog.getByRole("button", { name: "Отменить загрузку", exact: true }).click();
  await expect(dialog.getByRole("status")).toContainText("Загрузка отменена");
  await dialog.getByRole("button", { name: "К расходам" }).click();
  await openAnalytics(page);
  await expect(badge).toHaveCount(0);
  const history: BankHistory = await (await page.request.get(`${path}/bank-imports?from=2026-03-01&to=2026-04-30`)).json();
  expect(history.entries).toHaveLength(1);
  expect(history.entries[0]?.fingerprint).toBeUndefined();
  expect(await (await page.request.get(`${path}/expenses/${receipt.id}`)).json()).toEqual(receipt);
});

test("покупка из бота сверяется с PDF Сбера без загрузки исходных данных", async ({ page }) => {
  const { car, path } = await login(page, 991272);
  await expect(await page.request.post(`${path}/bank-imports`, {
    headers: { "Idempotency-Key": "bot-notice" },
    data: { items: [{
      bank: "notice", date: "2026-04-06", time: "09:47", amountKopecks: 285050, merchant: "Татнефть",
      category: "fuel", fingerprint: "1".repeat(64), remember: true,
    }] },
  })).toBeOK();
  const posts: { pathname: string; body: string }[] = [];
  page.on("request", (req) => {
    if (req.method() === "POST") posts.push({ pathname: new URL(req.url()).pathname, body: req.postData() ?? "" });
  });
  await page.goto(`/?car=${car.id}&tab=expenses&bank=1&month=2026-04`);
  const dialog = page.getByRole("dialog");
  await expect(dialog.getByText(/Апрель 2026/)).toBeVisible();
  await expect(dialog.getByRole("button", { name: "Уведомление" })).toHaveCount(0);
  await dialog.getByLabel("Выписка банка").setInputFiles("e2e/fixtures/bank-alfa.xlsx");
  await expect(dialog.getByRole("alert")).toContainText("нет покупок за апрель 2026");
  await dialog.getByLabel("Выписка банка").setInputFiles("e2e/fixtures/bank-sber-debit.pdf");
  await expect(dialog.getByText("Сбер", { exact: true })).toBeVisible();
  await expect(dialog.getByLabel("Действие при совпадении")).toHaveValue("link");
  await dialog.getByRole("checkbox", { name: "Татнефть" }).check();
  await dialog.getByRole("button", { name: /Добавить 1\s200/ }).click();
  await dialog.getByRole("button", { name: "К расходам" }).click();
  await openAnalytics(page);
  await expect.poll(() => posts.filter(post => post.pathname === path + "/analytics/events")).toHaveLength(1);
  const imports = posts.filter((post) => post.pathname === `${path}/bank-imports`);
  expect(imports).toHaveLength(1);
  expect(JSON.parse(imports[0]!.body)).not.toHaveProperty("reconciliation");
  for (const post of posts.filter(post => post.pathname === "/api/v1/client-errors")) {
    expect(JSON.parse(post.body)).toEqual({
      name: expect.stringMatching(/^(CLS|FCP|INP|LCP|TTFB)$/),
      value: expect.any(Number),
      rating: expect.stringMatching(/^(good|needs-improvement|poor)$/),
      runtimeMode: "browser",
    });
  }
  expect(posts.filter(post => post.pathname !== `${path}/bank-imports` && post.pathname !== "/api/v1/client-errors")
    .map(({ pathname, body }) => ({ pathname, body: JSON.parse(body) }))).toEqual([
    { pathname: `${path}/analytics/events`, body: { event: "monthly_summary_viewed", month: "2026-04" } },
  ]);
  expect(posts.map(({ body }) => body).join("")).not.toMatch(/544351|65432|МИР|\*7685|Баланс|%PDF|form-data/);
  const history: BankHistory = await (await page.request.get(`${path}/bank-imports?from=2026-04-01&to=2026-04-30`)).json();
  expect(history.rules).toEqual({ "Татнефть": "fuel" });
  expect(new Set(history.entries.map((e) => e.expenseId)).size).toBe(2);
  expect(history.last).toMatchObject({ imported: 1, linked: 1 });
});

test("локальная выписка Альфы из Excel открывается и сохраняется с копейками", async ({ page }) => {
  const { car, path } = await login(page, 991273);
  await page.goto(`/?car=${car.id}&tab=expenses&bank=1`);
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("Выписка банка").setInputFiles("e2e/fixtures/bank-alfa.xlsx");
  await expect(dialog.getByText("Альфа-Банк", { exact: true })).toBeVisible();
  await dialog.getByRole("button", { name: /Добавить 2\s450,75/ }).click();
  await expect(dialog.getByRole("button", { name: "К расходам" })).toBeVisible();
  const history: BankHistory = await (await page.request.get(`${path}/bank-imports?from=2026-01-19&to=2026-01-19`)).json();
  expect(history.entries).toMatchObject([{ merchant: "Татнефть", category: "fuel", bank: "alfa", amountKopecks: 245075 }]);
});

test("ссылка из отчёта ограничивает месяц, после правки сверка повторяется без дубля", async ({ page }) => {
  const { car, path } = await login(page, 991275);
  const link = `/?car=${car.id}&tab=expenses&bank=1&month=2026-03`;
  const dialog = page.getByRole("dialog");
  const confirm = dialog.getByRole("checkbox", { name: /Отметить месяц сверенным/ });
  const badge = page.getByRole("region", { name: "Итог за месяц" }).getByText(/Сверено по выписке от/);
  const load = () => dialog.getByLabel("Выписка банка").setInputFiles(csv);
  await page.goto(link);
  await load();
  await expect(dialog.getByText("Март 2026", { exact: true })).toBeVisible();
  await expect(dialog.getByLabel("Период импорта")).toHaveCount(0);
  await expect(dialog.getByText(/Татнефть/)).toHaveCount(0);
  await confirm.check();
  await dialog.getByRole("button", { name: /Добавить 1\s300/ }).click();
  await dialog.getByRole("button", { name: "К расходам" }).click();
  await openAnalytics(page);
  await expect(badge).toBeVisible();
  const history = async (): Promise<BankHistory> =>
    (await page.request.get(`${path}/bank-imports?from=2026-03-01&to=2026-04-30`)).json();
  const { entries } = await history();
  expect(entries).toHaveLength(1);
  await expect(await page.request.patch(`${path}/expenses/${entries[0]!.expenseId}`, { data: { comment: "После ТО" } })).toBeOK();
  await page.goto(link);
  await expect(dialog.getByText(/Март 2026/)).toBeVisible();
  await dialog.getByRole("button", { name: "Закрыть", exact: true }).click();
  await openAnalytics(page);
  await expect(page.getByRole("region", { name: "Итог за месяц" })).toContainText(/1\s300\s₽/);
  await expect(badge).toHaveCount(0);
  await page.goto(link);
  await load();
  await confirm.check();
  const post = page.waitForRequest((req) => req.method() === "POST" && req.url().endsWith(path + "/bank-imports"));
  await dialog.getByRole("button", { name: "Сверить месяц" }).click();
  expect((await post).postDataJSON()).toEqual({
    items: [], reconciliation: { month: "2026-03", revision: expect.any(Number), existingFingerprint: entries[0]!.fingerprint },
  });
  await dialog.getByRole("button", { name: "К расходам" }).click();
  await openAnalytics(page);
  await expect(badge).toBeVisible();
  await (await openBankReports(page)).click();
  await dialog.getByRole("button", { name: "Отменить сверку" }).click();
  await dialog.getByRole("button", { name: "Снять отметку" }).click();
  await expect(dialog.getByRole("status")).toContainText("Отметка о сверке снята");
  await dialog.getByRole("button", { name: "К расходам" }).click();
  await openAnalytics(page);
  await expect(badge).toHaveCount(0);
  expect((await history()).entries).toMatchObject([{ expenseId: entries[0]!.expenseId, comment: "После ТО" }]);

  await expect(await page.request.patch(`${path}/expenses/${entries[0]!.expenseId}`, { data: { amountKopecks: 124000 } })).toBeOK();
  await page.goto(link);
  await load();
  await expect(dialog.getByText("Расхождения с выпиской · 1")).toBeVisible();
  await expect(dialog.getByText(/В журнале .*1\s240/)).toBeVisible();
  await expect(confirm).toHaveCount(0);
  await expect(dialog.getByRole("button", { name: "Выберите покупки" })).toBeDisabled();
});

test("одинаковые покупки различаются по времени и используют сохранённую категорию", async ({ page }) => {
  const { car, path } = await login(page, 991274);
  await page.goto(`/?car=${car.id}&tab=expenses&bank=1`);
  const dialog = page.getByRole("dialog");
  const fill = (time: string) => dialog.getByLabel("Выписка банка").setInputFiles({
    name: "операции.csv", mimeType: "text/csv",
    buffer: Buffer.from(`Дата операции;Валюта;Приход;Расход;Описание операции
01.04.2026 ${time};RUR;;590;Феникс`),
  });
  await fill("15:20");
  await dialog.getByText("Все операции", { exact: true }).click();
  const check = dialog.getByRole("checkbox", { name: "Феникс" });
  await expect(check).not.toBeChecked();
  await check.check();
  const category = dialog.getByLabel("Категория · Феникс");
  await category.selectOption("wash");
  await dialog.getByText("Продавец и правило").click();
  await dialog.getByRole("checkbox", { name: /Запомнить/ }).check();
  await dialog.getByRole("button", { name: /Добавить 590/ }).click();
  await dialog.getByRole("button", { name: "К расходам" }).click();
  await (await openBankReports(page)).click();
  await fill("15:20");
  await dialog.getByText("Все операции", { exact: true }).click();
  await expect(dialog.getByText("Уже учтены · 1")).toBeVisible();
  await dialog.getByRole("button", { name: "Назад" }).click();
  await fill("17:35");
  await expect(check).toBeChecked();
  await expect(category).toHaveValue("wash");
  await dialog.getByRole("button", { name: /Добавить 590/ }).click();
  await expect(dialog.getByRole("button", { name: "К расходам" })).toBeVisible();
  const history: BankHistory = await (await page.request.get(`${path}/bank-imports?from=2026-04-01&to=2026-04-01`)).json();
  expect(history.entries.map((entry) => [entry.time, entry.category])).toEqual([["15:20", "wash"], ["17:35", "wash"]]);
});

test("выход из сверки с изменёнными решениями требует подтверждения", async ({ page }) => {
  const { car } = await login(page, 991276);
  await page.goto(`/?car=${car.id}&tab=expenses&bank=1`);
  const dialog = page.getByRole("dialog");
  const load = () => dialog.getByLabel("Выписка банка").setInputFiles(csv);
  const confirmMonth = dialog.getByLabel("Период импорта");
  const leave = page.locator(".record-discard");
  await load();
  await confirmMonth.selectOption("2026-04");
  const check = dialog.getByRole("checkbox", { name: "Татнефть" });
  await expect(check).toBeChecked();
  await check.uncheck();
  await dialog.getByRole("button", { name: "Назад" }).click();
  await expect(leave).toBeVisible();
  await expect(leave).toContainText("Выйти из сверки без сохранения изменений?");
  await leave.getByRole("button", { name: "Продолжить сверку" }).click();
  await expect(leave).toHaveCount(0);
  await expect(check).not.toBeChecked();
  await dialog.getByRole("button", { name: "Назад" }).click();
  await leave.getByRole("button", { name: "Выйти из сверки", exact: true }).click();
  await expect(dialog.getByRole("button", { name: "Выбрать выписку" })).toBeVisible();
  await load();
  await confirmMonth.selectOption("2026-04");
  await check.uncheck();
  await page.keyboard.press("Escape");
  await expect(leave).toBeVisible();
  await leave.getByRole("button", { name: "Выйти из сверки", exact: true }).click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
});
