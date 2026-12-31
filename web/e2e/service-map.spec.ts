import type { Page } from "@playwright/test";
import type { CreateServiceLogResponse, ServiceMapResponse } from "../../shared/types.ts";
import { loginWithCar } from "./fixtures/seed-car.ts";
import { expect, expenseAmount, expenseSave, openCarTab, test } from "./garage.ts";

async function garage(page: Page, telegramId: number, name = "BMW 530i") {
  await page.route("https://telegram.org/**", (route) => route.abort());
  const path = await loginWithCar(page.request, telegramId);
  await expect(await page.request.patch(path, { data: { name, spec: "2020" } })).toBeOK();
  return path;
}

async function openMap(page: Page) {
  await page.goto("/");
  await openCarTab(page);
  await page.getByRole("group", { name: "Вид автомобиля" }).getByRole("button", { name: "Карта", exact: true }).click();
  const map = page.getByRole("region", { name: "История по узлам" });
  const diagram = map.getByRole("group", { name: "Карта узлов BMW" });
  await expect(diagram.getByRole("button")).toHaveCount(8);
  return { map, diagram };
}

async function checkWidth(page: Page) {
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(page.viewportSize()!.width);
}

test("все восемь узлов доступны касанием и с клавиатуры при крупном тексте", async ({ page, browserName }, testInfo) => {
  // Zone changes scroll to the summary. Keep the map still for screen-coordinate taps.
  await page.emulateMedia({ reducedMotion: "reduce" });
  await garage(page, 8163006);
  const { map, diagram } = await openMap(page);
  const names = ["Передняя подвеска", "Тормоза", "Коробка", "Кузов", "Колёса", "Задняя подвеска", "Электрика", "Мотор"];
  const selected = diagram.getByRole("button", { pressed: true });
  for (const name of names) {
    const button = diagram.getByRole("button", { name, exact: true });
    await expect(button).toContainText(name, { useInnerText: true });
    const bounds = await button.boundingBox();
    expect(bounds?.width, name).toBeGreaterThanOrEqual(44);
    expect(bounds?.height, name).toBeGreaterThanOrEqual(44);
    if (testInfo.project.use.hasTouch) await button.tap();
    else await button.click();
    await expect(selected).toHaveAccessibleName(name);
    await expect(map.getByRole("heading", { name, exact: true })).toBeVisible();
  }

  const car = diagram.locator("img");
  for (const x of [0.16, 0.84]) {
    for (const y of [0.2, 0.79]) {
      await diagram.getByRole("button", { name: "Кузов", exact: true }).click();
      await expect(selected).toHaveAccessibleName("Кузов");
      await car.scrollIntoViewIfNeeded();
      await expect(car).toBeInViewport({ ratio: 1 });
      const box = await car.boundingBox();
      if (!box) throw new Error("Автомобиль не виден");
      const px = box.x + box.width * x;
      const py = box.y + box.height * y;
      if (testInfo.project.use.hasTouch) await page.touchscreen.tap(px, py);
      else await page.mouse.click(px, py);
      await expect(selected).toHaveAccessibleName("Колёса");
    }
  }

  await page.addStyleTag({ content: ":root { font-size: 125% }" });
  await page.evaluate(() => document.fonts.ready);
  await checkWidth(page);
  await page.getByRole("group", { name: "Вид автомобиля" }).getByRole("button", { name: "Рентген", exact: true }).focus();
  for (const button of await diagram.getByRole("button").all()) {
    await page.keyboard.press(browserName === "webkit" ? "Alt+Tab" : "Tab");
    await expect(button).toBeFocused();
    const fits = await button.evaluate((el) => el.scrollWidth <= el.clientWidth && el.scrollHeight <= el.clientHeight);
    expect(fits, await button.innerText()).toBe(true);
    const name = await button.getAttribute("aria-label");
    if (!name) throw new Error("У кнопки узла нет названия");
    const lines = await button.getByText(name, { exact: true }).evaluate((label) =>
      Math.round(label.clientHeight / parseFloat(getComputedStyle(label).lineHeight)));
    expect(lines, name).toBeLessThanOrEqual(name.split(" ").length);
    await page.keyboard.press("Space");
    await expect(button).toHaveAttribute("aria-pressed", "true");
  }
});

