import { fileURLToPath } from "node:url";
import type { Page } from "@playwright/test";
import { expect, expenseAmount, getActiveCar, test } from "./garage.ts";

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
    data: { name: long ? "BMW 530i xDrive · Семейный автомобиль" : "BMW 530i", odometerKm: 84312 },
  })).toBeOK();
  for (const data of [
    { category: "fuel", amountKopecks: 318050, liters: 44.2, comment: "АИ-95", date: "2026-12-12" },
    { category: "wash", amountKopecks: 95000, comment: "Мойка кузова", date: "2026-12-11" },
    { category: "parking", amountKopecks: 20000, comment: "Центр", date: "2026-12-10" },
    { category: "service", amountKopecks: long ? 9999999999 : 670000,
      comment: long ? "ДлинноеНазваниеБезПробелов".repeat(10) : "Замена масла", date: "2026-12-08" },
  ]) await expect(await page.request.post(`${path}/expenses`, { data })).toBeOK();
  await page.goto("/");
  await expect(page.locator(".last-refuel")).toContainText(/44,2/);
  await expect(page.locator(".auto-id button")).toContainText("BMW 530i");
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
      await expect(page.locator("html")).toHaveAttribute("data-theme", colorScheme);
      const root = page.locator(".app-viewport");
      await expect(root).toHaveAttribute("data-layout", width < 768 ? "compact" : "wide");
      const light = colorScheme === "light";
      await expect(root.locator(".screen")).toHaveCSS("background-color", light ? "rgb(255, 255, 255)" : "rgb(0, 0, 0)");
      const record = root.locator(".tab-plus:visible");
      if (width < 768) {
        await expect(record).toHaveCSS("background-color", await root.locator(".tabbar .tabs").evaluate(el => getComputedStyle(el).backgroundColor));
        await expect(record).toHaveCSS("color", light ? "rgb(0, 100, 215)" : "rgb(100, 173, 255)");
      } else {
        await expect(record).toHaveCSS("background-color", light ? "rgb(17, 27, 41)" : "rgb(162, 212, 255)");
        await expect(record).toHaveCSS("color", light ? "rgb(162, 212, 255)" : "rgb(10, 10, 10)");
      }
      async function capture(name: string) {
        await checkWidth(page);
        const screen = prefix + "-" + name;
        if (!referenceScreens.has(screen)) return;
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
      await expect(page.locator(".more-grid button")).toHaveCount(5);
      await capture("more");
      for (const name of ["В пути", "Маркетплейс", "Настройки"]) {
        await page.locator(".more-grid").getByRole("button", { name: new RegExp("^" + name) }).click();
        await expect(page.getByRole("heading", { name, exact: true })).toBeVisible();
        if (name === "Настройки") await expect(page.locator(".settings-groups")).toBeVisible();
        await capture(name === "Настройки" ? "profile" : name);
        await page.getByRole("button", { name: "Назад", exact: true }).click();
      }
    });
  }
}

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
      const finder = page.getByRole("combobox", { name: "Раздел или действие" });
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
  if (width < 768) {
    const scroll = page.locator(".mobile-scroll");
    await scroll.evaluate(el => { el.scrollTop = el.scrollHeight; });
    const tile = page.locator('[data-document-expiry="license"]');
    await expect(tile).toBeInViewport({ ratio: 1 });
    const bounds = (await tile.boundingBox())!;
    expect(bounds.y + bounds.height).toBeLessThanOrEqual((await page.locator(".tabbar").boundingBox())!.y);
  } else {
    await expect(page.locator(".workspace-toolbar .events-trigger")).toBeVisible();
  }
  await page.locator(".events-trigger").click();
  await expect(page.locator(".events-panel")).toBeVisible();
  await page.keyboard.press("Escape");
  await page.locator("#tab-maintenance").click();
  const add = page.locator("[data-plan-add]");
  await add.click();
  await expect(page.locator('.service-menu [data-action="add-plan"]')).toBeInViewport({ ratio: 1 });
  await page.keyboard.press("Escape");
  await expect(add).toBeFocused();
  await page.locator("#tab-more").click();
  await page.locator('.more-grid [data-route="profile"]').click();
  const themes = page.locator(".appearance button");
  for (const index of [2, 1, 0]) {
    await themes.nth(index).click();
    await expect(themes.nth(index)).toHaveAttribute("aria-pressed", "true");
    const dark = index === 2 || (index === 0 && await page.evaluate(() => matchMedia("(prefers-color-scheme: dark)").matches));
    await expect(page.locator(".app-viewport .screen")).toHaveCSS("background-color", dark ? "rgb(0, 0, 0)" : "rgb(255, 255, 255)");
    expect(await page.evaluate(() => localStorage.getItem("checkin_theme_pref"))).toBe(["system", "light", "dark"][index]);
  }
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
  await field.press("Enter");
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
  await expect(page.locator(".mobile-category-list button")).toHaveCount(1);
  await page.locator(".chart-col.cur").click();
  await expect(page.locator(".chart-readout")).toContainText("987");
  await page.locator(".chart-col.cur").press("ArrowLeft");
  await expect(page.locator(".chart-readout")).toContainText("Октябрь 2026");
  await expect(picker).toHaveValue("2026-11");
  await page.locator(".chart-col.cur").press("End");
  await expect(page.locator(".chart-readout")).toContainText("987");
  await picker.selectOption("2026-12");
  await expect(page.locator(".mobile-month-total")).toContainText(/11\s030,50/);
  await expect(page.locator(".mobile-category-list button")).toHaveCount(4);
  const plot = page.locator(".chart-plot");
  await plot.scrollIntoViewIfNeeded();
  await expect(page.locator(".chart-readout")).toContainText(/11\s030,50/);
  const box = (await plot.boundingBox())!;
  const y = box.y + box.height / 2;
  await page.mouse.move(box.x + box.width * 6.5 / 7, y);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width * 5.5 / 7, y, { steps: 4 });
  await expect(page.locator(".chart-readout")).toContainText("987");
  await page.mouse.up();
  await page.mouse.move(4, 4);
  await expect(page.locator(".chart-readout")).toContainText("987");
  await expect(page.locator(".mobile-month-total")).toContainText(/11\s030,50/);
  await expect(picker).toHaveValue("2026-12");
});
