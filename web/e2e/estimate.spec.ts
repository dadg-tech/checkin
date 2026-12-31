import AxeBuilder from "@axe-core/playwright";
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
  const text = "  Фильтр 1400\n\nФильтр 1400\nИтого 2900  \n";
  const lines = dialog.getByLabel("Строки сметы");
  await expect(lines).toHaveValue("");
  await expect(lines).toHaveAttribute("placeholder", "Замена масла 1800\nФильтр 1400");
  await lines.fill(text);
  await expect(lines).toHaveValue(text);
  const check = dialog.getByRole("button", { name: "Проверить смету", exact: true });
  await check.click();
  const verdict = dialog.getByRole("heading", { name: "Замечаний: 2" });
  const findings = dialog.getByRole("region", { name: "Замечания по смете" }).getByRole("listitem");
  await expect(verdict).toBeFocused();
  await expect(findings.nth(0)).toContainText(/Строка 4.*2\s900.*2\s800/);
  await expect(findings.nth(1)).toContainText("Строки 1 и 3");
  await expect(dialog.getByLabel("Строки сметы")).toBeHidden();
  await expect(dialog.getByRole("button", { name: "Добавить строки из файла" })).toBeHidden();
  const sheetBody = dialog.locator(".sheet-body");
  expect(await sheetBody.evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
  if (page.viewportSize()?.width === 390) {
    await expect(verdict).toBeInViewport({ ratio: 1 });
    await expect(findings.first()).toBeInViewport({ ratio: 1 });
    const { violations } = await new AxeBuilder({ page }).include(".ownership").analyze();
    expect(violations).toEqual([]);
    await dialog.getByRole("button", { name: "Сравнить 2–3 сметы" }).click();
    await expect(dialog.getByRole("textbox", { name: "СТО 1", exact: true })).toHaveValue(text);
    await dialog.getByRole("textbox", { name: "СТО 2", exact: true }).fill("Фильтр 1250");
    await dialog.getByRole("button", { name: "Добавить третью смету" }).click();
    const third = dialog.getByRole("textbox", { name: "СТО 3", exact: true });
    await expect(third).toBeFocused();
    await third.fill("Фильтр 1350");
    await dialog.getByRole("button", { name: "Убрать третью смету" }).press("Enter");
    const restore = dialog.getByRole("button", { name: "Вернуть третью смету" });
    await expect(restore).toBeFocused();
    await restore.press("Enter");
    await expect(third).toBeFocused();
    await expect(third).toHaveValue("Фильтр 1350");
    await dialog.getByRole("button", { name: "Сравнить сметы", exact: true }).click();
    await expect(dialog.getByRole("heading", { name: "Сравнение смет" })).toBeFocused();
    await expect(dialog.getByRole("heading", { name: "Цены по позициям" })).toBeVisible();
    await dialog.getByRole("button", { name: "Изменить сметы" }).press("Enter");
    await expect(dialog.getByRole("textbox", { name: "СТО 1", exact: true })).toBeFocused();
    await dialog.getByRole("button", { name: "Одна смета", exact: true }).click();
    await expect(verdict).toBeFocused();
  }
  await dialog.getByRole("button", { name: "Изменить смету", exact: true }).click();
  await expect(dialog.getByLabel("Строки сметы")).toBeFocused();
  await expect(dialog.getByLabel("Строки сметы")).toHaveValue(text);
  await check.click();
  await dialog.getByRole("checkbox", { name: /Что объясняет разницу/ }).check();
  dialog = await open();
  await expect(dialog.getByLabel("Строки сметы")).toHaveValue(text);
  await expect(dialog.getByRole("checkbox", { name: /Что объясняет разницу/ })).toBeChecked();
  await expect(dialog.getByText(/Источник: введённые строки/)).toBeVisible();
  if (page.viewportSize()?.width === 390) {
    await page.evaluate(() => localStorage.setItem("checkin_theme_pref", "dark"));
    dialog = await open();
    await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
    await dialog.getByRole("button", { name: "Проверить смету", exact: true }).click();
    await expect(dialog.getByRole("heading", { name: "Замечаний: 2" })).toBeInViewport({ ratio: 1 });
    const { violations } = await new AxeBuilder({ page }).include(".ownership").analyze();
    expect(violations).toEqual([]);
  }
});

