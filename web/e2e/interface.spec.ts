import { fileURLToPath } from "node:url";
import type { Page } from "@playwright/test";
import { expect, expenseAmount, getActiveCar, openSearch, test } from "./garage.ts";

// Use the bundled typeface for the pixel comparisons on both macOS and Linux.
// The full size matrix below also runs with unmodified platform fonts.
const visualStyle = fileURLToPath(new URL("./visual/fonts.css", import.meta.url));
const referenceScreens = new Set([
  "320-dark-garage", "320-light-journal", "375-light-garage", "375-dark-expense",
  "375-light-expense", "390-dark-assistant", "430-dark-service", "1440-dark-garage",
  "390-light-assistant", "430-dark-expenses", "430-light-maintenance", "430-light-profile",
  "767-dark-more", "768-light-garage", "1024-dark-expenses", "1280-dark-garage", "1440-light-garage",
]);

async function seedGarage(page: Page, telegramId: number, long = false) {
  await page.addInitScript(() => localStorage.setItem("checkin_theme_pref", "system"));
  await page.route("https://telegram.org/**", route => route.abort());
  await page.clock.setFixedTime(new Date("2026-12-12T12:00:00Z"));
  await expect(await page.request.post("/api/v1/auth/dev-login", { data: { telegramId } })).toBeOK();
  const { path } = await getActiveCar(page.request);
  await expect(await page.request.put(`${path}/onboarding`, {
    data: { name: long ? "BMW 530i xDrive · Семейный автомобиль" : "BMW 530i" },
  })).toBeOK();
  await expect(await page.request.post(path + "/odometer", {
    data: { recordedDate: "2026-12-12", odometerKm: 84312 },
  })).toBeOK();
  for (const data of [
    { category: "fuel", amountKopecks: 318050, liters: 44.2, comment: "АИ-95", date: "2026-12-12" },
    { category: "wash", amountKopecks: 95000, comment: "Мойка кузова", date: "2026-12-11" },
    { category: "parking", amountKopecks: 20000, comment: "Центр", date: "2026-12-10" },
    { category: "service", amountKopecks: long ? 9999999999 : 670000,
      comment: long ? "ДлинноеНазваниеБезПробелов".repeat(10) : "Замена масла", date: "2026-12-08" },
  ]) await expect(await page.request.post(`${path}/expenses`, { data })).toBeOK();
  await page.goto("/");
  if (page.viewportSize()!.width >= 768) await expect(page.locator(".last-refuel")).toContainText(/44,2/);
  await expect(page.locator(".auto-id :is(h1, h2) button")).toContainText("BMW 530i");
  await page.locator(".auto-photo").evaluate(async frame => { await frame.querySelector("img")?.decode(); });
  await page.evaluate(() => document.fonts.ready.then(() => undefined));
}

async function checkWidth(page: Page) {
  // A translated incoming panel temporarily extends the scroll bounds.
  await expect.poll(() => page.locator(".workspace-rail,.workspace-toolbar,.view-scroll,.mobile-scroll,.tabbar,.overlay-panel,.panel-body,.panel-head,.m-view,.auto-head,.mobile-month-total,.mobile-category-list,.service-tabs,.more-grid,.settings-group,.ask-form,.record-form")
    .evaluateAll(nodes => nodes.filter(el => el.scrollWidth > el.clientWidth + 1)
      .map(el => [el.className, el.scrollWidth, el.clientWidth, el.closest("[data-route]")?.getAttribute("data-route"),
        ...Array.from(el.querySelectorAll("*")).filter(child => child.getBoundingClientRect().right > el.getBoundingClientRect().right + 1)
          .slice(0, 8).map(child => child.getAttribute("class") || child.tagName)]))).toEqual([]);
}

const sizes = [null, { width: 375, height: 812 }, { width: 430, height: 932 }, { width: 767, height: 900 },
  { width: 768, height: 1024 }, { width: 1024, height: 768 }, { width: 1440, height: 900 }];
for (const size of sizes) {
  for (const colorScheme of ["light", "dark"] as const) {
    test('гараж и разделы: ' + (size?.width ?? "размер проекта") + ', ' + colorScheme, async ({ page }, info) => {
      test.skip(size !== null && info.project.name !== (size.width < 768 ? "chromium-320" : "desktop-1280"), "One project per extra size");
      if (size) await page.setViewportSize(size);
      const width = page.viewportSize()!.width;
      const prefix = width + "-" + colorScheme;
      await page.emulateMedia({ colorScheme, reducedMotion: "reduce" });
      await seedGarage(page, 749210000 + width * 2 + Number(colorScheme === "dark"));
      if (referenceScreens.has(prefix + "-expenses")) {
        // The server's latest completed month uses its own clock.
        await page.route("**/monthly-report", async route => {
          const url = new URL(route.request().url());
          url.searchParams.set("month", "2026-11");
          const response = await route.fetch({ url: url.href });
          if (!response.ok()) {
            await route.fulfill({ response });
            return;
          }
          const report = await response.json();
          await route.fulfill({
            response,
            json: {
              ...report,
              completedMonth: report.month,
              history: report.history.filter((entry: { month: string }) => entry.month <= report.month),
            },
          });
        });
      }
      await expect(page.locator("html")).toHaveAttribute("data-theme", colorScheme);
      const root = page.locator(".app-viewport");
      await expect(root).toHaveAttribute("data-layout", width < 768 ? "compact" : "wide");
      const light = colorScheme === "light";
      await expect(root.locator(".screen")).toHaveCSS("background-color", light ? "rgb(255, 255, 255)" : "rgb(0, 0, 0)");
      const record = root.locator(".tab-plus:visible");
      if (width < 768) {
        await expect(record.locator(".record-face")).not.toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
        await expect(record).toHaveCSS("color", light ? "rgb(0, 68, 147)" : "rgb(154, 207, 255)");
      } else {
        await expect(record).toHaveCSS("background-color", light ? "rgb(17, 27, 41)" : "rgb(162, 212, 255)");
        await expect(record).toHaveCSS("color", light ? "rgb(162, 212, 255)" : "rgb(10, 10, 10)");
      }
      async function capture(name: string) {
        await checkWidth(page);
        const screen = prefix + "-" + name;
        if (!referenceScreens.has(screen)) return;
        if (name === "garage") await page.getByText("План ТО не задан", { exact: true }).waitFor();
        if (name === "expenses" && width >= 768) await page.locator(".monthly-report").getByText("За этот месяц расходов нет", { exact: true }).waitFor();
        const suffix = process.platform === "darwin" ? "-darwin" : "";
        await expect(page).toHaveScreenshot(["mvp", screen + suffix + ".png"], {
          stylePath: visualStyle, maxDiffPixelRatio: 0.015,
        });
      }
      const tabs = page.getByRole("tablist", { name: "Разделы гаража" });
      const tab = (name: string) => tabs.getByRole("tab", { name, exact: true });
      await expect(tabs.getByRole("tab")).toHaveCount(5);
      await expect(tabs).toHaveAttribute("aria-orientation", width < 768 ? "horizontal" : "vertical");
      for (const label of ["Авто", "Сервис", "Помощник", "Расходы", "Ещё"]) await expect(tab(label)).toBeInViewport({ ratio: 1 });
      const pencil = page.getByRole("button", { name: "Новая запись", exact: true });
      await expect(pencil).toBeInViewport({ ratio: 1 });
      expect((await pencil.boundingBox())!.width).toBe(52);
      await capture("garage");
      await tab("Расходы").click();
      await expect(page.locator(".mobile-month-total")).toContainText(/11\s030,50/);
      await expect(page.locator(".chart-col")).toHaveCount(7);
      await capture("expenses");
      await page.getByRole("button", { name: "Журнал операций" }).click();
      await expect(page.getByRole("button", { name: /АИ-95/ })).toBeVisible();
      expect((await page.locator("[data-journal-period]").boundingBox())!.height).toBeGreaterThanOrEqual(44);
      await capture("journal");
      await page.getByRole("button", { name: "Новый расход", exact: true }).click();
      await expenseAmount(page).fill("2150,50");
      await capture("expense");
      await expenseAmount(page).fill("");
      await page.keyboard.press("Escape");
      await expect(page.getByRole("dialog")).toBeHidden();
      await tab("Сервис").click();
      await expect(page.getByRole("heading", { name: "План обслуживания" })).toBeVisible();
      await capture(colorScheme === "dark" ? "service" : "maintenance");
      for (const section of ["История", "Диагностика"]) {
        const button = page.getByRole("tab", { name: section, exact: true });
        await button.click();
        await expect(page.getByRole("tabpanel", { name: section, exact: true })).toBeVisible();
        await checkWidth(page);
      }
      await tab("Помощник").click();
      await expect(page.getByRole("textbox", { name: "Сообщение помощнику" })).toBeInViewport({ ratio: 1 });
      await expect(page.locator(".tab-plus")).toHaveCount(0);
      const questions = page.locator(".ask-ideas button");
      await expect(questions).toHaveCount(4);
      for (const question of await questions.all()) await expect(question).toBeInViewport({ ratio: 1 });
      await capture("assistant");
      await tab("Ещё").click();
      const more = page.locator(".more-grid");
      const marketplace = more.getByRole("link", { name: /^Запчасти/ });
      await expect(marketplace).toHaveAttribute("href", /\/parts\/\?car=\d+/);
      for (const name of ["В пути", "Мои авто", "Чеки и черновики", "Семья", "Настройки"]) {
        await expect(more.getByRole("button", { name: new RegExp("^" + name) })).toBeVisible();
      }
      await capture("more");
      const inbox = more.getByRole("button", { name: /^Чеки и черновики/ });
      await inbox.press("Enter");
      await expect(page.getByRole("dialog", { name: "Чеки и черновики" })).toBeVisible();
      await page.keyboard.press("Escape");
      await expect(inbox).toBeFocused();
      for (const name of ["В пути", "Настройки"]) {
        await page.locator(".more-grid").getByRole("button", { name: new RegExp("^" + name) }).click();
        await expect(page.getByRole("heading", { name, exact: true })).toBeVisible();
        if (name === "Настройки") await expect(page.locator(".settings-groups")).toBeVisible();
        await capture(name === "Настройки" ? "profile" : name);
        await page.getByRole("button", { name: "Назад", exact: true }).click();
      }
      const moreUrl = page.url();
      await marketplace.click();
      await expect(page.getByRole("heading", { name: "Запчасти", exact: true })).toBeVisible();
      await expect(page).toHaveURL(moreUrl);
      await expect(tab("Ещё")).toHaveAttribute("aria-selected", "true");
      await expect(page.getByRole("button", { name: "Запчасти · Autodoc", exact: true })).toBeVisible();
      await page.getByRole("button", { name: "Назад", exact: true }).click();
      await expect(marketplace).toBeFocused();
    });
  }
}

