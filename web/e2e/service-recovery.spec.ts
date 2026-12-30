import type { Page } from "@playwright/test";
import { expect, getActiveCar, installTelegramBackButton, openCarTab, test } from "./garage.ts";

async function prepare(page: Page, account: number) {
  await page.route("https://telegram.org/**", route => route.abort());
  await page.clock.setFixedTime(new Date("2026-12-12T12:00:00Z"));
  await expect(await page.request.post("/api/v1/auth/dev-login", {
    data: { telegramId: account + page.viewportSize()!.width },
  })).toBeOK();
  const { path } = await getActiveCar(page.request);
  await expect(await page.request.put(path + "/onboarding", { data: { name: "BMW 530i", odometerKm: 84312 } })).toBeOK();
  return path;
}

async function service(page: Page) {
  await page.goto("/");
  await page.locator("#tab-maintenance").click();
}

test("wide work history waits for entries and restores the selected row on either close action", async ({ page }) => {
  test.skip(page.viewportSize()!.width < 1024, "Inline work details");
  const path = await prepare(page, 739930000);
  await service(page);
  await page.locator("#svc-tab-history").click();
  await expect(page.getByText("Выполненных работ пока нет.", { exact: true })).toBeVisible();
  await expect(page.locator(".master-detail-pane")).toHaveCount(0);
  for (const title of ["Замена колодок", "Проверка фар"]) {
    await expect(await page.request.post(path + "/service-logs", {
      data: { kind: "repair", title, doneDate: "2026-12-11" },
    })).toBeOK();
  }
  await service(page);
  await page.locator("#svc-tab-history").click();
  await expect(page.locator(".master-detail-empty-pane")).toBeVisible();
  const rows = page.locator("#m-svc-history .service-rows button.r-row");
  await expect(rows).toHaveCount(2);
  for (const [index, key] of ["Escape", "Enter"].entries()) {
    const row = rows.nth(index);
    await row.press("Enter");
    await expect(row).toHaveClass(/is-selected/);
    const close = page.locator(".master-detail-pane .master-detail-close");
    await close.focus();
    await page.keyboard.press(key);
    await expect(page.locator(".master-detail-empty-pane")).toBeVisible();
    await expect(row).toBeFocused();
  }
});

test("a lost work response allows only the original save and records one payment", async ({ page }) => {
  const path = await prepare(page, 739910000);
  await service(page);
  await page.locator("#svc-tab-history").click();
  await page.getByRole("button", { name: "Записать работу", exact: true }).click();
  const form = page.getByRole("dialog", { name: "Записать работу" });
  const title = form.locator("[name=workName]");
  await title.fill("Проверка фар");
  await form.locator("[name=payment]").selectOption("new");
  await form.locator("[name=amount]").fill("1260");
  const attempts: { body: string | null; key?: string }[] = [];
  await page.route(`**${path}/service-logs`, async route => {
    const request = route.request();
    if (request.method() !== "POST") return route.continue();
    attempts.push({ body: request.postData(), key: request.headers()["idempotency-key"] });
    if (attempts.length > 1) return route.continue();
    const committed = await route.fetch();
    expect(committed.status()).toBe(201);
    await route.abort("connectionreset");
  });
  await form.getByRole("button", { name: "Сохранить работу" }).press("Enter");
  await expect(form.getByRole("alert")).toBeFocused();
  await expect(form.getByRole("alert")).toBeInViewport();
  await expect(title).toHaveValue("Проверка фар");
  await expect(title).not.toBeEditable();
  await expect(form.getByRole("button", { name: "Изменить" })).toHaveCount(0);
  await form.getByRole("button", { name: "Повторить сохранение" }).press("Enter");
  await expect(form).toBeHidden();
  expect(attempts).toHaveLength(2);
  expect(attempts[0]?.key).toBeTruthy();
  expect(attempts[1]).toEqual(attempts[0]);
  const logs = await (await page.request.get(`${path}/service-logs`)).json();
  const expenses = await (await page.request.get(`${path}/expenses?month=2026-12`)).json();
  expect(logs.items).toMatchObject([{ title: "Проверка фар", amountKopecks: 126000 }]);
  expect(expenses.items).toMatchObject([{ id: logs.items[0].expenseId, amountKopecks: 126000 }]);
});