test("редактирование узла остаётся выше карандаша при открытии и в конце карты", async ({ page }, testInfo) => {
  test.skip(!testInfo.project.use.hasTouch, "Mobile garage");
  await page.setViewportSize({ width: 393, height: 852 });
  const path = await garage(page, 8163020);
  await expect(await page.request.post(`${path}/issues`, { data: {
    title: "Стук на кочках", severity: "low", zones: ["front"],
  } })).toBeOK();
  await page.goto("/");
  await page.locator(".auto-photo").tap();
  const map = page.getByRole("region", { name: "История по узлам" });
  await map.getByRole("button", { name: "Передняя подвеска", exact: true }).tap();
  const edit = map.getByRole("button", { name: "Назначить узлы · Стук на кочках" });
  const pencil = page.locator(".tabbar .tab-plus");
  const checkClearance = async () => {
    await expect(edit).toBeInViewport({ ratio: 1 });
    await expect.poll(() => edit.evaluate(el => el.getBoundingClientRect().bottom))
      .toBeLessThan((await pencil.boundingBox())!.y);
  };
  await checkClearance();
  await map.evaluate(el => el.scrollIntoView({ block: "end", behavior: "instant" }));
  await checkClearance();
  await edit.tap();
  const assignment = page.getByRole("dialog");
  await expect(assignment.getByRole("checkbox", { name: "Передняя подвеска" })).toBeChecked();
});

test("карта, подготовка к СТО, заказ-наряд и назначение общего расхода", async ({ page }) => {
  const path = await garage(page, 8163001);
  const work = await page.request.post(`${path}/service-logs`, { data: {
    kind: "repair", title: "Передние колодки", doneDate: "2026-02-15", odometerKm: 86100, amountKopecks: 840000, zones: ["brakes"],
  } });
  await expect(work).toBeOK();
  await expect(await page.request.post(`${path}/odometer`, { data: { odometerKm: 92340 } })).toBeOK();
  const { log }: CreateServiceLogResponse = await work.json();
  await expect(await page.request.post(`${path}/attachments`, { multipart: {
    serviceLogId: String(log.id), file: { name: "order.pdf", mimeType: "application/pdf", buffer: Buffer.from("%PDF-1.4\n") },
  } })).toBeOK();
  await expect(await page.request.put(`${path}/warranties/2e721afb-e3eb-4a5c-8d2f-6459d6060c97`, { data: {
    serviceLogId: log.id, title: "Установка колодок", startDate: "2026-02-15", months: 60,
  } })).toBeOK();
  await expect(await page.request.post(`${path}/expenses`, { data: {
    category: "service", amountKopecks: 2400000, date: "2025-11-30", comment: "Чек за две работы",
  } })).toBeOK();
  await expect(await page.request.post(`${path}/issues`, { data: { title: "Стук на кочках", severity: "low", zones: ["front"] } })).toBeOK();
  await expect(await page.request.post(`${path}/maintenance`, { data: {
    title: "Моторное масло", kind: "service", intervalKm: 10000, lastDoneOdometerKm: 82500, zones: ["engine"],
  } })).toBeOK();
  await expect(await page.request.post(`${path}/symptoms`, {
    multipart: { note: "Скрип при торможении", zone: "brakes" }, headers: { "Idempotency-Key": "brakes" },
  })).toBeOK();

  const { map, diagram } = await openMap(page);
  await expect(diagram.getByRole("button", { name: "Мотор" })).toHaveAccessibleDescription(/Скоро ТО/);
  const front = diagram.getByRole("button", { name: "Передняя подвеска" });
  await expect(front).toHaveAccessibleDescription(/Открытое замечание/);
  await expect(front).toHaveAttribute("data-status", "issue");
  if (page.viewportSize()!.width < 768) {
    await diagram.getByRole("button", { name: "Передняя подвеска" }).click();
    const preview = map.locator(".map-next-preview");
    await expect(preview).toHaveText("Стук на кочках");
    await expect(preview).toBeInViewport({ ratio: 1 });
    const bounds = (await preview.boundingBox())!;
    expect(bounds.y + bounds.height).toBeLessThan((await page.locator(".tabbar").boundingBox())!.y);
  }
  await diagram.getByRole("button", { name: "Тормоза" }).click();
  const row = map.getByRole("article", { name: "Передние колодки" });
  await expect(row).toContainText(/С тех пор · 6\s?240\sкм/);
  await expect(row).toContainText(/8\s?400\s?₽/);
  await expect(row).toContainText(/Установка колодок · гарантия до/);
  await expect(map.getByRole("button", { name: "Записать ремонт" })).toBeInViewport();
  await checkWidth(page);
  await row.getByRole("button", { name: /Заказ-наряд · 1/ }).click();
  const sheet = page.getByRole("dialog");
  await expect(sheet.getByText("order.pdf")).toBeVisible();
  await sheet.getByRole("button", { name: "Готово" }).click();
  await map.getByRole("button", { name: "Перед СТО" }).click();
  await expect(map.getByRole("heading", { name: "Перед визитом в сервис" })).toBeInViewport();
  for (const name of ["Стук на кочках", "Моторное масло", "Скрип при торможении", "Передние колодки"]) {
    await expect(map.getByRole("article", { name })).toBeVisible();
  }
  await map.getByRole("button", { name: "К узлам" }).click();
  await map.getByRole("button", { name: /Без узла/ }).click();
  await map.getByRole("button", { name: "Назначить узлы · Чек за две работы" }).click();
  for (const name of ["Тормоза", "Мотор"]) await sheet.getByRole("checkbox", { name }).check();
  await sheet.getByRole("button", { name: "Сохранить" }).click();
  await expect(map.getByText("Нет записей без узла")).toBeVisible();
  await openMap(page);
  const shared = map.getByRole("article", { name: "Чек за две работы" });
  for (const name of ["Тормоза", "Мотор"]) {
    await diagram.getByRole("button", { name }).click();
    await expect(shared).toContainText(/Общая сумма · 24\s?000\s?₽/);
  }
  await map.getByRole("button", { name: "Все узлы списком" }).click();
  const list = map.getByRole("group", { name: "Список узлов" });
  await expect(list).not.toContainText(/24\s?000|32\s?400/);
  await expect(list).toContainText(/8\s?400/);
  await shared.getByRole("button", { name: "Открыть расход" }).click();
  await expect(page.getByRole("dialog", { name: "Изменить расход" })).toBeVisible();
});