test("инструменты открываются поверх текущего раздела", async ({ page }, info) => {
  test.skip(info.project.name !== "chromium-320", "Compact tools");
  await seedGarage(page, 749312401);
  const tab = (name: string) => page.getByRole("tab", { name, exact: true });
  const dialog = (name: string) => page.getByRole("dialog", { name, exact: true });
  async function close(name: string) {
    await dialog(name).getByRole("button", { name: "Закрыть", exact: true }).click();
    await expect(dialog(name)).toBeHidden();
  }

  await page.getByRole("button", { name: "Масла, лампы и шины", exact: true }).click();
  await close("Шпаргалка по машине");
  await expect(tab("Авто")).toHaveAttribute("aria-selected", "true");

  await tab("Сервис").click();
  await tab("Диагностика").click();
  await page.getByRole("button", { name: "Инструменты сервиса" }).click();
  const service = dialog("Инструменты сервиса");
  const vehicleTools = service.getByRole("group", { name: "Автомобиль" });
  await expect(vehicleTools.getByRole("button", { name: "Симптомы и записи", exact: true })).toBeVisible();
  const records = service.getByRole("group", { name: "Планирование и документы" });
  const book = records.getByRole("button", { name: /Сервисная книжка\s*QR для покупателя/ });
  await expect(book.locator("small")).toHaveText("QR для покупателя");
  await service.getByRole("button", { name: "Шины", exact: true }).click();
  await expect(dialog("Шины").getByRole("heading", { name: "Сезонные шины" })).toBeVisible();
  await close("Шины");
  await expect(tab("Диагностика")).toHaveAttribute("aria-selected", "true");

  await tab("Расходы").click();
  if (page.viewportSize()!.width < 768) await page.locator("[data-show-report]").click();
  await page.getByRole("button", { name: "Аналитика и выписки" }).click();
  const analytics = dialog("Аналитика и выписки");
  await expect(analytics.getByRole("button", { name: "Сверка банковской выписки" })).toBeVisible();
  await analytics.getByRole("button", { name: "Стоимость владения" }).click();
  await close("Стоимость владения");
  await page.getByRole("button", { name: "Журнал операций" }).click();
  await page.getByRole("button", { name: "Инструменты журнала" }).click();
  const journal = dialog("Инструменты журнала");
  await expect(journal.getByRole("button", { name: "Импорт CSV / Excel" })).toBeVisible();
  await journal.getByRole("button", { name: "Прогноз обслуживания" }).click();
  await close("Прогноз расходов");
  await expect(page.getByRole("heading", { name: "Операции", exact: true })).toBeVisible();
  await expect(page).not.toHaveURL(/[?&]tools=/);
});

test("старые ссылки tools открывают текущие разделы", async ({ page }) => {
  await seedGarage(page, 749215000 + page.viewportSize()!.width);
  for (const [tools, route, entry] of [
    ["overview", "garage", ".home-dashboard"],
    ["maintenance", "service", "#m-svc-plan"],
    ["expenses", "expenses", ".money-overview"],
    ["journal", "journal", "[data-journal-period]"],
  ] as const) {
    await page.goto(`/?tools=${tools}`);
    await expect(page.locator(".app-viewport")).toHaveAttribute("data-route", route);
    await expect(page.locator(entry)).toBeVisible();
    await expect(page).not.toHaveURL(/[?&]tools=/);
    if (tools === "overview") await expect(page.getByRole("region", { name: "Последние операции" })).toContainText("АИ-95");
  }
});

test("стрелки переключают разделы вдоль оси панели", async ({ page }) => {
  await seedGarage(page, 749312000 + page.viewportSize()!.width);
  const tabs = page.getByRole("tablist").filter({ has: page.getByRole("tab", { name: "Авто", exact: true }) });
  const items = tabs.getByRole("tab");
  const vertical = await tabs.getAttribute("aria-orientation") === "vertical";
  await items.first().press(vertical ? "ArrowRight" : "ArrowDown");
  await expect(items.first()).toBeFocused();
  await page.keyboard.press(vertical ? "ArrowDown" : "ArrowRight");
  await expect(items.nth(1)).toBeFocused();
  await expect(items.nth(1)).toHaveAttribute("aria-selected", "true");
  for (const [key, item] of [["End", items.last()], ["Home", items.first()]] as const) {
    await page.keyboard.press(key);
    await expect(item).toBeFocused();
    await expect(item).toHaveAttribute("aria-controls", "mobile-view");
    await expect(tabs.locator('[aria-selected="true"]')).toHaveCount(1);
    await expect(page.locator("#mobile-view")).toHaveAttribute("aria-labelledby", (await item.getAttribute("id"))!);
  }
});

test("holding an inactive dock tab opens its menu without changing the route", async ({ page }) => {
  const width = page.viewportSize()!.width;
  test.skip(width >= 768, "Quick menus are compact only");
  await seedGarage(page, 749319000 + width);
  const home = page.locator("#tab-overview");
  const service = page.locator("#tab-maintenance");
  await expect(home).toHaveAttribute("aria-selected", "true");
  await service.hover();
  await page.mouse.down();
  const menu = page.getByRole("dialog", { name: "Сервис" });
  await expect(menu).toBeVisible();
  await page.mouse.up();
  await page.keyboard.press("Escape");
  await expect(menu).toBeHidden();
  await expect(home).toHaveAttribute("aria-selected", "true");
  await service.click();
  await expect(service).toHaveAttribute("aria-selected", "true");
});