test("task transitions protect readings, edits and unresolved completion", async ({ page }) => {
  const path = await prepare(page, 739912000);
  const task = await page.request.post(`${path}/maintenance`, {
    data: { title: "Свечи", kind: "service", dueDate: "2027-01-01" },
  });
  await expect(task).toBeOK();
  const { id } = await task.json();
  await service(page);
  await page.locator(".task-row-main").filter({ hasText: "Свечи" }).click();
  const form = page.getByRole("dialog", { name: "Свечи" });
  const reading = form.locator("[name=odometerKm]");
  await reading.fill("85400");
  const confirm = page.getByRole("alertdialog");
  for (const name of ["Изменить", "Отложить"]) {
    await form.getByRole("button", { name, exact: true }).click();
    await confirm.getByRole("button", { name: "Продолжить ввод" }).click();
    await expect(reading).toHaveValue("85400");
  }
  await page.route(`**${path}/maintenance/${id}/complete`, route => route.fulfill({
    status: 503, json: { error: { code: "unavailable", message: "Unavailable" } },
  }), { times: 1 });
  await form.getByRole("button", { name: "Записать выполнение" }).click();
  await expect(form.getByRole("alert")).toBeFocused();
  await expect(form.getByRole("button", { name: "Изменить" })).toBeDisabled();
  await expect(form.getByRole("button", { name: "Отложить" })).toBeDisabled();
  await page.keyboard.press("Escape");
  await confirm.getByRole("button", { name: "Не сохранять" }).click();
  await page.locator(".task-row-main").filter({ hasText: "Свечи" }).click();
  await form.getByRole("button", { name: "Изменить" }).click();
  const editor = page.getByRole("dialog", { name: "Задача", exact: true });
  await editor.getByLabel("Название").fill("Новые свечи");
  await editor.getByRole("button", { name: "Отметить выполненным" }).click();
  await confirm.getByRole("button", { name: "Продолжить ввод" }).click();
  await expect(editor.getByLabel("Название")).toHaveValue("Новые свечи");
  await page.keyboard.press("Escape");
  await confirm.getByRole("button", { name: "Не сохранять" }).click();
  await expect(editor).toBeHidden();
});

test("issue changes survive switching to a repair and cancelling the transition", async ({ page }) => {
  const path = await prepare(page, 739922000);
  await expect(await page.request.post(`${path}/issues`, { data: { title: "Стук", severity: "low" } })).toBeOK();
  await service(page);
  await page.locator("#svc-tab-diag").click();
  await page.getByRole("button", { name: /Стук/ }).click();
  const issue = page.getByRole("dialog", { name: "Замечание" });
  const field = issue.getByLabel("Название");
  await field.fill("Стук слева");
  const resolve = issue.getByRole("button", { name: "Записать ремонт и закрыть" });
  await resolve.click();
  const confirmation = page.getByRole("alertdialog");
  await confirmation.getByRole("button", { name: "Продолжить ввод" }).click();
  await expect(field).toHaveValue("Стук слева");
  await field.fill("Стук");
  await page.keyboard.press("Escape");
  await expect(issue).toBeHidden();
  await expect(confirmation).toHaveCount(0);
});

test("Undo restores just the last of two queued tasks", async ({ page }) => {
  const path = await prepare(page, 739914000);
  for (const title of ["Свечи", "Фильтр"]) {
    await expect(await page.request.post(`${path}/maintenance`, {
      data: { kind: "service", title, dueDate: "2027-02-01" },
    })).toBeOK();
  }
  await service(page);
  const row = (title: string) => page.locator(".task-swipe").filter({ hasText: title });
  await row("Свечи").locator('[data-task-action="later"]').click();
  await row("Фильтр").locator('[data-task-action="later"]').click();
  await page.getByRole("button", { name: "Отменить", exact: true }).click();
  await expect(row("Свечи")).toHaveAttribute("data-phase", "postponed");
  await expect(row("Фильтр")).toHaveAttribute("data-phase", "idle");
  await expect.poll(async () => {
    const { items } = await (await page.request.get(`${path}/maintenance`)).json();
    return Object.fromEntries(items.map(({ title, dueDate }: { title: string; dueDate: string }) => [title, dueDate]));
  }, { timeout: 9000 }).toEqual({ "Свечи": "2027-02-08", "Фильтр": "2027-02-01" });
});

