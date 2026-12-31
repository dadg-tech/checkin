import { expect, getActiveCar, installTelegramBackButton, openQuickActions, openTools, test } from "./garage.ts";
import { todayIso } from "../src/lib/date.ts";

test("an offline work order survives Escape and pickup keeps a warranty entered in miles", async ({ page, context }) => {
  await page.route("https://telegram.org/**", route => route.abort());
  await page.addInitScript(() => {
    localStorage.setItem("checkin.region.v1", JSON.stringify({ region: "en-US", distance: "mi" }));
  });
  const telegramId = 784150000 + page.viewportSize()!.width;
  await expect(await page.request.post("/api/v1/auth/dev-login", { data: { telegramId } })).toBeOK();
  const { path } = await getActiveCar(page.request);
  await expect(await page.request.put(path + "/onboarding", { data: { name: "Example", odometerKm: 68000 } })).toBeOK();
  await page.goto("/?action=order");
  const dialog = page.getByRole("dialog");
  const text = dialog.getByLabel("Текст заказ-наряда");
  const save = dialog.getByRole("button", { name: "Сохранить платёж и проверить работы" });
  const order = "Дата 09.02.2025\nПробег 65200 км\nЗамена масла 3000\nИтого 3000";
  await expect(text).toBeVisible();
  await context.setOffline(true);
  await page.evaluate(() => window.dispatchEvent(new Event("offline")));
  await text.fill(order);
  await expect(save).toBeDisabled();
  await expect(dialog.getByText(/нет ли такого платежа в журнале/)).toBeVisible();
  await page.keyboard.press("Escape");
  await page.getByRole("alertdialog").getByRole("button", { name: "Продолжить ввод" }).click();
  await expect(text).toHaveValue(order);
  await context.setOffline(false);
  await page.evaluate(() => window.dispatchEvent(new Event("online")));
  await save.click();
  await dialog.getByRole("button", { name: "Подтвердить визит" }).click();
  await expect(dialog.getByText("Визит проведён", { exact: true })).toBeVisible();
  const checklist = dialog.locator(".pickup-checklist");
  const toggle = checklist.locator("summary");
  await toggle.click();
  const months = checklist.getByRole("combobox", { name: "Гарантия", exact: true });
  const distance = checklist.getByLabel("Лимит гарантии, мили");
  await months.selectOption("6");
  await distance.fill("100");
  await toggle.click();
  await expect(distance).toBeHidden();
  await toggle.click();
  await expect(months).toHaveValue("6");
  await expect(distance).toHaveValue("100");
  await checklist.getByRole("button", { name: "Сохранить гарантию" }).click();
  await expect(checklist.getByText(/Гарантия сохранена/)).toBeVisible();
  const response = await page.request.get(path + "/warranties");
  await expect(response).toBeOK();
  expect((await response.json()).items).toMatchObject([{ months: 6, endKm: 65361 }]);
});