test("крупный текст, длинная заметка и сумма не обрезают навигацию и поля", async ({ page }) => {
  await seedGarage(page, 749300000 + page.viewportSize()!.width, true);
  await page.evaluate(() => { document.documentElement.style.fontSize = "150%"; });
  await page.getByRole("link", { name: "К содержимому" }).press("Enter");
  await expect(page.getByRole("main")).toBeFocused();
  await expect(page.locator(".auto-mileage")).toContainText(/84\s312\s*км/);
  for (const name of ["Авто", "Сервис", "Помощник", "Ещё", "Расходы"]) {
    await page.getByRole("tab", { name, exact: true }).click();
    await expect(page.getByRole("tabpanel", { name, exact: true })).toBeVisible();
    await checkWidth(page);
  }
  const months = page.locator(".m-chart .chart-month");
  await expect(months).toHaveCount(7);
  const labels = months.or(page.locator(".mobile-category-list b"));
  expect(await labels.evaluateAll(elements => elements.filter(el => {
    const range = document.createRange();
    range.selectNodeContents(el);
    return new Set(Array.from(range.getClientRects(), rect => rect.top)).size > 1;
  }).map(el => el.textContent))).toEqual([]);
  const reading = page.locator(".mobile-month-total strong");
  await expect(reading).toHaveText(/100\s004\s330,49\s₽/);
  expect(await reading.evaluate(el => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
  await page.getByRole("button", { name: "Журнал операций" }).click();
  await expect(page.getByRole("button", { name: /ДлинноеНазвание/ })).toBeVisible();
  await checkWidth(page);
  await page.getByRole("button", { name: "Новый расход", exact: true }).press("Enter");
  await expenseAmount(page).fill("99 999 999,99");
  await checkWidth(page);
});

test("journal undo keeps a legacy expense in its finished trip", async ({ page }) => {
  await page.route("https://telegram.org/**", route => route.abort());
  await expect(await page.request.post("/api/v1/auth/dev-login", { data: { telegramId: 745890000 + page.viewportSize()!.width } })).toBeOK();
  const { path } = await getActiveCar(page.request);
  await expect(await page.request.put(path + "/onboarding", { data: { name: "Test car", odometerKm: 1000 } })).toBeOK();
  const start = await page.request.post(path + "/trips", {
    headers: { "Idempotency-Key": "journal-trip" }, data: { name: "Lake", odometerKm: 1000 },
  });
  await expect(start).toBeOK();
  const trip = path + "/trips/" + (await start.json()).id;
  const original = await page.request.post(path + "/expenses", {
    data: { category: "parking", amountKopecks: 1800, comment: "Lake parking" },
  });
  await expect(original).toBeOK();
  const finish = await page.request.post(trip + "/finish", { data: { odometerKm: 1100 } });
  await expect(finish).toBeOK();
  expect((await finish.json()).totalKopecks).toBe(1800);
  await page.goto("/");
  await page.getByRole("tab", { name: "Расходы", exact: true }).click();
  await page.getByRole("button", { name: "Журнал операций" }).click();
  await page.getByRole("button", { name: /Lake parking/ }).click();
  await page.locator("[data-delete-expense]").click();
  await page.locator("[data-confirm-delete] [data-delete-expense]").click();
  await page.getByRole("button", { name: "Отменить", exact: true }).click();
  await expect(page.getByText("Запись восстановлена", { exact: true })).toBeVisible();
  const restored = await page.request.get(trip + "/expenses");
  await expect(restored).toBeOK();
  expect((await restored.json()).items).toMatchObject([{ amountKopecks: 1800, comment: "Lake parking" }]);
});

for (const mac of [true, false]) {
  test.describe(mac ? "macOS" : "Windows", () => {
    const system = mac ? "Macintosh; Intel Mac OS X 10_15_7" : "Windows NT 10.0; Win64; x64";
    test.use({ userAgent: "Mozilla/5.0 (" + system + ") AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36" });
    test("широкая веб-версия: быстрый поиск, смена компоновки и сохранение черновика", async ({ page }, info) => {
      test.skip(info.project.name !== "desktop-1280", "Desktop keyboard");
      await seedGarage(page, mac ? 749311100 : 749311200);
      await expect(page.locator(".app-viewport")).toHaveAttribute("data-platform", mac ? "mac" : "desktop");
      await page.keyboard.press(mac ? "Meta+k" : "Control+k");
      const finder = page.getByRole("combobox", { name: "Искать записи, разделы и действия" });
      await finder.fill("Журнал операций");
      await finder.press("Enter");
      await expect(page.getByRole("button", { name: /АИ-95/ })).toBeVisible();
      await page.getByRole("button", { name: "Новый расход", exact: true }).click();
      await expenseAmount(page).fill("752,25");
      const panel = page.locator(".mobile-record-sheet");
      await panel.evaluate(async el => { await Promise.all(el.getAnimations().map(animation => animation.finished)); });
      const box = (await panel.boundingBox())!;
      if (mac) expect(box.y).toBe(0);
      else expect(box.x + box.width).toBeCloseTo(1280, 0);
      await page.setViewportSize({ width: 390, height: 844 });
      await expect(page.locator(".app-viewport")).toHaveAttribute("data-layout", "compact");
      await expect(expenseAmount(page)).toHaveValue("752,25");
      await expect.poll(() => panel.evaluate(el => {
        const { left, right, top, bottom } = el.getBoundingClientRect();
        return [Math.round(left), Math.round(right), Math.round(top) >= 0, Math.round(bottom)];
      })).toEqual([0, 390, true, 844]);
    });
  });
}

test("контраст основных текстовых токенов на поверхностях обеих тем", async ({ page }, info) => {
  test.skip(info.project.name !== "chromium-320", "Theme tokens do not vary by viewport");
  await page.addInitScript(() => localStorage.setItem("checkin_theme_pref", "system"));
  await page.route("https://telegram.org/**", route => route.abort());
  await page.goto("/");
  for (const colorScheme of ["light", "dark"] as const) {
    await page.emulateMedia({ colorScheme });
    await expect(page.locator("html")).toHaveAttribute("data-theme", colorScheme);
    const failures = await page.evaluate(() => {
      const root = getComputedStyle(document.documentElement);
      function luminance(token: string) {
        const value = root.getPropertyValue("--" + token).trim();
        if (!/^#(?:[0-9a-f]{3}|[0-9a-f]{6})$/i.test(value)) throw Error("Expected opaque hex for " + token);
        const hex = value.length === 4 ? value.slice(1).replace(/./g, "$&$&") : value.slice(1);
        return [0.2126, 0.7152, 0.0722].reduce((sum, weight, index) => {
          const channel = parseInt(hex.slice(index * 2, index * 2 + 2), 16) / 255;
          return sum + weight * (channel <= .04045 ? channel / 12.92 : ((channel + .055) / 1.055) ** 2.4);
        }, 0);
      }
      const belowAA: string[] = [];
      function check(foreground: string, surface: string) {
        const a = luminance(foreground);
        const b = luminance(surface);
        const ratio = (Math.max(a, b) + .05) / (Math.min(a, b) + .05);
        if (ratio < 4.5) belowAA.push(`${foreground} on ${surface} = ${ratio.toFixed(2)}`);
      }
      for (const surface of ["bg", "surface-1", "surface-2", "surface-sheet"]) {
        for (const color of ["ink-1", "ink-2", "ink-3", "accent", "danger", "success", "warning",
          "brand", "cat-fuel", "cat-service", "cat-insurance", "cat-wash", "cat-parking", "cat-tires", "cat-other"]) check(color, surface);
      }
      check("on-accent", "accent");
      check("on-accent", "brand");
      check("on-accent", "brand-hover");
      check("brand", "brand-soft");
      check("panel-ink", "panel-soft");
      check("warning", "panel-soft");
      check("ink-2", "panel-soft");
      for (const color of ["porcelain", "sky", "showroom-label", "showroom-alert"]) check(color, "graphite");
      check("on-accent", "ink-3");
      check("ink-1", "accent-soft");
      return belowAA;
    });
    expect(failures, colorScheme).toEqual([]);
  }
});

test("dock clearance, events, empty plan and appearance controls", async ({ page }) => {
  const width = page.viewportSize()!.width;
  await seedGarage(page, 749400000 + width);
  const deadlines = page.locator(".mobile-documents");
  await expect(deadlines.locator(".deadline-dial")).toHaveCount(2);
  await expect(deadlines.locator("[data-documents]")).toBeVisible();
  await expect(page.locator("[data-documents-inbox]")).toHaveCount(0);
  if (width < 768) {
    const scroll = page.locator(".mobile-scroll");
    await scroll.evaluate(el => { el.scrollTop = el.scrollHeight; });
    const tile = page.locator('[data-document-expiry="license"]');
    await expect(tile).toBeInViewport({ ratio: 1 });
    const bounds = (await tile.boundingBox())!;
    expect(bounds.y + bounds.height).toBeLessThanOrEqual((await page.locator(".tabbar").boundingBox())!.y);
  } else {
    await expect(page.locator(".workspace-toolbar .events-trigger")).toBeVisible();
    for (const size of [1024, width]) {
      await page.setViewportSize({ ...page.viewportSize()!, width: size });
      await expect.poll(() => deadlines.locator(".deadline-rings").evaluate(row => row.scrollWidth - row.clientWidth)).toBe(0);
      expect((await deadlines.boundingBox())!.width).toBeGreaterThan((await page.locator(".home-dashboard").boundingBox())!.width * .95);
    }
  }
  await page.locator(".events-trigger").click();
  await expect(page.locator(".events-panel")).toBeVisible();
  await page.keyboard.press("Escape");
  await page.locator("#tab-maintenance").click();
  const add = page.locator('[data-layout="compact"] [data-service-pencil], [data-layout="wide"] [data-plan-add]');
  await add.click();
  await expect(page.locator('.service-menu [data-action="add-plan"]')).toBeInViewport({ ratio: 1 });
  await page.keyboard.press("Escape");
  await expect(add).toBeFocused();
  await page.locator("#tab-more").click();
  await page.locator('.more-grid [data-route="profile"]').click();
  const themes = page.locator(".appearance").getByRole("menuitemradio");
  const trigger = page.locator(".theme-toggle");
  await trigger.press("ArrowDown");
  await expect(themes.first()).toBeFocused();
  await page.keyboard.press("ArrowDown");
  await expect(themes.nth(1)).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(trigger).toBeFocused();
  for (const index of [2, 1, 0]) {
    await page.locator(".theme-toggle").click();
    await themes.nth(index).click();
    await expect(themes).toHaveCount(0);
    await trigger.click();
    await expect(themes.nth(index)).toHaveAttribute("aria-checked", "true");
    await page.keyboard.press("Escape");
    const dark = index === 2 || (index === 0 && await page.evaluate(() => matchMedia("(prefers-color-scheme: dark)").matches));
    await expect(page.locator(".app-viewport .screen")).toHaveCSS("background-color", dark ? "rgb(0, 0, 0)" : "rgb(255, 255, 255)");
    expect(await page.evaluate(() => localStorage.getItem("checkin_theme_pref"))).toBe(["system", "light", "dark"][index]);
  }
});

test("mobile assistant keeps entry and voice controls usable across dock changes", async ({ page }) => {
  test.skip(page.viewportSize()!.width >= 768, "Mobile dock only");
  await seedGarage(page, 749415000 + page.viewportSize()!.width);
  const assistant = page.locator("#tab-assistant");
  const dock = page.locator(".tabbar .tabs");
  const before = (await dock.boundingBox())!;
  const pencil = (await page.locator(".tab-plus").boundingBox())!;
  expect(before.y - pencil.y - pencil.height).toBeGreaterThanOrEqual(8);
  const input = page.getByRole("textbox", { name: "Сообщение помощнику" });
  const voice = page.getByRole("button", { name: "Продиктовать вопрос" });
  for (const reducedMotion of ["no-preference", "reduce"] as const) {
    await page.emulateMedia({ reducedMotion });
    await assistant.click();
    await expect(input).toBeInViewport({ ratio: 1 });
    await expect(voice).toBeVisible();
    await expect(dock).toHaveCSS("width", before.width + "px");
    expect((await dock.boundingBox())!.x).toBe(before.x);
    const add = page.getByRole("button", { name: "Добавить запись в журнал" });
    expect((await add.boundingBox())!.y).toBeCloseTo((await voice.boundingBox())!.y, 0);
    await add.click();
    await expect(page.getByRole("dialog", { name: "Добавить в журнал" })).toBeVisible();
    await page.keyboard.press("Escape");
    await input.fill("Пробег");
    await page.evaluate(() => {
      const viewport = window.visualViewport!;
      Object.defineProperty(viewport, "height", { value: innerHeight - 240, configurable: true });
      viewport.dispatchEvent(new Event("resize"));
    });
    await expect(page.locator(".tabbar")).toBeHidden();
    await expect(page.locator(".ask-ideas")).toBeHidden();
    await expect(input).toBeFocused();
    await expect(voice).toBeHidden();
    await expect(page.locator(".ask-form .send-btn")).toBeEnabled();
    await expect(page.locator(".ask-form .send-btn")).toBeInViewport({ ratio: 1 });
    await input.clear();
    await expect(voice).toBeVisible();
    await page.evaluate(() => {
      const viewport = window.visualViewport!;
      Reflect.deleteProperty(viewport, "height");
      viewport.dispatchEvent(new Event("resize"));
    });
    await expect(assistant).toBeVisible();
    await expect(page.locator("[data-dock-motion]")).toHaveCount(0);
    await page.locator("#tab-overview").click();
    await expect(page.locator(".tab-plus")).toBeInViewport({ ratio: 1 });
  }
});

test("empty chat history returns to the current car's question field without clearing a draft", async ({ page }) => {
  test.skip(page.viewportSize()!.width < 768, "Phones show history only after a question");
  await seedGarage(page, 749439000 + page.viewportSize()!.width);
  await page.locator("#tab-assistant").click();
  const input = page.locator("#chat-input");
  await input.fill("Когда менять масло?");
  await page.locator("[data-chat-history]").click();
  const history = page.getByRole("dialog", { name: "История диалогов" });
  await expect(history).toContainText("BMW 530i");
  await expect(history).toContainText("История очищается при перезагрузке");
  await history.getByRole("button", { name: "Задать первый вопрос" }).click();
  await expect(history).toBeHidden();
  await expect(input).toBeFocused();
  await expect(input).toHaveValue("Когда менять масло?");
  await expect(page.locator(".ask-head [data-action=garage-list]")).toContainText("BMW 530i");
  await expect(page.locator(".bubble.user")).toHaveCount(0);
});

test("mobile quick questions preserve keyboard focus after activation", async ({ page }) => {
  test.skip(page.viewportSize()!.width >= 768, "Mobile dock only");
  await seedGarage(page, 749416000 + page.viewportSize()!.width);
  await page.locator("#tab-assistant").click();
  const prompt = page.locator(".ask-ideas button").first();
  await prompt.press("Enter");
  await expect(page.locator(".bubble.user")).toBeVisible();
  await expect(page.locator("#chat-input")).toBeFocused();
  await page.locator(".bubble-chip[data-prompt]").first().press("Enter");
  await expect(page.locator(".bubble.user")).toHaveCount(2);
  await expect(page.locator("#chat-input")).toBeFocused();
});

test("mobile expense requires a positive amount and keeps it visible over receipt actions", async ({ page }) => {
  test.skip(page.viewportSize()!.width >= 768, "Mobile expense sheet only");
  await seedGarage(page, 749496000 + page.viewportSize()!.width);
  await page.getByRole("tab", { name: "Расходы" }).click();
  await page.getByRole("button", { name: "Новый расход", exact: true }).click();
  const amount = expenseAmount(page);
  const save = page.locator("#rec-submit");
  const sheet = page.locator(".mobile-record-sheet");
  const grip = sheet.getByRole("button", { name: /^(Развернуть|Свернуть) форму$/ });
  await expect(sheet).toHaveAttribute("data-medium", "");
  await expect(grip).toHaveAttribute("aria-expanded", "false");
  await expect(sheet.getByRole("button", { name: "Отмена", exact: true })).toBeVisible();
  await expect(amount).toBeFocused();
  await grip.click();
  await expect(grip).toHaveAttribute("aria-expanded", "true");
  await expect(sheet).not.toHaveAttribute("data-medium");
  await grip.press("Enter");
  await expect(sheet).toHaveAttribute("data-medium", "");
  await expect(save).toBeDisabled();
  await amount.fill("0");
  await expect(save).toBeDisabled();
  const muted = await save.evaluate(el => getComputedStyle(el).color);
  await amount.fill("0,01");
  await expect(save).toBeEnabled();
  await expect(save).not.toHaveCSS("color", muted);
  await amount.fill("2080");
  await page.getByRole("button", { name: "Добавить чек или комментарий" }).click();
  const body = page.locator(".mobile-record-sheet .panel-body");
  const summary = page.locator(".mobile-record-sheet .panel-head .sub");
  await body.evaluate(el => { el.scrollTop = el.scrollHeight; });
  await expect(summary).toHaveText(/2\s080\s₽/);
  await expect(summary).toBeInViewport();
  await expect(page.locator(".record-receipt-actions")).toBeInViewport();
  await body.evaluate(el => { el.scrollTop = 0; });
  await expect(summary).toBeHidden();
});

test("mobile expense offers tires alongside other categories", async ({ page }) => {
  test.skip(page.viewportSize()!.width >= 768, "Mobile expense sheet only");
  await seedGarage(page, 749417000 + page.viewportSize()!.width);
  await page.getByRole("tab", { name: "Расходы" }).click();
  await page.getByRole("button", { name: "Журнал операций" }).click();
  await page.getByRole("button", { name: "Новый расход", exact: true }).click();
  const tires = page.locator(".cat-pick-row").getByRole("button", { name: "Шины", exact: true });
  await tires.press("Enter");
  await expect(tires).toHaveAttribute("aria-pressed", "true");
});

test("garage map keeps short actions and long service history clear of the tabs", async ({ page }) => {
  const width = page.viewportSize()!.width;
  test.skip(width >= 768, "Compact garage only");
  if (width === 320) await page.setViewportSize({ width, height: 568 });
  await seedGarage(page, 749497000 + width);
  const panel = page.locator(".map-detail");
  const openEngine = async () => {
    await page.locator(".auto-photo").click();
    await page.locator(".bmw-callout").filter({ hasText: "Мотор" }).first().tap();
    await expect(panel.locator(".map-zone-summary")).toBeInViewport({ ratio: 1 });
  };
  await openEngine();
  const actions = panel.locator(".map-tools");
  await expect(actions).toBeInViewport({ ratio: 1 });
  const tabs = page.locator(".tabbar");
  await expect.poll(async () => {
    const box = (await actions.boundingBox())!;
    return (await tabs.boundingBox())!.y - box.y - box.height;
  }).toBeGreaterThanOrEqual(8);

  const { path } = await getActiveCar(page.request);
  for (let i = 0; i < 10; i++) {
    await expect(await page.request.post(`${path}/service-logs`, {
      data: { kind: "repair", title: `Замена масла ${i}`, doneDate: "2026-05-12",
        odometerKm: 81930, zones: ["engine"], amountKopecks: 600000 },
    })).toBeOK();
  }
  await page.reload();
  await openEngine();
  const last = panel.locator(".map-entry").last();
  await last.scrollIntoViewIfNeeded();
  await expect(last).toBeInViewport({ ratio: 1 });
  const box = (await last.boundingBox())!;
  expect(box.y + box.height).toBeLessThanOrEqual((await tabs.boundingBox())!.y);
});

test("parking amount correction and trip budget at double text size", async ({ page }) => {
  test.skip(page.viewportSize()!.width >= 768, "Compact road view only");
  await seedGarage(page, 749426000 + page.viewportSize()!.width);
  await page.evaluate(() => { document.documentElement.style.fontSize = "200%"; });
  await page.getByRole("tab", { name: "Ещё" }).click();
  await page.locator(".more-road").click();
  await page.locator("[data-trip-new]").click();
  await page.locator("[name=route]").fill("Казань — Самара");
  await page.locator("[name=budget]").fill("6000");
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("button", { name: "Начать поездку" }).click();
  await expect(page.locator(".mobile-trip-budget")).toBeVisible();
  const parking = page.locator("[data-action=parking]");
  await parking.click();
  await dialog.locator("[name=place]").fill("У вокзала");
  await dialog.getByRole("button", { name: "Я припарковался" }).click();
  await expect(dialog).toBeHidden();
  await parking.click();
  const cost = dialog.locator("[name=cost]");
  await cost.fill("0");
  const save = dialog.getByRole("button", { name: "Завершить и записать расход" });
  await save.click();
  await expect(cost).toBeFocused();
  await expect(cost).toHaveAttribute("aria-invalid", "true");
  await page.keyboard.type("275");
  await expect(cost).toHaveValue("275");
  await expect(cost).not.toHaveAttribute("aria-invalid", "true");
  await dialog.locator("[name=inTrip]").check();
  await save.click();
  await expect(dialog).toBeHidden();
  const budget = page.locator(".mobile-trip-budget");
  await expect(budget).toContainText(/275\s*₽ из 6\s000\s*₽/);
  expect(await budget.locator("span > span").evaluate(el => {
    const range = document.createRange();
    range.selectNodeContents(el);
    return new Set(Array.from(range.getClientRects(), rect => rect.top)).size;
  })).toBe(1);
});

test("service menu fits its actions and keeps keyboard navigation visible", async ({ page }) => {
  test.skip(page.viewportSize()!.width >= 768, "Compact service only");
  await seedGarage(page, 749423000 + page.viewportSize()!.width);
  await page.getByRole("tab", { name: "Сервис" }).click();
  const add = page.locator('[data-layout="compact"] [data-service-pencil], [data-layout="wide"] [data-plan-add]');
  await add.press("Enter");
  const menu = page.locator(".service-menu");
  const actions = menu.getByRole("button");
  await expect(actions.first()).toBeFocused();
  await expect(menu.locator("[data-action=add-service] small")).toHaveText("Уже сделали");
  await expect(menu.locator("[data-action=add-plan] small")).toHaveText("Нужно сделать");
  expect(await menu.evaluate(el => el.getBoundingClientRect().bottom -
    el.lastElementChild!.getBoundingClientRect().bottom)).toBeLessThan(12);
  await menu.locator("[data-action=add-plan]").press("Enter");
  await expect(page.locator(".mobile-service-sheet")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(add).toBeFocused();

  await page.setViewportSize({ width: 320, height: 280 });
  await page.evaluate(() => { document.documentElement.style.fontSize = "200%"; });
  await page.locator("[data-service-pencil]").press("Enter");
  await expect(actions.first()).toBeFocused();
  await expect(menu).toBeInViewport({ ratio: 1 });
  const icons = menu.locator("button > svg");
  await expect(icons).toHaveCount(3);
  expect(await icons.evaluateAll(items => items.every(item => {
    const { width, height } = item.getBoundingClientRect();
    return Math.min(width, height) >= 24;
  }))).toBe(true);
  await page.keyboard.press("End");
  await expect(actions.last()).toBeInViewport({ ratio: 1 });
  await page.keyboard.press("Home");
  await expect(actions.first()).toBeInViewport({ ratio: 1 });
});

test("service sections adapt to large text and issue priority updates in place", async ({ page }) => {
  test.skip(page.viewportSize()!.width >= 768, "Compact service only");
  await seedGarage(page, 749427000 + page.viewportSize()!.width);
  const { path } = await getActiveCar(page.request);
  await expect(await page.request.post(path + "/issues", {
    data: { title: "Стук в подвеске", severity: "low", reportedDate: "2026-05-12" },
  })).toBeOK();
  await page.reload();
  await page.getByRole("tab", { name: "Сервис" }).click();
  const sections = page.getByRole("combobox", { name: "Разделы сервиса" });
  await expect(sections).toBeHidden();
  await page.getByRole("tab", { name: "История" }).click();
  await page.evaluate(() => { document.documentElement.style.fontSize = "200%"; });
  await expect(sections).toHaveValue("history");
  await expect(sections.locator("option")).toHaveText(["План", "История", "Диагностика"]);
  await expect(page.locator(".history-actions button")).toHaveCount(2);
  await expect(page.getByText("Запишите работу вручную или загрузите заказ-наряд.")).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Проверить смету", exact: true })).toBeVisible();
  await sections.selectOption("diag");
  const issue = page.getByRole("button", { name: /Стук в подвеске/ });
  await expect(issue).toContainText("Низкая важность");
  await issue.click();
  const dialog = page.getByRole("dialog", { name: "Замечание", exact: true });
  await expect(dialog.getByRole("button", { name: "Удалить замечание", exact: true })).toBeVisible();
  await dialog.locator("[name=severity]").selectOption("high");
  await dialog.getByRole("button", { name: "Сохранить", exact: true }).click();
  await expect(issue).toContainText("Высокая важность");
  await sections.selectOption("plan");
  await expect(page.getByRole("heading", { name: "План обслуживания" })).toBeVisible();
  await sections.selectOption("diag");
  await issue.click();
  await dialog.getByRole("button", { name: "Записать ремонт и закрыть" }).click();
  const repair = page.getByRole("dialog", { name: "Закрыть замечание" });
  await expect(repair).toContainText("Стук в подвеске");
  const cost = repair.locator("[name=costRubles]");
  const category = repair.getByLabel("Категория расхода");
  await expect(category).toHaveCount(0);
  await cost.fill("0");
  await expect(category).toHaveCount(0);
  await cost.fill("950");
  await expect(category).toHaveValue("service");
  await cost.clear();
  await expect(category).toHaveCount(0);
});

test("a first due date cannot enable saving a task without a name", async ({ page }) => {
  test.skip(page.viewportSize()!.width >= 768, "Compact service only");
  await seedGarage(page, 749429000 + page.viewportSize()!.width);
  await page.getByRole("tab", { name: "Сервис" }).click();
  await page.locator('[data-layout="compact"] [data-service-pencil], [data-layout="wide"] [data-plan-add]').click();
  await page.locator(".service-menu [data-action=add-plan]").click();
  const sheet = page.locator(".mobile-service-sheet");
  const save = sheet.getByRole("button", { name: "Добавить в план" });
  const name = sheet.locator("[name=taskName]");
  const date = sheet.locator("[name=dueDate]");
  await expect(save).toBeDisabled();
  await date.fill("2027-01-10");
  await expect(save).toBeDisabled();
  await name.fill("   ");
  await expect(save).toBeDisabled();
  await sheet.getByRole("button", { name: "Сбросить срок" }).click();
  await expect(date).toHaveValue("");
  await expect(save).toBeDisabled();
  await date.fill("2027-01-10");
  await name.fill("Заменить щётки");
  await expect(save).toBeEnabled();
  await expect(date).toHaveValue("2027-01-10");
  await name.clear();
  await expect(save).toBeDisabled();
});

test("clearing the first due date keeps the task name", async ({ page }) => {
  test.skip(page.viewportSize()!.width >= 768, "Compact service only");
  await seedGarage(page, 749428000 + page.viewportSize()!.width);
  await page.getByRole("tab", { name: "Сервис" }).click();
  await page.locator('[data-layout="compact"] [data-service-pencil], [data-layout="wide"] [data-plan-add]').click();
  await page.locator(".service-menu [data-action=add-plan]").click();
  const sheet = page.locator(".mobile-service-sheet");
  const name = sheet.locator("[name=taskName]");
  const date = sheet.locator("[name=dueDate]");
  await name.fill("Проверить щётки");
  await date.fill("2027-01-10");
  await expect(sheet.getByText("Указать дату")).toHaveCount(0);
  await sheet.getByRole("button", { name: "Сбросить срок" }).click();
  await expect(date).toHaveValue("");
  await expect(name).toHaveValue("Проверить щётки");
  await sheet.getByRole("button", { name: "Добавить в план" }).click();
  await expect(page.getByRole("button", { name: /Проверить щётки/ })).toContainText("Без срока");
});

test("recurring service tasks remain readable after saving", async ({ page }) => {
  test.skip(page.viewportSize()!.width >= 768, "Compact service only");
  await seedGarage(page, 749425000 + page.viewportSize()!.width);
  const { path } = await getActiveCar(page.request);
  const { odometerUpdatedAt } = await (await page.request.get(path)).json();
  const reading = new Date(odometerUpdatedAt + "T12:00:00Z");
  await page.clock.setFixedTime(reading);
  await page.evaluate(() => { document.documentElement.style.fontSize = "200%"; });
  await page.getByRole("tab", { name: "Сервис" }).click();
  await page.locator('[data-layout="compact"] [data-service-pencil], [data-layout="wide"] [data-plan-add]').click();
  await page.locator(".service-menu [data-action=add-plan]").click();
  const sheet = page.locator(".mobile-service-sheet");
  await sheet.locator("[name=taskName]").fill("Замена масла");
  await sheet.locator("[name=period]").selectOption("km");
  await sheet.locator("[name=km]").fill("10000");
  await sheet.getByRole("button", { name: "Добавить в план" }).click();
  const task = page.getByRole("button", { name: /Замена масла/ });
  await expect(task).toContainText(/Каждые 10\s000\sкм/);
  await expect(task).toContainText(/Осталось 10\s000\sкм/);
  expect(await task.evaluate(el => el.querySelector(".r-meta")!.getBoundingClientRect().bottom <=
    el.querySelector(".task-row-status")!.getBoundingClientRect().top)).toBe(true);
  await page.getByRole("tab", { name: "Авто" }).click();
  await page.clock.setFixedTime(new Date(reading.getTime() + 30 * 86400000));
  await page.getByRole("tab", { name: "Сервис" }).click();
  await expect(task).toContainText(/На 94\s312\sкм/);
});

test("service history keeps large mileage readable and restores focus", async ({ page }) => {
  test.skip(page.viewportSize()!.width >= 768, "Compact service only");
  await seedGarage(page, 749424000 + page.viewportSize()!.width);
  const { path } = await getActiveCar(page.request);
  await expect(await page.request.post(path + "/service-logs", { data: {
    kind: "repair", title: "Замена колодок", doneDate: "2026-05-12", odometerKm: 81930,
    zones: ["brakes"], amountKopecks: 600000,
  } })).toBeOK();
  await page.reload();
  await page.evaluate(() => { document.documentElement.style.fontSize = "200%"; });
  await page.getByRole("tab", { name: "Сервис" }).click();
  await expect(page.getByRole("tablist", { name: "Разделы сервиса" })).toBeHidden();
  const sections = page.getByRole("combobox", { name: "Разделы сервиса" });
  await sections.selectOption("history");
  await expect(sections).toHaveValue("history");
  const row = page.getByRole("button", { name: /Замена колодок/ });
  await expect(row).toContainText(/81\s930\sкм/);
  expect(await row.locator(".r-meta").evaluate(el => {
    const range = document.createRange();
    const text = el.firstChild!;
    range.setStart(text, text.textContent!.indexOf("81"));
    range.setEnd(text, text.textContent!.length);
    return range.getClientRects().length;
  })).toBe(1);
  await row.press("Enter");
  await expect(page.getByRole("dialog")).toContainText(/6\s000\s₽/);
  await page.keyboard.press("Escape");
  await expect(row).toBeFocused();
});

test("document expiry returns focus to the row and then the garage", async ({ page }) => {
  test.skip(page.viewportSize()!.width >= 768, "Compact garage only");
  await seedGarage(page, 749422000 + page.viewportSize()!.width);
  const { path } = await getActiveCar(page.request);
  await expect(await page.request.post(path + "/insurance-policies", { data: {
    kind: "osago", company: "Тест", policyNumber: "123456", startDate: "2024-01-01",
    endDate: "2025-01-01", premiumKopecks: null, notes: "",
  } })).toBeOK();
  await page.reload();
  await page.evaluate(() => { document.documentElement.style.fontSize = "200%"; });
  const opener = page.locator("[data-documents]");
  await opener.press("Enter");
  const dialog = page.getByRole("dialog");
  const policy = dialog.locator('[data-document-row^="policy-"]');
  await policy.press("Enter");
  const expiry = dialog.locator("div.r-row:has(.mobile-doc-status)");
  await expect(expiry).toContainText("01.01.2025");
  expect(await expiry.evaluate(row => row.querySelector(".r-main")!.getBoundingClientRect().bottom <=
    row.querySelector(".mobile-doc-status")!.getBoundingClientRect().top)).toBe(true);
  await page.keyboard.press("Escape");
  await expect(policy).toBeFocused();
  const license = dialog.getByRole("button", { name: /Водительские права/ });
  await license.press("Enter");
  const date = dialog.locator('input[type="date"]');
  await expect(date).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(license).toBeFocused();
  await license.press("Enter");
  await date.fill("2025-05-05");
  await dialog.getByRole("button", { name: "Сохранить" }).click();
  await expect(license).toContainText("Срок истёк");
  await expect(license).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(opener).toBeFocused();
  const card = page.locator('[data-document-expiry="license"]');
  await expect(card).toContainText("05.05.2025");
  const carTitle = page.locator(".auto-id :is(h1, h2) button");
  expect(await carTitle.evaluate(el => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
  for (const label of [card.locator(".mobile-doc-card-date"), card.locator("strong")]) {
    expect(await label.evaluate(el => {
      const range = document.createRange();
      range.selectNodeContents(el);
      return range.getClientRects().length;
    })).toBe(1);
  }
});

test("vehicle picker keeps large titles readable and restores focus", async ({ page }) => {
  test.skip(page.viewportSize()!.width >= 768, "Compact garage only");
  await seedGarage(page, 749498000 + page.viewportSize()!.width, true);
  await page.evaluate(() => { document.documentElement.style.fontSize = "200%"; });
  const trigger = page.locator(".auto-id :is(h1, h2) button");
  await trigger.press("Enter");
  const dialog = page.getByRole("dialog");
  const manage = dialog.getByRole("button", { name: /Добавление и архив машин/ });
  const title = "Мои авто";
  for (const managing of [false, true]) {
    const heading = dialog.getByRole("heading", { name: title, exact: true });
    await expect(heading).toBeVisible();
    expect(await heading.evaluate(el => {
      const range = document.createRange();
      range.selectNodeContents(el);
      return range.getClientRects().length;
    })).toBeLessThanOrEqual(title.split(" ").length);
    if (!managing) await manage.press("Enter");
    else await expect(manage).toBeHidden();
  }
  await dialog.getByRole("button", { name: "Назад", exact: true }).press("Enter");
  await expect(manage).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(trigger).toBeFocused();
});

test("odometer validation respects miles and clears after correction", async ({ page }) => {
  test.skip(page.viewportSize()!.width >= 768, "Compact garage only");
  await page.addInitScript(() => localStorage.setItem("checkin.region.v1", JSON.stringify({
    distance: "mi", volume: "l", region: "ru-RU",
  })));
  await seedGarage(page, 749421000 + page.viewportSize()!.width);
  const mileage = page.locator(".auto-mileage");
  await mileage.press("Enter");
  const field = page.locator("#car-odo-input");
  const scan = page.getByRole("button", { name: "Фото приборной панели" });
  await expect(scan).toBeVisible();
  expect((await scan.boundingBox())!.height).toBeGreaterThanOrEqual(44);
  await field.fill("0");
  await expect(page.locator("#car-odo-error")).toHaveText("Проверьте пробег в милях");
  await expect(field).toHaveAttribute("aria-invalid", "true");
  await expect(page.locator(".odo-save-btn")).toBeDisabled();
  await field.fill("52400");
  await expect(page.locator("#car-odo-error")).toBeHidden();
  await expect(page.locator(".odo-save-btn")).toBeEnabled();
  await page.keyboard.press("Escape");
  const confirm = page.getByRole("alertdialog", { name: "Закрыть без сохранения?" });
  await confirm.getByRole("button", { name: "Продолжить ввод" }).click();
  await expect(field).toHaveValue("52400");
  await page.keyboard.press("Escape");
  await confirm.getByRole("button", { name: "Не сохранять" }).click();
  await expect(mileage).toBeFocused();
});

test("large text keeps journal rows and expense fields distinct", async ({ page }) => {
  test.skip(page.viewportSize()!.width >= 768, "Mobile journal only");
  await seedGarage(page, 749419000 + page.viewportSize()!.width, true);
  await page.evaluate(() => { document.documentElement.style.fontSize = "200%"; });
  await page.getByRole("tab", { name: "Расходы" }).click();
  await page.getByRole("button", { name: "Журнал операций" }).click();
  const fuel = page.getByRole("button", { name: /АИ-95/ }).first();
  await expect(fuel).toBeVisible();
  for (const label of [fuel.locator(".op-title"), page.locator(".journal-category span")]) {
    expect(await label.evaluate(el => {
      const range = document.createRange();
      range.selectNodeContents(el);
      return range.getClientRects().length;
    })).toBe(1);
  }
  await fuel.press("Enter");
  await expect(page.getByRole("dialog")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(fuel).toBeFocused();
  await page.getByRole("button", { name: "Новый расход", exact: true }).click();
  const date = page.locator("#rec-day");
  await expect(date).toBeVisible();
  expect(await date.evaluate(input => {
    const label = input.closest(".field")!.querySelector("label")!.getBoundingClientRect();
    const field = input.getBoundingClientRect();
    return label.bottom <= field.top || label.right <= field.left;
  })).toBe(true);
  const categories = page.locator(".cat-pick-row button");
  await expect(categories).toHaveCount(7);
  expect(await categories.evaluateAll(buttons => buttons.every(b => b.scrollWidth <= b.clientWidth + 1))).toBe(true);
  await page.getByRole("button", { name: "Парковка", exact: true }).click();
  await expect(page.getByRole("button", { name: "Парковка", exact: true })).toHaveAttribute("aria-pressed", "true");
});

test("compact screens reflow at double text size", async ({ page }) => {
  test.skip(page.viewportSize()!.width >= 768, "Compact layout only");
  await seedGarage(page, 749418000 + page.viewportSize()!.width, true);
  const { path } = await getActiveCar(page.request);
  await expect(await page.request.post(`${path}/maintenance`, {
    data: { kind: "service", title: "Замена тормозной жидкости", dueDate: "2027-01-10", expectedAmountKopecks: 450000 },
  })).toBeOK();
  await page.reload();
  const vehicle = page.getByRole("heading", { name: "BMW 530i xDrive · Семейный автомобиль" }).getByRole("button");
  await expect(vehicle).toBeVisible();
  const normalSize = await vehicle.evaluate(el => parseFloat(getComputedStyle(el).fontSize));
  await page.evaluate(() => { document.documentElement.style.fontSize = "200%"; });
  await checkWidth(page);
  await expect(vehicle).toHaveCSS("font-size", normalSize * 2 + "px");
  expect(await vehicle.evaluate(el => {
    const text = document.createRange();
    text.selectNodeContents(el.querySelector("span")!);
    const bounds = el.getBoundingClientRect();
    const lines = Array.from(text.getClientRects());
    return lines.length > 1 && lines.every(line => line.left >= bounds.left - 1 && line.right <= bounds.right + 1
      && line.top >= bounds.top - 1 && line.bottom <= bounds.bottom + 1);
  })).toBe(true);
  await expect(page.locator(".auto-mileage strong")).toContainText(/84\s312\s*км/);
  await page.locator("#tab-assistant").click();
  await expect(page.locator(".ask-ideas button").first()).toBeVisible();
  expect(await page.locator(".ask-ideas button").evaluateAll(items =>
    items.every(el => el.scrollHeight <= el.clientHeight + 1))).toBe(true);
  await page.getByRole("tab", { name: "Расходы" }).click();
  await page.locator("[data-show-reserve]").click();
  await expect(page.getByRole("region", { name: "Резерв на 90 дней" }).getByRole("listitem")).toHaveCount(1);
  await page.addStyleTag({ content: ".home-reserve-link { letter-spacing: 0.12em; }" });
  const reserve = page.locator(".home-reserve");
  expect(await reserve.evaluate(el => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
  await expect(page.locator(".chart-month")).toHaveCount(7);
  await checkWidth(page);
  const scroll = page.locator(".mobile-scroll");
  await scroll.evaluate(el => el.scrollTo(0, 100));
  await expect.poll(() => scroll.evaluate(el => el.scrollTop)).toBeGreaterThan(0);
  await expect(page.getByRole("heading", { name: "Расходы", exact: true })).toHaveCount(1);
  const title = page.locator("[data-show-report] strong");
  await title.scrollIntoViewIfNeeded();
  await expect(title).toBeInViewport({ ratio: 1 });
  function lineCount(el: Element) {
    const range = document.createRange();
    range.selectNodeContents(el);
    return range.getClientRects().length;
  }
  expect(await title.evaluate(el => el.scrollWidth <= el.clientWidth + 1 && el.scrollHeight <= el.clientHeight + 1)).toBe(true);
  await title.evaluate(el => { el.style.letterSpacing = "0.12em"; });
  expect(await title.evaluate(el => el.scrollWidth <= el.clientWidth + 1 && el.scrollHeight <= el.clientHeight + 1)).toBe(true);
  await checkWidth(page);
  await page.getByRole("tab", { name: "Ещё", exact: true }).click();
  await page.locator(".more-grid [data-route=profile]").click();
  const language = page.getByText("Русский", { exact: true });
  await expect(language).toBeVisible();
  expect(await language.evaluate(lineCount)).toBe(1);
});

test("stop a pending assistant response and retry the question", async ({ page }) => {
  await seedGarage(page, 749410000 + page.viewportSize()!.width);
  await page.locator("#tab-assistant").click();
  const field = page.locator("#chat-input");
  await field.fill("Сколько потратил за месяц?");
  let resume!: () => void;
  const blocked = new Promise<void>(resolve => { resume = resolve; });
  await page.route("**/summary?*", async route => {
    await blocked;
    await route.abort();
  }, { times: 1 });
  const request = page.waitForRequest("**/summary?*");
  if (page.viewportSize()!.width < 768) await page.getByRole("button", { name: "Отправить", exact: true }).tap();
  else await field.press("Enter");
  await request;
  try {
    await page.locator(".send-btn:has(.stop-response)").click();
    await expect(page.locator(".bubble.bot")).toContainText("Ответ остановлен");
  } finally {
    resume();
  }
  await page.locator(".bubble-chip").first().click();
  await expect(page.locator(".bubble.bot")).toContainText(/11\s030,50/);
  await expect(page.locator(".bubble.user")).toHaveCount(1);
});

test("month switching keeps totals and category links in sync", async ({ page }) => {
  await seedGarage(page, 749420000 + page.viewportSize()!.width);
  const { path } = await getActiveCar(page.request);
  await expect(await page.request.post(path + "/expenses", {
    data: { category: "wash", amountKopecks: 98700, date: "2026-11-15", comment: "November wash" },
  })).toBeOK();
  await page.reload();
  await page.locator("#tab-expenses").click();
  const ruble = await page.evaluate(async () => (await document.fonts.load("620 17px Manrope", "₽")).length);
  expect(ruble).toBeGreaterThan(0);
  const picker = page.locator(".expense-month");
  await picker.selectOption("2026-11");
  await expect(page.locator(".mobile-month-total")).toContainText("987");
  async function expectCategories(count: number) {
    const mobile = page.viewportSize()!.width < 768;
    if (mobile) await page.getByRole("button", { name: "Аналитика расходов" }).click();
    await expect(page.locator(mobile ? ".spend-legend > *" : ".mobile-category-list button")).toHaveCount(count);
    if (mobile) await page.locator(".spend-heading").getByRole("button", { name: "Свернуть" }).click();
  }
  await expectCategories(1);
  await page.locator(".chart-col.cur").click();
  await expect(page.locator(".chart-readout")).toContainText("987");
  await page.locator(".chart-col.cur").press("ArrowLeft");
  await expect(page.locator(".chart-readout")).toContainText("Октябрь 2026");
  await expect(picker).toHaveValue("2026-11");
  await page.locator(".chart-col.cur").press("End");
  await expect(page.locator(".chart-readout")).toContainText("987");
  await picker.selectOption("2026-12");
  await expect(page.locator(".mobile-month-total")).toContainText(/11\s030,50/);
  await expectCategories(4);
  const plot = page.locator(".chart-plot");
  await plot.scrollIntoViewIfNeeded();
  await expect(page.locator(".chart-readout")).toContainText(/11\s030,50/);
  const december = (await plot.locator(".chart-col").nth(6).boundingBox())!;
  const november = (await plot.locator(".chart-col").nth(5).boundingBox())!;
  const y = december.y + december.height / 2;
  await page.mouse.move(december.x + december.width / 2, y);
  await page.mouse.down();
  await page.mouse.move(november.x + november.width / 2, y, { steps: 4 });
  await expect(page.locator(".chart-readout")).toContainText("987");
  await page.mouse.up();
  await page.mouse.move(4, 4);
  await expect(page.locator(".chart-readout")).toContainText("987");
  await expect(page.locator(".mobile-month-total")).toContainText(/11\s030,50/);
  await expect(picker).toHaveValue("2026-12");
});

test("service action capsules preserve separate touch targets and keep icons above glass", async ({ page }) => {
  const width = page.viewportSize()!.width;
  test.skip(width >= 768, "Compact service list only");
  await seedGarage(page, 749599000 + width);
  const { path } = await getActiveCar(page.request);
  await expect(await page.request.post(path + "/maintenance", {
    data: { kind: "service", title: "Замена фильтров", dueDate: "2026-12-20" },
  })).toBeOK();
  await page.reload();
  await page.locator("#tab-maintenance").click();
  const actions = page.locator(".task-row-actions").first();
  await expect(actions).toBeVisible();
  const done = actions.getByRole("button", { name: "Отметить выполненным", exact: true });
  await expect(done).toHaveAccessibleDescription(/Замена фильтров/);
  const later = actions.getByRole("button", { name: "Позже" });
  // A fractional animated translation rounds opposite edges differently in Chromium.
  await page.locator("#mobile-view").evaluate(async panel => {
    await Promise.allSettled(panel.getAnimations().map(animation => animation.finished));
  });
  const [a, b] = await done.or(later).evaluateAll(buttons =>
    buttons.map(button => {
      const { x, y, width, height } = button.getBoundingClientRect();
      return { x, y, width, height };
    }));
  if (!a || !b) throw new Error("Both service actions must be present");
  expect(Math.min(a.width, a.height, b.width, b.height)).toBeGreaterThanOrEqual(44);
  expect(a.x + a.width <= b.x || a.y + a.height <= b.y).toBeTruthy();
  await expect(actions.locator(".task-glass")).toHaveCSS("pointer-events", "none");
  await expect(actions.locator(".task-glass")).toHaveCSS("z-index", "-1");
  const completions: string[] = [];
  page.on("request", request => {
    if (request.method() === "POST" && request.url().endsWith("/complete")) completions.push(request.url());
  });
  await done.click();
  const work = page.getByRole("dialog", { name: "Замена фильтров" });
  await expect(work.getByRole("button", { name: "Записать выполнение" })).toBeVisible();
  await work.getByRole("button", { name: "Изменить", exact: true }).click();
  const task = page.getByRole("dialog", { name: "Задача", exact: true });
  const save = task.getByRole("button", { name: "Сохранить", exact: true });
  const title = task.getByLabel("Название", { exact: true });
  await expect(save).toBeEnabled();
  await title.fill("  ");
  await expect(save).toBeDisabled();
  await title.fill("Замена фильтров");
  await expect(save).toBeEnabled();
  const recurrence = task.locator(".maintenance-recurrence > summary");
  await expect(recurrence.locator("svg")).toHaveCount(1);
  await recurrence.click();
  await expect(task.locator("[name=intervalMonths]")).toBeVisible();
  await recurrence.click();
  await expect(task.locator("[name=intervalMonths]")).toBeHidden();
  await expect(task.getByRole("button", { name: "Отметить выполненным", exact: true })).toBeVisible();
  const saveBox = (await save.boundingBox())!;
  expect(Math.min(saveBox.width, saveBox.height)).toBeGreaterThanOrEqual(44);
  await page.keyboard.press("Escape");
  await expect(task).toBeHidden();
  await expect(done).toBeEnabled();
  expect(completions).toEqual([]);
  await later.click();
  const notice = page.getByRole("status").filter({ hasText: "Переносим дату на 7 дней" });
  await expect(notice.getByRole("button", { name: "Отменить" })).toBeVisible();
});

test("dragging a service task allows undo in both directions", async ({ page }) => {
  const width = page.viewportSize()!.width;
  test.skip(width >= 768, "Compact service list only");
  await seedGarage(page, 749582000 + width);
  const { path } = await getActiveCar(page.request);
  await expect(await page.request.post(path + "/maintenance", {
    data: { kind: "service", title: "Замена фильтров", dueDate: "2026-12-20" },
  })).toBeOK();
  await page.reload();
  await page.locator("#tab-maintenance").click();
  const row = page.locator(".task-swipe").filter({ hasText: "Замена фильтров" }).first();
  const main = row.locator(".task-row-main");
  for (const [distance, phase] of [[20, "idle"], [-90, "postponed"], [90, "folding"]] as const) {
    await main.hover();
    const box = (await main.boundingBox())!;
    const x = box.x + box.width / 2;
    const y = box.y + box.height / 2;
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x + distance, y, { steps: 6 });
    await page.mouse.up();
    await expect(row).toHaveAttribute("data-phase", phase);
    await expect(page.getByRole("dialog")).toHaveCount(0);
    if (phase !== "idle") {
      await page.locator(".toast-action-btn").click();
      await expect(row).toHaveAttribute("data-phase", "idle");
    }
  }
});

test("composer keeps focus inside when cycling past the first and last controls", async ({ page }) => {
  await seedGarage(page, 749894000 + page.viewportSize()!.width);
  const trigger = page.locator(".tab-plus");
  await trigger.press("Enter");
  const dialog = page.locator(".composer-overlay");
  await expect(dialog.locator(".compose-text")).toBeFocused();
  const cancel = dialog.locator(".compose-back");
  await cancel.press("Shift+Tab");
  await expect(dialog.locator(":focus")).toHaveCount(1);
  await expect(cancel).not.toBeFocused();
  await page.keyboard.press("Tab");
  await expect(cancel).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(trigger).toBeFocused();
});

test("composer grip cancels a small drag and dismisses on a full drag", async ({ page }) => {
  const width = page.viewportSize()!.width;
  test.skip(width >= 768, "Compact composer only");
  await seedGarage(page, 749583000 + width);
  const trigger = page.locator(".tab-plus");
  await trigger.click();
  const panel = page.locator(".compose-sheet");
  const grip = panel.locator(".panel-grab");
  for (const distance of [20, 95]) {
    await panel.evaluate(async sheet => {
      await Promise.allSettled(sheet.getAnimations().map(animation => animation.finished));
    });
    await grip.hover();
    const box = (await grip.boundingBox())!;
    await page.mouse.down();
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2 + distance, { steps: 6 });
    await page.mouse.up();
    if (distance === 20) await expect(panel).toBeVisible();
  }
  await expect(panel).toBeHidden();
});

test("journal filters and the selected operation fit at large text sizes", async ({ page }) => {
  test.skip(page.viewportSize()!.width < 768, "Master and detail layout");
  await seedGarage(page, 749498001);
  await page.locator("#tab-expenses").click();
  await page.locator(".mobile-month-total .mobile-journal-link").click();
  const period = page.locator("[data-journal-period]");
  const reset = page.locator("[data-journal-reset]");
  const first = page.locator(".money-day-operations [data-op]").first();
  await expect(first).toBeVisible();
  await expect(reset).toBeVisible();
  for (const width of [1280, 1024]) {
    await page.setViewportSize({ width, height: 850 });
    for (const size of [100, 200]) {
      await page.evaluate(scale => { document.documentElement.style.fontSize = scale + "%"; }, size);
      await expect.poll(() => page.evaluate(() => {
        const box = (selector: string) => document.querySelector(selector)!.getBoundingClientRect();
        const select = box("[data-journal-period]");
        const clear = box("[data-journal-reset]");
        const list = document.querySelector(".money-journal")!;
        const heading = box(".workspace-toolbar h1");
        const search = box(".workspace-find");
        return select.width >= 150 && (clear.left >= select.right || clear.top >= select.bottom)
          && list.scrollWidth <= list.clientWidth + 1 && box(".money-day-operations").width >= 300
          && heading.right <= search.left;
      })).toBe(true);
    }
  }
  await expect(first).not.toHaveAttribute("aria-haspopup", "dialog");
  await first.press("Enter");
  await expect(first).toHaveAttribute("aria-current", "true");
  await expect(first).toHaveAttribute("aria-controls", "journal-operation-details");
  await expect(page.locator("#journal-operation-details h2")).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(first).toBeFocused();
  await page.locator("[data-journal-select]").click();
  await first.click();
  await expect(first).toHaveAttribute("aria-pressed", "true");
  await page.locator(".journal-selection-done").click();
  await reset.click();
  await expect(period).toBeFocused();
  await expect(period).toHaveValue("all");
});

test("nested pages restore the initiating control and Escape ends selection before leaving the journal", async ({ page }) => {
  const width = page.viewportSize()!.width;
  await seedGarage(page, 749886000 + width);
  const content = page.locator("#garage-content");
  const map = page.locator(".auto-photo");
  await map.press("Enter");
  await expect(page.getByRole("region", { name: "Карточка автомобиля" })).toBeVisible();
  await expect(content).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(map).toBeFocused();
  const search = page.locator('[data-route-opener="search"]');
  await openSearch(page);
  await page.getByRole("option", { name: "Журнал операций", exact: true }).click();
  await expect(page.locator("[data-journal-period]")).toBeVisible();
  await expect(content).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(search).toBeFocused();
  await page.locator("#tab-more").click();
  for (const opener of [page.locator(".more-road"), page.locator('.more-grid [data-route="profile"]')]) {
    await opener.press("Enter");
    await expect(content).toBeFocused();
    await expect(opener).toBeHidden();
    await page.keyboard.press("Escape");
    await expect(opener).toBeFocused();
  }
  await page.locator("#tab-expenses").click();
  const journal = page.locator(".mobile-month-total .mobile-journal-link");
  await journal.press("Enter");
  await expect(content).toBeFocused();
  const select = page.locator("[data-journal-select]");
  await select.press("Enter");
  await page.locator(".op-row[data-op]").first().press("Enter");
  await expect(page.locator("[data-journal-selected-total]")).toBeVisible();
  if (width < 768) {
    await page.evaluate(() => { document.documentElement.style.fontSize = "200%"; });
    await expect(page.locator(".journal-batch-bar")).toHaveCSS("position", "static");
    await checkWidth(page);
  }
  await page.keyboard.press("Escape");
  await expect(select).toBeFocused();
  await expect(page.locator(".journal-batch-bar")).toHaveCount(0);
  await page.keyboard.press("Escape");
  await expect(journal).toBeFocused();
});

test("keyboard focus reveals each action and document in both directions", async ({ page }) => {
  const width = page.viewportSize()!.width;
  test.skip(width >= 768, "Compact carousels");
  await seedGarage(page, 749888000 + width);
  for (const rail of [".home-quick-carousel", ".deadline-rings"]) {
    const controls = page.locator(rail + " > button");
    await expect(controls.first()).toBeVisible();
    const count = await controls.count();
    expect(count).toBeGreaterThan(1);
    await controls.first().focus();
    for (let step = 1; step < count * 2 - 1; step++) {
      const target = controls.nth(step < count ? step : count * 2 - step - 2);
      await page.keyboard.press(step < count ? "Tab" : "Shift+Tab");
      await expect(target).toBeFocused();
      await expect.poll(() => target.evaluate(node => {
        const parent = node.parentElement!.getBoundingClientRect();
        const box = node.getBoundingClientRect();
        return box.left >= parent.left - 1 && box.right <= parent.right + 1;
      })).toBe(true);
    }
  }
});

test("expense fields stay visible when tabbing past receipt actions at large text sizes", async ({ page }) => {
  const width = page.viewportSize()!.width;
  test.skip(width >= 768, "Compact record form");
  await seedGarage(page, 749890000 + width);
  await page.evaluate(() => { document.documentElement.style.fontSize = "180%"; });
  await page.locator("#tab-expenses").click();
  await page.getByRole("button", { name: "Новый расход", exact: true }).click();
  await expenseAmount(page).fill("2060");
  await page.getByRole("button", { name: "Добавить чек или комментарий" }).click();
  const form = page.locator(".mobile-record-sheet");
  await expenseAmount(page).focus();
  for (const key of ["Tab", "Shift+Tab"]) {
    for (let turn = 0; turn < 10; turn++) {
      await page.keyboard.press(key);
      await expect.poll(() => form.evaluate(dialog => {
        const node = document.activeElement;
        if (!node || !dialog.contains(node)) return false;
        const box = node.getBoundingClientRect();
        return node.contains(document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2));
      })).toBe(true);
    }
  }
});

test("compact quick actions, navigation labels and assistant controls survive text zoom", async ({ page }) => {
  const width = page.viewportSize()!.width;
  test.skip(width >= 768, "Phone dock only");
  await seedGarage(page, 749498100 + width);
  const quick = page.locator(".home-quick-action").first();
  await expect(quick).toBeVisible();
  expect((await quick.boundingBox())!.height).toBeGreaterThanOrEqual(44);
  await expect(quick).not.toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
  const labels = page.locator(".tabbar .tab-label");
  await expect(labels).toHaveCount(5);
  const normal = await labels.first().evaluate(node => Number.parseFloat(getComputedStyle(node).fontSize));
  await page.evaluate(() => { document.documentElement.style.fontSize = "200%"; });
  await expect.poll(() => labels.evaluateAll((nodes, before) => nodes.every(node =>
    node.scrollWidth <= node.clientWidth + 1 && Number.parseFloat(getComputedStyle(node).fontSize) > before,
  ), normal)).toBe(true);
  await page.locator("#tab-assistant").click();
  await expect(page.locator("#chat-input")).toBeVisible();
  await expect.poll(() => page.evaluate(() => {
    const attach = document.querySelector("[data-chat-add]")?.getBoundingClientRect();
    const dictate = document.querySelector("[data-chat-voice]")?.getBoundingClientRect();
    return Boolean(attach && dictate && attach.right <= dictate.left + 0.5);
  })).toBe(true);
  for (const selector of ["[data-chat-add]", "[data-chat-voice]", "#chat-input", ".ask-ideas button:first-child"]) {
    await page.locator(selector).click({ trial: true });
  }
  await checkWidth(page);
});