test("Tires returns to its Tools button on Escape and Telegram Back", async ({ page }) => {
  await installTelegramBackButton(page);
  await prepare(page, 739916000);
  await service(page);
  await page.locator("#svc-tab-diag").click();
  await page.getByRole("button", { name: "Инструменты сервиса" }).click();
  const tools = page.getByRole("dialog", { name: "Инструменты сервиса" });
  const tires = tools.getByRole("button", { name: "Шины" });
  const child = page.getByRole("dialog", { name: "Шины", exact: true });
  for (const back of ["Escape", "Telegram"]) {
    await tires.press("Enter");
    await expect(child.getByRole("button", { name: "Назад" })).toBeFocused();
    if (back === "Escape") await page.keyboard.press("Escape");
    else await page.evaluate(() => window.dispatchEvent(new Event("telegram-back")));
    await expect(tires).toBeFocused();
  }
  await tires.click();
  await child.getByRole("button", { name: "Закрыть" }).click();
  await expect(child).toBeHidden();
  await expect(tools).toBeHidden();
});

test("the keyboard moves between the same system and map, with guarded assignment and symptom drafts", async ({ page }) => {
  const path = await prepare(page, 739924000);
  await expect(await page.request.post(`${path}/issues`, {
    data: { title: "Скрип", severity: "low", zones: ["front"] },
  })).toBeOK();
  await page.goto("/");
  await openCarTab(page);
  const origin = page.locator(".hero-subsystems").getByRole("button", { name: /Передняя подвеска/ });
  const map = page.getByRole("region", { name: "История по узлам" });
  const zone = map.getByRole("button", { name: "Передняя подвеска", exact: true });
  await origin.press("Enter");
  await expect(zone).toBeFocused();
  await expect.poll(() => zone.evaluate(el => {
    const rect = el.getBoundingClientRect();
    return el.contains(document.elementFromPoint(rect.left + rect.width / 2, rect.top + 2));
  })).toBe(true);
  await page.getByRole("group", { name: "Вид автомобиля" }).getByRole("button", { name: "Обзор" }).press("Enter");
  await expect(origin).toBeFocused();
  await expect(origin).toBeInViewport({ ratio: 1 });
  await origin.press("Enter");
  await expect(zone).toBeFocused();
  const discard = page.getByRole("alertdialog");
  const dialog = page.getByRole("dialog");
  await map.getByRole("button", { name: "Назначить узлы · Скрип" }).click();
  const brakes = dialog.getByRole("checkbox", { name: "Тормоза" });
  await brakes.check();
  await page.keyboard.press("Escape");
  await discard.getByRole("button", { name: "Продолжить ввод" }).click();
  await expect(brakes).toBeChecked();
  await expect(brakes).toBeFocused();
  await brakes.uncheck();
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  await map.getByRole("button", { name: "Добавить симптом" }).press("Enter");
  await dialog.locator("input[type=file]").setInputFiles({
    name: "wheel.png", mimeType: "image/png", buffer: Buffer.from("local selection"),
  });
  await page.keyboard.press("Escape");
  await discard.getByRole("button", { name: "Продолжить ввод" }).click();
  await expect(dialog).toContainText("wheel.png");
  await dialog.getByLabel("Что происходит и когда").fill("На холодную");
  await dialog.getByRole("button", { name: "Отмена" }).click();
  await discard.getByRole("button", { name: "Не сохранять" }).click();
  await expect(dialog).toBeHidden();
  await expect(map.getByRole("button", { name: "Добавить симптом" })).toBeFocused();
});

test("subsystem statuses have distinct shapes in forced colors", async ({ page, browserName }) => {
  test.skip(browserName !== "chromium", "Forced colors emulation");
  const path = await prepare(page, 739936000);
  await page.emulateMedia({ forcedColors: "active" });
  await page.route("**" + path + "/maintenance", async route => {
    const response = await route.fetch();
    const data = await response.json();
    data.subsystems = { unassignedCount: 0, items: [
      { zone: "brakes", recordCount: 1, status: "ok" },
      { zone: "engine", recordCount: 1, status: "soon" },
      { zone: "front", recordCount: 1, status: "urgent" },
    ] };
    await route.fulfill({ response, json: data });
  });
  await page.goto("/");
  await openCarTab(page);
  const shapes = new Set<string>();
  for (const status of ["ok", "soon", "urgent"]) {
    const mark = page.locator(`.hero-subsystem-dot[data-status="${status}"] svg`);
    await expect(mark).toBeVisible();
    shapes.add(await mark.evaluate(svg => svg.innerHTML));
  }
  expect(shapes.size).toBe(3);
});