test("оплата PDF и сверка после перезагрузки сохраняют один визит даже при потере обоих ответов", async ({ page }) => {
  await page.route("https://telegram.org/**", route => route.abort());
  const telegramId = 784100000 + page.viewportSize()!.width;
  await expect(await page.request.post("/api/v1/auth/dev-login", { data: { telegramId } })).toBeOK();
  const { path } = await getActiveCar(page.request);
  await expect(await page.request.put(path + "/onboarding", { data: { name: "BMW 320Li", odometerKm: 65000 } })).toBeOK();
  async function add(url: string, data: object) {
    const response = await page.request.post(path + url, { data, headers: { "Idempotency-Key": "setup-" + url.slice(1) } });
    await expect(response).toBeOK();
    return response.json();
  }
  async function read(url: string) {
    const response = await page.request.get(path + url);
    await expect(response).toBeOK();
    return response.json();
  }
  const item = await add("/maintenance", { title: "Замена масла", kind: "service", intervalKm: 10000, dueDate: todayIso() });
  const issue = await add("/issues", { title: "Подтёки масла", maintenanceItemId: item.id });
  const stock = await add("/supplies", { name: "Прокладка", location: "garage", quantity: 2, unit: "pcs" });
  const estimate = await add("/estimates", { maintenanceItemId: item.id, text: "Замена масла 10 000\nМасляный фильтр 3 000\nИтого 13 000" });
  // Keep the multipart file in the browser. Drop only the response.
  const resetAfterCommit = (url: string) => page.evaluate(endpoint => {
    const original = window.fetch;
    window.fetch = async (input, options) => {
      const result = await original(input, options);
      if (result.status === 201 && new URL(result.url).pathname === endpoint) {
        window.fetch = original;
        throw new TypeError("Connection reset");
      }
      return result;
    };
  }, path + url);

  await page.goto("/");
  await (await openQuickActions(page)).getByRole("button", { name: "Чек / Наряд" }).click();
  const dialog = page.getByRole("dialog");
  const document = "%PDF-1.4\n1 0 obj\nstream\nBT (Замена масла 11000) Tj (Масляный фильтр MANN W712 3000) Tj (Диагностика 1300) Tj (Итого 15300) Tj ET\nendstream\nendobj\n%%EOF";
  const pdf = {
    name: "order.pdf", mimeType: "application/pdf", buffer: Buffer.from(document),
  };
  await dialog.getByLabel("Файл заказ-наряда").setInputFiles(pdf);
  await expect(dialog.getByLabel("Сумма платежа")).toHaveValue("15300");
  await dialog.getByRole("button", { name: "Убрать файл" }).click();
  await expect(dialog.getByLabel("Сумма платежа")).toHaveValue("");
  await dialog.getByLabel("Файл заказ-наряда").setInputFiles(pdf);
  await expect(dialog.getByLabel("Сумма платежа")).toHaveValue("15300");
  await resetAfterCommit("/expenses");
  await dialog.getByRole("button", { name: "Сохранить", exact: true }).click();
  await dialog.getByRole("button", { name: "Повторить", exact: true }).click();
  await expect(dialog.getByText("Оплата сохранена")).toBeVisible();
  await dialog.getByRole("button", { name: "Разберу позже" }).click();
  const { items: expenses } = await read("/expenses");
  expect(expenses).toMatchObject([{ amountKopecks: 1530000, attachmentCount: 1, category: "service" }]);
  expect((await read("/service-logs")).items).toHaveLength(0);

  async function reopen() {
    await page.reload();
    await openTools(page, "overview");
    await page.getByRole("button", { name: /Визит на СТО/ }).click();
    await dialog.getByText("Действия с расходом", { exact: true }).click();
    await dialog.getByRole("button", { name: "Заказ-наряд и работы" }).click();
  }
  await reopen();
  await dialog.getByLabel("Согласованная смета").selectOption(String(estimate.id));
  await dialog.getByRole("button", { name: "Распознать наряд" }).click();
  await expect(dialog.getByLabel("Строки наряда")).toHaveValue(/Масляный фильтр MANN W712/);
  const recognized = await dialog.getByLabel("Строки наряда").inputValue();
  await dialog.getByRole("button", { name: "Распознать наряд" }).click();
  await expect(dialog.getByRole("button", { name: "Распознать наряд" })).toBeEnabled();
  await expect(dialog.getByLabel("Строки наряда")).toHaveValue(recognized);
  await expect(dialog.getByText(/Доплата к смете 2\s300/)).toBeVisible();
  await expect(dialog.getByText(/Только в наряде/)).toHaveCount(1);
  await expect(dialog.getByLabel("Обновить срок ТО").first()).toHaveValue(String(item.id));
  await expect(dialog.getByLabel("Артикул", { exact: true })).toHaveValue("MANN W712");
  await dialog.getByLabel("Строки наряда").fill(recognized + "\nГарантия: 6 мес.");
  await expect(dialog.getByLabel("Гарантия на весь наряд")).toHaveValue("");
  await dialog.getByRole("button", { name: /Применить ко всему наряду/ }).click();
  await expect(dialog.getByLabel("Гарантия на весь наряд")).toHaveValue("6");
  await dialog.getByLabel("Строки наряда").fill(recognized);
  await dialog.getByLabel("Пробег при визите").fill("65001");
  await page.keyboard.press("Escape");
  await page.getByRole("alertdialog").getByRole("button", { name: "Продолжить ввод" }).click();
  await expect(dialog.getByLabel("Строки наряда")).toHaveValue(recognized);
  await reopen();
  await expect(dialog.getByText("Черновик восстановлен из этой вкладки.")).toBeVisible();
  await expect(dialog.getByLabel("Согласованная смета")).toHaveValue(String(estimate.id));
  await expect(dialog.getByLabel("Гарантия на весь наряд")).toHaveValue("6");
  await expect(dialog.getByLabel("Пробег при визите")).toHaveValue("65001");
  await expect(dialog.getByLabel("Строки наряда")).toHaveValue(recognized);
  await dialog.getByLabel("Закрыть проблему").first().selectOption(String(issue.id));
  await dialog.getByLabel("Списать со склада").first().selectOption(String(stock.id));
  await dialog.getByLabel("Согласованная смета").selectOption("");
  await expect(dialog.getByRole("button", { name: "Подтвердить визит" })).toBeDisabled();
  await expect(dialog.getByRole("button", { name: "Оставить мои работы и привязки" })).toBeVisible();
  await dialog.getByLabel("Согласованная смета").selectOption(String(estimate.id));
  await expect(dialog.getByLabel("Закрыть проблему").first()).toHaveValue(String(issue.id));
  await dialog.getByLabel("Гарантия на весь наряд").selectOption("6");
  await dialog.getByRole("textbox", { name: "Лимит гарантии, км", exact: true }).fill("5000");
  expect(await dialog.locator(".sheet-body").evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);

  await resetAfterCommit("/work-orders");
  await dialog.getByRole("button", { name: "Подтвердить визит" }).click();
  await dialog.getByRole("button", { name: "Повторить подтверждение" }).click();
  await expect(dialog.getByText("Визит проведён", { exact: true })).toBeVisible();
  await reopen();
  await expect(dialog.getByText("Визит проведён", { exact: true })).toBeVisible();
  await expect(dialog.getByText(/Доплата к смете 2\s300/)).toBeVisible();
  await expect(dialog.getByRole("button", { name: "Подтвердить визит" })).toHaveCount(0);
  const expenseId = expenses[0].id;
  expect((await read("/expenses")).items).toEqual(expenses);
  expect((await read("/summary?period=all"))).toMatchObject({ entryCount: 1, totalKopecks: 1530000, serviceVisitCount: 1 });
  expect((await read("/service-map")).logs).toMatchObject([{ expenseId }, { expenseId }]);
  expect((await read("/service-book")).works).toMatchObject([
    { attachments: [{ originalName: "order.pdf" }] }, { attachments: [{ originalName: "order.pdf" }] },
  ]);
  expect((await read("/maintenance")).items).toMatchObject([{ dueOdometerKm: 75001 }]);
  expect((await read("/issues?status=resolved")).items).toMatchObject([{ id: issue.id }]);
  expect((await read("/parts")).items).toMatchObject([{ name: "Масляный фильтр", sku: "MANN W712", expenseId }]);
  expect((await read("/supplies")).items).toMatchObject([{ quantity: 1 }]);
  expect((await read("/warranties")).items).toMatchObject([{ expenseId, months: 6, endKm: 70001 }]);
});