test("повтор после потери ответа сохраняет один ремонт в выбранном узле", async ({ page }) => {
  const path = await garage(page, 8163002, "БМВ 520d");
  const { map, diagram } = await openMap(page);
  await diagram.getByRole("button", { name: "Задняя подвеска" }).press("Enter");
  await map.getByRole("button", { name: "Записать ремонт" }).click();
  const sheet = page.getByRole("dialog", { name: "Записать ремонт" });
  await expect(sheet.getByRole("checkbox", { name: "Задняя подвеска" })).toBeChecked();
  await sheet.getByLabel("Название работы").fill("Замена амортизаторов");
  await sheet.getByLabel("Стоимость, ₽").fill("12345,67");
  await checkWidth(page);
  await page.route(`**${path}/service-logs`, async (route) => {
    await expect(await route.fetch()).toBeOK();
    await route.abort("connectionreset");
  }, { times: 1 });
  await sheet.getByRole("button", { name: "Сохранить" }).click();
  await sheet.getByRole("button", { name: "Повторить" }).click();
  const entry = map.getByRole("article", { name: "Замена амортизаторов" });
  await expect(entry).toContainText(/12\s?345,67\s?₽/);
  const result: ServiceMapResponse = await (await page.request.get(`${path}/service-map`)).json();
  expect(result.logs).toHaveLength(1);
  expect(result.logs[0]?.amountKopecks).toBe(1234567);
  expect(result.assignments).toEqual([{ target: "log", id: result.logs[0]?.id, zones: ["rear"] }]);
  await entry.getByRole("button", { name: "Чек расхода" }).click();
  const receipt = page.getByRole("dialog", { name: "Изменить расход" });
  await expect(receipt).toBeVisible();
  await expenseAmount(page).fill("10500");
  await expenseSave(page).click();
  await expect(entry).toContainText(/10\s?500\s?₽/);
  await entry.getByRole("button", { name: "Чек расхода" }).click();
  await expect(receipt).toBeVisible();
  await expect(expenseAmount(page)).toHaveValue("10500");
});

test("новый симптом из открытой карты сразу виден у выбранного узла", async ({ page }) => {
  const path = await garage(page, 8163005);
  await expect(await page.request.post(`${path}/symptoms`, {
    multipart: { note: "Пропуски зажигания", zone: "engine" }, headers: { "Idempotency-Key": "engine" },
  })).toBeOK();
  const { map, diagram } = await openMap(page);
  await map.getByRole("button", { name: /Пропуски зажигания/ }).first().click();
  const sheet = page.getByRole("dialog");
  await sheet.getByRole("button", { name: "+ Запись" }).click();
  await sheet.getByLabel("Что происходит и когда").fill("Бьёт руль");
  await sheet.getByText("Узлы BMW").click();
  await sheet.getByLabel("Колёса").check();
  await sheet.getByRole("button", { name: "Сохранить" }).click();
  await sheet.getByRole("button", { name: "Закрыть" }).click();
  await diagram.getByRole("button", { name: "Колёса" }).click();
  await expect(map.getByRole("article", { name: "Бьёт руль" })).toBeVisible();
  await map.getByRole("button", { name: "Назначить узлы · Бьёт руль" }).click();
  await sheet.getByLabel("Колёса").uncheck();
  await sheet.getByRole("button", { name: "Сохранить" }).click();
  await expect(map.getByText("По этому узлу пока нет записей")).toBeVisible();
  await expect(map.locator(".map-triage, .map-empty")).toHaveCount(0);
  await map.getByRole("button", { name: /Без узла/ }).click();
  await expect(map.getByRole("article", { name: "Бьёт руль" })).toBeVisible();
});