test("comparison restores removed offers, previews source changes and uses English questions", async ({ page }) => {
  await page.route("https://telegram.org/**", route => route.abort());
  await page.addInitScript(() => localStorage.setItem("checkin.language", "en"));
  const telegramId = 783892000 + page.viewportSize()!.width;
  await expect(await page.request.post("/api/v1/auth/dev-login", { data: { telegramId } })).toBeOK();
  const { path } = await getActiveCar(page.request);
  await expect(await page.request.put(path + "/onboarding", { data: { name: "BMW 320Li", odometerKm: 65000 } })).toBeOK();
  await page.goto("/?action=estimate");
  const dialog = page.getByRole("dialog", { name: "Estimate review", exact: true });
  const source = dialog.getByRole("textbox", { name: "Estimate lines", exact: true });
  const compare = dialog.getByRole("button", { name: "Compare 2–3 estimates" });
  const offer = (number: number) => dialog.getByRole("textbox", { name: `Workshop ${number}`, exact: true });
  await source.fill("Oil change 1000");
  await compare.click();
  await offer(2).fill("Oil change 1100\nFilter 500");
  await dialog.getByRole("button", { name: "Add third estimate" }).click();
  await offer(3).fill("Oil change 1200");
  await dialog.getByRole("button", { name: "Remove third estimate" }).click();
  await expect(offer(3)).toHaveCount(0);
  await dialog.getByRole("button", { name: "Restore third estimate" }).click();
  await expect(offer(3)).toHaveValue("Oil change 1200");
  await dialog.getByRole("button", { name: "Single estimate" }).click();
  await source.fill("Oil change 900");
  await compare.click();
  await expect(dialog.getByText("Oil change 900", { exact: true })).toBeVisible();
  await expect(offer(1)).toHaveValue("Oil change 1000");
  await dialog.getByRole("button", { name: "Replace first estimate" }).click();
  await expect(offer(1)).toHaveValue("Oil change 900");
  await expect(offer(2)).toHaveValue("Oil change 1100\nFilter 500");
  await expect(offer(3)).toHaveValue("Oil change 1200");
  await dialog.getByRole("button", { name: "Compare estimates", exact: true }).click();
  await expect(dialog.getByLabel("Questions for Workshop 1")).toHaveValue(/Does the total include “Filter”/);
  await expect(dialog.getByLabel("Questions for Workshop 2")).toHaveValue(/What does the price for “Oil change” include/);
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
  await page.addInitScript(() => {
    localStorage.setItem("checkin.quick-controls.v1", JSON.stringify(["camera", "wash", "parking", "fuel", "receipt"]));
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
  await dialog.getByRole("button", { name: "Изменить смету", exact: true }).click();
  const corrected = (await lines.inputValue()).replace("3300", "3200");
  await lines.fill(corrected);
  await expect(dialog.getByText(/Сумма в смете выше/)).toHaveCount(0);
  await expect(questions).toHaveCount(0);
  await check.click();
  await expect(dialog.getByText("Суммы совпадают.")).toBeVisible();
  await expect(dialog.getByRole("heading", { name: "Замечаний не найдено" })).toBeVisible();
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
  await dialog.getByRole("button", { name: "Отменить очистку" }).click();
  await expect(lines).toHaveValue(corrected);
  await expect(target).toHaveValue(`issue:${id}`);
  await saved.selectOption("");
  await expect(lines).toHaveValue("");
  const draft = "  Диагностика 2000\nФильтр 340  ";
  await lines.fill(draft);
  await saved.selectOption({ index: 1 });
  await expect(lines).toHaveValue(corrected);
  await lines.fill(corrected + "\nДиагностика 900");
  await saved.selectOption("");
  await expect(lines).toHaveValue(draft);
  await saved.selectOption({ index: 1 });
  await expect(lines).toHaveValue(corrected + "\nДиагностика 900");
  await page.reload();
  await open();
  await expect(lines).toHaveValue(draft);
  await dialog.getByRole("button", { name: "Очистить", exact: true }).click();
  await expect(lines).toHaveValue("");
  await dialog.getByRole("button", { name: "Отменить очистку" }).click();
  await expect(lines).toHaveValue(draft);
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

test("an unfinished check is not reported as a clean estimate", async ({ page }) => {
  await expect(await page.request.post("/api/v1/auth/dev-login", {
    data: { telegramId: 973300 + page.viewportSize()!.width },
  })).toBeOK();
  const { path } = await getActiveCar(page.request);
  let available = false;
  await page.route(`**${path}/warranties`, route => available ? route.continue()
    : route.fulfill({ status: 400, json: { error: { code: "validation_error", message: "Unavailable" } } }));
  await page.goto("/?action=estimate");
  const dialog = page.getByRole("dialog", { name: "Проверка сметы" });
  await dialog.getByLabel("Строки сметы").fill("Фильтр 1400\nИтого 1400");
  await dialog.getByRole("button", { name: "Проверить смету", exact: true }).click();
  await expect(dialog.getByRole("heading", { name: "Проверка неполная" })).toBeVisible();
  await expect(dialog.getByRole("heading", { name: "Замечаний не найдено" })).toHaveCount(0);
  available = true;
  await dialog.getByRole("button", { name: "Повторить загрузку" }).click();
  await expect(dialog.getByRole("heading", { name: "Замечаний не найдено" })).toBeVisible();
});

test("a five-page estimate keeps OCR coverage and hands a reattached original to the visit", async ({ page }) => {
  await page.route("https://telegram.org/**", route => route.abort());
  await expect(await page.request.post("/api/v1/auth/dev-login", {
    data: { telegramId: 783854000 + page.viewportSize()!.width },
  })).toBeOK();
  const { path } = await getActiveCar(page.request);
  await expect(await page.request.put(path + "/onboarding", { data: { skip: true } })).toBeOK();
  const text = "Пробег 85 630\nФильтр 1400\nИтого 1400";
  let scans = 0;
  await page.route("**/estimates/recognize", route => {
    scans++;
    return route.fulfill({ json: { text, scannedPages: 3 } });
  });
  const pages = [3, 4, 5, 6, 7];
  const pdf = [
    "%PDF-1.4",
    "1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj",
    "2 0 obj << /Type /Pages /Count 5 /Kids [3 0 R 4 0 R 5 0 R 6 0 R 7 0 R] >> endobj",
    ...pages.map(id => `${id} 0 obj << /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] >> endobj`),
    "trailer << /Root 1 0 R /Size 8 >>", "%%EOF",
  ].join("\n");
  await page.goto("/?action=estimate");
  const dialog = page.getByRole("dialog", { name: "Проверка сметы", exact: true });
  const file = { name: "five.pdf", mimeType: "application/pdf", buffer: Buffer.from(pdf) };
  await dialog.getByLabel("Файл сметы").setInputFiles(file);
  const coverage = dialog.locator("[data-estimate-coverage]");
  await expect(coverage).toContainText(/1–3 из 5.*Допишите/);
  await page.goto("/?action=estimate");
  await expect(dialog.getByLabel("Строки сметы")).toHaveValue(text);
  await expect(coverage).toContainText(/1–3 из 5.*Допишите/);
  await expect(dialog.getByText(/Чтобы приложить оригинал к визиту/)).toBeVisible();
  await dialog.getByLabel("Прикрепить оригинал сметы", { exact: true }).setInputFiles(file);
  await expect(coverage).toContainText("five.pdf");
  await expect(dialog.getByLabel("Строки сметы")).toHaveValue(text);
  expect(scans).toBe(1);
  await dialog.getByRole("button", { name: "Очистить", exact: true }).click();
  await expect(coverage).not.toContainText("five.pdf");
  await dialog.getByRole("button", { name: "Отменить очистку" }).click();
  await expect(coverage).toContainText("five.pdf");
  await dialog.getByRole("button", { name: "Проверить смету", exact: true }).click();
  await dialog.getByRole("button", { name: "Провести визит" }).click();
  const visit = page.getByRole("dialog", { name: "Визит на СТО" });
  await expect(visit.getByText("five.pdf", { exact: true }).filter({ visible: true })).toHaveCount(1);
  await visit.getByLabel("Сумма платежа").fill("1400");
  const km = visit.getByLabel("Пробег, км", { exact: true });
  await expect(km).toHaveValue("85630");
  await km.fill("99999999");
  const save = visit.getByRole("button", { name: "Сохранить", exact: true });
  await expect(visit.getByRole("alert")).toContainText("Проверьте пробег или оставьте поле пустым");
  await expect(save).toBeDisabled();
  await visit.locator("form:visible").evaluate((form: HTMLFormElement) => form.requestSubmit());
  await expect(save).toBeDisabled();
  expect((await (await page.request.get(path + "/expenses")).json()).items).toEqual([]);
  await km.fill("");
  await expect(save).toBeEnabled();
  await km.fill("85631");
  await expect(save).toBeEnabled();
  expect(scans).toBe(1);
});
