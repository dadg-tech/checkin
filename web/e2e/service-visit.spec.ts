import { expect, getActiveCar, openQuickActions, openTools, test } from "./garage.ts";
import { todayIso } from "../src/lib/date.ts";

test("a workshop visit resumes and records one payment after a lost response", async ({ page, browserName }) => {
  await page.route("https://telegram.org/**", route => route.abort());
  const telegramId = 783860000 + page.viewportSize()!.width;
  await expect(await page.request.post("/api/v1/auth/dev-login", { data: { telegramId } })).toBeOK();
  const { path } = await getActiveCar(page.request);
  await expect(await page.request.put(path + "/onboarding", { data: { name: "BMW 320Li", odometerKm: 65000 } })).toBeOK();
  await expect(await page.request.post(path + "/symptoms", {
    multipart: { note: "Скрип на холодную, Service €180 / 12 000 ₽" },
    headers: { "Idempotency-Key": "service-visit-symptom" },
  })).toBeOK();
  await expect(await page.request.post(path + "/maintenance", {
    data: {
      kind: "service", title: "Замена масла, Pads, last quote $250", dueDate: "2027-01-15",
      notes: "личная заметка", expectedAmountKopecks: 500000,
    },
  })).toBeOK();
  if (browserName === "webkit") {
    await page.addInitScript(() => {
      let text = "";
      Object.defineProperty(navigator, "clipboard", {
        value: {
          async writeText(value: string) { text = value; },
          async readText() { return text; },
        },
      });
    });
  } else {
    await page.context().grantPermissions(["clipboard-read", "clipboard-write"]);
  }
  await page.addInitScript(() => {
    localStorage.setItem("checkin.quick-controls.v1", JSON.stringify(["camera", "wash", "parking", "fuel", "receipt"]));
  });
  await page.goto("/");
  const open = async () => {
    await (await openQuickActions(page)).getByRole("button", { name: "Чек / Наряд", exact: true }).click();
    await page.getByRole("dialog", { name: "Чек / Наряд", exact: true })
      .getByRole("button", { name: "Запланировать или продолжить визит" }).click();
    return page.getByRole("dialog").filter({ has: page.getByLabel("Симптомы и причина визита") });
  };
  let dialog = await open();
  const quote = dialog.getByLabel("Позиции сметы");
  const invoiceLines = dialog.getByLabel("Строки наряда");
  const comparison = dialog.getByRole("region", { name: "Сверка сумм" });
  const plain = "Фильтр 950\nИтого 950";
  const uncertain = "Фильтр 950\nИтого 2 x 500 950";
  for (const [before, after] of [[uncertain, plain], [plain, uncertain]] as const) {
    await quote.fill(before);
    await invoiceLines.fill(after);
    await expect(comparison.getByText("Распознанные суммы совпадают. Сверьте их с оригиналами.")).toBeVisible();
    await expect(comparison.getByText("Проверьте количество и цену в строках 2.")).toBeVisible();
    await expect(comparison.getByText("Итог наряда совпадает со сметой")).toHaveCount(0);
  }
  await dialog.getByRole("checkbox", { name: /Скрип на холодную/ }).check();
  await dialog.getByRole("checkbox", { name: /Замена масла/ }).check();
  await dialog.getByLabel("Симптомы и причина визита").fill("Стук на неровностях");
  await dialog.getByLabel("Вопросы для СТО").fill("Что входит в гарантию? Написать master@shop.example?");
  await dialog.getByRole("button", { name: "Бриф для СТО", exact: true }).click();
  const briefField = dialog.getByLabel("Текст брифа");
  await expect(briefField).toBeVisible();
  const briefText = await briefField.inputValue();
  expect(briefText).toContain("Скрип на холодную");
  expect(briefText).toContain("Стук на неровностях");
  expect(briefText).toContain("Замена масла");
  expect(briefText).toContain("Что входит в гарантию?");
  expect(briefText).not.toContain("личная заметка");
  expect(briefText).not.toMatch(/\$250|€180|12 000|₽|master@shop\.example/);
  await dialog.getByRole("button", { name: "Скопировать бриф" }).click();
  await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe(briefText);
  await expect(dialog.getByText("Бриф скопирован — можно вставить в WhatsApp или Telegram")).toBeVisible();
  await dialog.getByLabel("Позиции сметы").fill("Диагностика 1800");
  await dialog.getByRole("button", { name: "Сохранить эту версию и подготовить новую" }).click();
  await dialog.getByLabel("Позиции сметы").fill("Диагностика 2000\nКолодки 4000\nИтого 6000");
  await dialog.getByRole("combobox", { name: "Диагностика", exact: true }).selectOption("approved");
  await dialog.getByRole("combobox", { name: "Колодки", exact: true }).selectOption("deferred");
  await dialog.getByLabel("Позиции сметы").fill("Диагностика 2100\nКолодки 4000\nВтулки 500\nИтого 6600");
  await expect(dialog.getByRole("combobox", { name: "Диагностика", exact: true })).toHaveValue("");
  await expect(dialog.getByRole("combobox", { name: "Колодки", exact: true })).toHaveValue("deferred");
  await dialog.getByRole("combobox", { name: "Диагностика", exact: true }).selectOption("approved");
  await dialog.getByLabel("Строки наряда").fill("Диагностика 2000\nИтого 2000");
  await expect(dialog.getByRole("region", { name: "Отложенные работы" })).toContainText("Колодки");
  await expect(comparison.getByText("Колодки")).toHaveCount(0);
  await expect(comparison.getByText(/Ниже сметы на 100\s*₽/)).toBeVisible();
  await expect(comparison.getByText("Только в смете")).toHaveCount(0);
  await dialog.getByLabel("Сумма платежа, ₽", { exact: true }).fill("2000");
  await dialog.getByLabel("Срок гарантии, месяцев").fill("6");
  await dialog.getByRole("button", { name: "Предложить работы из заказ-наряда" }).click();
  await expect(dialog.getByLabel("Название работы")).toHaveValue("Диагностика");
  const expenses = async () => (await page.request.get(path + "/expenses?month=" + todayIso().slice(0, 7))).json();
  expect((await expenses()).items).toHaveLength(0);
  await page.reload();
  dialog = await open();
  await expect(dialog.getByLabel("Симптомы и причина визита")).toHaveValue("Стук на неровностях");
  await expect(dialog.getByRole("checkbox", { name: /Скрип на холодную/ })).toBeChecked();
  await expect(dialog.getByRole("checkbox", { name: /Замена масла/ })).toBeChecked();
  await expect(dialog.getByRole("combobox", { name: "Колодки", exact: true })).toHaveValue("deferred");
  await expect(dialog.getByLabel("Название работы")).toHaveValue("Диагностика");
  await page.route("**" + path + "/work-orders", async route => {
    expect((await route.fetch()).status()).toBe(201);
    await route.abort("connectionreset");
  }, { times: 1 });
  await dialog.getByRole("button", { name: "Подтвердить визит", exact: true }).click();
  await expect(dialog.getByRole("button", { name: "Повторить подтверждение" })).toBeEnabled();
  await page.reload();
  dialog = await open();
  await dialog.getByRole("button", { name: "Повторить подтверждение" }).click();
  const saved = page.getByRole("dialog").filter({ hasText: "Что входит в гарантию?" });
  await expect(saved.getByText("Создано открытых проблем по отложенным работам · 1")).toBeVisible();
  await saved.getByLabel("Прикрепить наряд к платежу").setInputFiles({
    name: "invoice.pdf",
    mimeType: "application/pdf",
    buffer: Buffer.from("%PDF-1.4\n1 0 obj\nstream\nBT (Diagnostics 2000) Tj ET\nendstream\nendobj\n%%EOF"),
  });
  await expect(saved.getByRole("link", { name: "Скачать invoice.pdf" })).toBeVisible();
  await page.reload();
  await openTools(page, "overview");
  await page.getByRole("button", { name: /Визит на СТО/ }).click();
  await page.getByRole("dialog").locator("[data-edit-expense]").click();
  await page.getByRole("dialog").getByText("Действия с расходом", { exact: true }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Заказ-наряд и работы" }).click();
  const savedComparison = saved.getByRole("region", { name: "Сверка сумм" });
  await expect(savedComparison.getByText(/Ниже сметы на 100\s*₽/)).toBeVisible();
  await expect(savedComparison.getByText("Колодки")).toHaveCount(0);
  await expect(savedComparison.getByText("Только в смете")).toHaveCount(0);
  const { items } = await expenses();
  expect(items).toHaveLength(1);
  const invoice = await page.request.get(path + "/work-orders/" + items[0].id);
  await expect(invoice).toBeOK();
  const record = await invoice.json();
  expect(record.logIds).toHaveLength(1);
  expect(record.visit.revisions).toHaveLength(2);
  expect(record.visit.followUpIds).toHaveLength(1);
  const warranties = await page.request.get(path + "/warranties");
  await expect(warranties).toBeOK();
  expect((await warranties.json()).items).toEqual([
    expect.objectContaining({ expenseId: items[0].id, title: "Гарантия на работы СТО" }),
  ]);
});

test("a visit reuses the selected payment and requires storage before sending confirmation", async ({ page }) => {
  await page.route("https://telegram.org/**", route => route.abort());
  const telegramId = 783880000 + page.viewportSize()!.width;
  await expect(await page.request.post("/api/v1/auth/dev-login", { data: { telegramId } })).toBeOK();
  const { path } = await getActiveCar(page.request);
  await expect(await page.request.put(path + "/onboarding", { data: { name: "BMW 320Li", odometerKm: 65000 } })).toBeOK();
  const response = await page.request.post(path + "/expenses", { data: { category: "service", amountKopecks: 200000 } });
  await expect(response).toBeOK();
  const payment = await response.json();
  const quoteText = "Замена масла 5000\nИтого 5000";
  const savedEstimate = await page.request.post(path + "/estimates", {
    headers: { "Idempotency-Key": "service-visit-cleared-quote" },
    data: { text: quoteText },
  });
  await expect(savedEstimate).toBeOK();
  const estimate = await savedEstimate.json();
  await page.addInitScript(() => {
    localStorage.setItem("checkin.quick-controls.v1", JSON.stringify(["camera", "wash", "parking", "fuel", "receipt"]));
  });
  await page.goto("/");
  await (await openQuickActions(page)).getByRole("button", { name: "Чек / Наряд", exact: true }).click();
  await page.getByRole("dialog", { name: "Чек / Наряд", exact: true })
    .getByRole("button", { name: "Запланировать или продолжить визит" }).click();
  const dialog = page.getByRole("dialog").filter({ has: page.getByLabel("Симптомы и причина визита") });
  const amount = dialog.getByLabel("Сумма платежа, ₽");
  await amount.fill("2000");
  const confirm = dialog.getByRole("button", { name: "Подтвердить визит", exact: true });
  await expect(dialog.getByRole("checkbox", { name: /другой платёж/ })).toBeVisible();
  await expect(confirm).toBeDisabled();
  await dialog.getByRole("combobox", { name: "Платёж за визит" }).selectOption(String(payment.id));
  await expect(amount).toHaveAttribute("readonly", "");
  await dialog.getByLabel("Название работы").fill("Диагностика");
  await dialog.getByLabel("Согласованная смета").selectOption(String(estimate.id));
  const quote = dialog.getByLabel("Позиции сметы");
  await expect(quote).toHaveValue(quoteText);
  await quote.clear();

  await page.evaluate(() => {
    const storage = window.sessionStorage;
    const original = Storage.prototype.setItem;
    Storage.prototype.setItem = function (key, value) {
      if (this === storage && key.startsWith("checkin:workshop-draft:")) throw new Error("Draft storage unavailable");
      original.call(this, key, value);
    };
  });
  await confirm.click();
  await expect(dialog.getByText(/Для подтверждения нужно хранилище черновиков/)).toBeVisible();
  const requestPath = path + "/work-orders/" + payment.id;
  expect((await page.request.get(requestPath)).status()).toBe(404);
  await page.reload();
  await (await openQuickActions(page)).getByRole("button", { name: "Чек / Наряд", exact: true }).click();
  await page.getByRole("dialog", { name: "Чек / Наряд", exact: true })
    .getByRole("button", { name: "Запланировать или продолжить визит" }).click();
  await expect(dialog.getByRole("combobox", { name: "Платёж за визит" })).toHaveValue(String(payment.id));
  await expect(dialog.getByLabel("Согласованная смета")).toHaveValue(String(estimate.id));
  await expect(quote).toHaveValue("");
  await confirm.click();
  await expect(page.getByRole("dialog").getByText("Визит проведён")).toBeVisible();
  const savedOrder = await page.request.get(requestPath);
  await expect(savedOrder).toBeOK();
  expect((await savedOrder.json()).estimateId).toBeNull();
  const { items } = await (await page.request.get(path + "/expenses?month=" + todayIso().slice(0, 7))).json();
  expect(items.map((entry: { id: number }) => entry.id)).toEqual([payment.id]);
});