test("повторный выбор карты отменяет переход к загружаемому рентгену", async ({ page }) => {
  await garage(page, 8163018);
  const chunk = /\/BmwXray-[^/]+\.js$/;
  const download = Promise.withResolvers<void>();
  await page.route(chunk, async route => {
    await download.promise;
    await route.continue();
  });
  const { diagram } = await openMap(page);
  const views = page.getByRole("group", { name: "Вид автомобиля" });
  const button = views.getByRole("button", { name: "Карта", exact: true });
  const requested = page.waitForRequest(chunk);
  try {
    await views.getByRole("button", { name: "Рентген" }).click();
    await requested;
    await button.click();
  } finally {
    download.resolve();
  }
  // Wait for the same module to execute and React to paint the resulting view.
  await page.evaluate(async url => {
    await import(url);
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  }, (await requested).url());
  await expect(button).toHaveAttribute("aria-pressed", "true");
  await expect(diagram).toBeVisible();
});

test("рентген загружается по запросу, вращается и сохраняет выбор при потере WebGL", async ({ page, browserName }, testInfo) => {
  await page.addInitScript(() => localStorage.setItem("checkin_theme_pref", "system"));
  const path = await garage(page, 8163003);
  await expect(await page.request.post(`${path}/service-logs`, { data: {
    kind: "repair", title: "Замена передних дисков", doneDate: "2026-05-12",
    odometerKm: 88930, amountKopecks: 2675000, zones: ["brakes"],
  } })).toBeOK();
  await expect(await page.request.post(`${path}/issues`, { data: {
    title: "Вибрация при торможении", zones: ["brakes"],
  } })).toBeOK();
  await page.emulateMedia({ colorScheme: "dark" });
  const chunks: string[] = [];
  page.on("request", (request) => { if (/BmwXray-.*\.js/.test(request.url())) chunks.push(request.url()); });
  const { map, diagram } = await openMap(page);
  await expect(diagram.getByRole("button", { name: "Тормоза" })).toHaveAttribute("aria-pressed", "true");
  expect(chunks).toHaveLength(0);
  if (browserName === "webkit") {
    await diagram.getByRole("button", { name: "Колёса", exact: true }).click();
    await expect(map.getByRole("heading", { name: "Колёса", exact: true })).toBeVisible();
    await page.evaluate(() => { HTMLCanvasElement.prototype.getContext = () => null; });
  }
  await page.getByRole("group", { name: "Вид автомобиля" }).getByRole("button", { name: "Рентген" }).click();
  const canvas = map.getByRole("group", { name: /Модель BMW/ });
  if (browserName === "chromium") {
    // A cold WebGL stage compiles its shaders before mounting the controls.
    await expect(canvas).toBeVisible({ timeout: 10_000 });
    const slider = map.getByRole("slider", { name: "Прозрачность кузова" });
    await expect(slider).toHaveValue("76");
    await page.emulateMedia({ colorScheme: "light" });
    await expect(page.locator("html")).toHaveAttribute("data-theme", "light");
    const picker = map.getByRole("combobox", { name: "Узлы автомобиля" });
    await expect(picker).toHaveValue("brakes");
    await expect(picker.getByRole("option")).toHaveCount(8);
    await expect(slider).toHaveValue("76");
    await checkWidth(page);
    await expect(map.getByRole("article", { name: "Замена передних дисков" })).toBeVisible();
    const size = await canvas.boundingBox();
    if (!size) throw new Error("Модель не отрисовалась");
    const position = { x: size.width * 0.27, y: size.height * 0.60 };
    if (testInfo.project.use.hasTouch) await canvas.tap({ position });
    else await canvas.click({ position });
    await expect(map.getByRole("heading", { name: "Мотор" })).toBeVisible();
    await map.getByRole("button", { name: "Предыдущий узел" }).click();
    await expect(picker).toHaveValue("electrical");
    await expect(map.getByRole("heading", { name: "Электрика" })).toBeVisible();
    await map.getByRole("button", { name: "Следующий узел" }).click();
    await expect(picker).toHaveValue("engine");
    await picker.selectOption("brakes");
    await canvas.scrollIntoViewIfNeeded();
    const initial = await canvas.screenshot();
    await canvas.press("ArrowRight");
    await expect.poll(async () => (await canvas.screenshot()).equals(initial)).toBe(false);
    const adjustments = map.getByRole("group", { name: "Поворот и масштаб" });
    const zoomIn = adjustments.getByRole("button", { name: "Приблизить модель" });
    const zoomOut = adjustments.getByRole("button", { name: "Отдалить модель" });
    await expect(zoomOut).toBeDisabled();
    await zoomIn.press("Enter");
    await expect(adjustments.getByRole("status")).toHaveText("125%");
    await expect(map.locator(".bmw-xray-canvas-host")).toHaveCSS("transform", /matrix\(1\.25/);
    await adjustments.getByRole("button", { name: "Повернуть влево" }).click();
    await map.getByRole("button", { name: "Сбросить поворот" }).click();
    await expect(zoomOut).toBeDisabled();
    await expect(map.locator(".bmw-xray-canvas-host")).toHaveCSS("transform", "none");
    await picker.selectOption("body");
    await expect(slider).toHaveValue("0");
    await slider.press("End");
    await expect(slider).toHaveValue("100");
    await picker.selectOption("wheels");
    await expect(map.getByRole("heading", { name: "Колёса", exact: true })).toBeVisible();
    await canvas.dispatchEvent("webglcontextlost");
  }
  // The active stage allows five seconds for WebGL to recover before switching to the diagram.
  await expect(map.getByRole("status").filter({ hasText: "3D недоступно" })).toBeVisible({ timeout: 10_000 });
  expect(chunks).toHaveLength(1);
  await expect(canvas).toHaveCount(0);
  await expect(diagram.getByRole("button")).toHaveCount(8);
  await expect(diagram.getByRole("button", { pressed: true })).toHaveAccessibleName("Колёса");
  await expect(map.getByRole("heading", { name: "Колёса", exact: true })).toBeVisible();
  await diagram.getByRole("button", { name: "Тормоза", exact: true }).click();
  await expect(diagram.getByRole("button", { name: "Тормоза" })).toHaveAttribute("aria-pressed", "true");
  await expect(map.getByRole("article", { name: "Замена передних дисков" })).toBeVisible();
});

test("для другой марки работает адаптивный список узлов без 3D-сцены и ассетов BMW", async ({ page }) => {
  const path = await garage(page, 8163004, "Volvo V60");
  await expect(await page.request.post(`${path}/service-logs`, { data: {
    kind: "repair", title: "Замена свечей", doneDate: "2026-02-20", odometerKm: 91000, amountKopecks: 640000, zones: ["engine"],
  } })).toBeOK();
  await expect(await page.request.post(`${path}/expenses`, { data: {
    category: "service", amountKopecks: 320000, date: "2026-02-21", comment: "Диагностика без узла",
  } })).toBeOK();

  const bmwRequests: string[] = [];
  const mapRequests: string[] = [];
  page.on("request", (r) => {
    if (/BmwXray|bmw-g30-/.test(r.url())) bmwRequests.push(r.url());
    if (/\/service-map/.test(r.url())) mapRequests.push(r.url());
  });

  await page.goto("/");
  await openCarTab(page);
  await expect(page.getByText(/Цифровая модель по вашим записям/)).toBeVisible();
  expect(mapRequests).toEqual([]);
  expect(bmwRequests).toEqual([]);

  await page.getByRole("group", { name: "Вид автомобиля" }).getByRole("button", { name: "Карта", exact: true }).click();
  const map = page.getByRole("region", { name: "История по узлам" });
  const list = map.getByRole("group", { name: "Карта систем автомобиля" });
  await expect(list).toBeVisible();
  await expect(list.getByRole("button")).toHaveCount(8);
  await expect(page.getByText("Карта узлов BMW")).toHaveCount(0);
  await expect(map.getByRole("button", { name: "3D-рентген" })).toHaveCount(0);

  await list.getByRole("button", { name: /Мотор/ }).click();
  await expect(map.getByRole("heading", { name: "Мотор", exact: true })).toBeVisible();
  await expect(map.getByRole("article", { name: "Замена свечей" })).toBeVisible();
  await checkWidth(page);
  expect(bmwRequests).toEqual([]);
});