test("сохранённая смета открывает существующий платёж и проведённый визит", async ({ page }) => {
  await page.route("https://telegram.org/**", route => route.abort());
  await installTelegramBackButton(page);
  const telegramId = 784140000 + page.viewportSize()!.width;
  await expect(await page.request.post("/api/v1/auth/dev-login", { data: { telegramId } })).toBeOK();
  const { path } = await getActiveCar(page.request);
  const payment = await page.request.post(path + "/expenses", {
    data: { category: "service", amountKopecks: 3600000, date: todayIso(), comment: "Сервис" },
  });
  await expect(payment).toBeOK();
  const { id } = await payment.json();
  const dialog = page.getByRole("dialog");
  async function openEstimate() {
    await page.goto("/");
    await (await openQuickActions(page)).getByRole("button", { name: "Чек / Наряд" }).click();
    await dialog.getByRole("button", { name: "Проверить смету СТО" }).click();
  }
  await openEstimate();
  await dialog.getByLabel("Строки сметы").fill("Ремонт подвески 35 000");
  await dialog.getByRole("button", { name: "Проверить смету", exact: true }).click();
  await dialog.getByRole("button", { name: "Провести визит" }).click();
  await dialog.getByLabel("Уже оплатили?").selectOption(String(id));
  await expect(dialog.getByLabel("Строки наряда")).toHaveValue("Ремонт подвески 35 000");
  await expect(dialog.getByLabel("Название работы")).toHaveValue("Ремонт подвески");
  await expect(dialog.getByText(/Платёж больше суммы наряда на 1\s000/)).toBeVisible();
  await dialog.getByLabel("Строки наряда").fill("Ремонт подвески 35 000\nОсмотр");
  await dialog.getByRole("button", { name: "Закрыть", exact: true }).click();
  await page.getByRole("alertdialog").getByRole("button", { name: "Продолжить ввод" }).click();
  await expect(dialog.getByLabel("Строки наряда")).toHaveValue(/Осмотр/);
  await page.evaluate(() => window.dispatchEvent(new Event("telegram-back")));
  await page.getByRole("alertdialog").getByRole("button", { name: "Продолжить ввод" }).click();
  await expect(dialog.getByLabel("Строки наряда")).toHaveValue(/Осмотр/);
  await dialog.getByLabel("Строки наряда").fill("Ремонт подвески 35 000");
  await dialog.getByRole("button", { name: "Подтвердить визит" }).click();
  await expect(dialog.getByText("Визит проведён", { exact: true })).toBeVisible();
  await openEstimate();
  await dialog.getByLabel("Сохранённые сметы").selectOption({ index: 1 });
  await dialog.getByRole("button", { name: "Посмотреть сверку и работы" }).click();
  await expect(dialog.getByText("Визит проведён", { exact: true })).toBeVisible();
  expect((await (await page.request.get(path + "/expenses")).json()).items).toMatchObject([{ id }]);
  expect((await (await page.request.get(path + "/service-logs")).json()).items).toMatchObject([{ expenseId: id }]);
});