test("standalone symptom confirmation opens the exact entry from the service map", async ({ page }) => {
  await prepare(page, 739933000);
  await page.goto("/");
  await openCarTab(page);
  await page.locator(".hero-subsystems").getByRole("button", { name: /Передняя подвеска/ }).press("Enter");
  const map = page.getByRole("region", { name: "История по узлам" });
  await map.getByRole("button", { name: "Добавить симптом" }).click();
  const dialog = page.getByRole("dialog");
  const note = "Стук на холодную при повороте";
  await dialog.getByLabel("Что происходит и когда").fill(note);
  await dialog.getByRole("button", { name: "Сохранить", exact: true }).click();
  await expect(dialog).toBeHidden();
  const toast = page.locator(".toast-pill").filter({ hasText: "Симптом записан" });
  await toast.getByRole("button", { name: "Открыть запись" }).click();
  await expect(dialog.locator(".symptom-entry").filter({ hasText: note })).toBeFocused();
});

test("a miles interval and prefilled repair round-trip in English with one linked payment", async ({ page }) => {
  const path = await prepare(page, 739918000);
  await page.addInitScript(() => {
    localStorage.setItem("checkin.language", "en");
    localStorage.setItem("checkin.region.v1", JSON.stringify({ distance: "mi" }));
  });
  const expense = await page.request.post(`${path}/expenses`, {
    data: { category: "service", amountKopecks: 310000, comment: "Фирменный сервис", date: "2026-12-12" },
  });
  await expect(expense).toBeOK();
  const { id } = await expense.json();
  await service(page);
  await page.getByRole("button", { name: /Engine oil & filter/ }).click();
  const plan = page.getByRole("dialog", { name: "Add task" });
  const distance = plan.getByLabel("Interval, mi");
  await expect(distance).toHaveValue("6213.7");
  await distance.fill("1");
  await plan.getByRole("button", { name: "Add to plan" }).click();
  await expect(plan.getByRole("alert")).toContainText("mi");
  await distance.fill("5000");
  await plan.getByRole("button", { name: "Add to plan" }).click();
  await expect(plan).toBeHidden();
  const saved = await (await page.request.get(`${path}/maintenance`)).json();
  expect(saved.items).toMatchObject([{ intervalKm: 8047 }]);
  await openCarTab(page);
  await page.getByRole("group", { name: "Car view" }).getByRole("button", { name: "Map", exact: true }).click();
  const map = page.getByRole("region", { name: "History by system" });
  const zone = map.getByRole("button", { name: "Front suspension", exact: true });
  await zone.press("Enter");
  await expect(zone).toBeFocused();
  await expect(zone).toBeInViewport({ ratio: 1 });
  await map.getByRole("button", { name: "Log a repair" }).click();
  const repair = page.getByRole("dialog", { name: "Log a repair" });
  await expect(repair.getByLabel("Odometer, mi")).toHaveValue("52389");
  await repair.getByLabel("Work title").fill("Suspension");
  const payment = repair.getByLabel("Payment for work");
  await expect(payment).toContainText("New payment or no payment");
  await expect(repair).toContainText("A positive amount will be added to expenses once.");
  await payment.selectOption(String(id));
  await expect(repair).toContainText("Your expense total will stay the same.");
  await expect(payment).toContainText("Фирменный сервис");
  await page.keyboard.press("Escape");
  await page.getByRole("alertdialog").getByRole("button", { name: "Keep editing" }).click();
  await expect(payment).toHaveValue(String(id));
  await repair.getByRole("button", { name: "Save", exact: true }).click();
  await expect(repair).toBeHidden();
  const logs = await (await page.request.get(`${path}/service-logs`)).json();
  expect(logs.items).toMatchObject([{ expenseId: id, odometerKm: 84312 }]);
});
