import { fileURLToPath } from "node:url";
import type { Page } from "@playwright/test";
import { expect, getActiveCar, openProfile, test } from "./garage.ts";

// Use the bundled typeface for the pixel comparisons on both macOS and Linux.
// The full size matrix below also runs with unmodified platform fonts.
const visualStyle = fileURLToPath(new URL("./visual/fonts.css", import.meta.url));
const referenceScreens = new Set([
  "320-dark-garage", "320-light-journal", "375-light-garage", "375-dark-expense",
  "430-dark-expenses", "430-light-maintenance", "430-light-profile", "1280-dark-garage",
]);

const platformReferenceScreens: Partial<Record<NodeJS.Platform, Set<string>>> = {
  darwin: new Set(["430-light-profile", "320-light-journal"]),
  linux: new Set(["320-dark-garage", "375-light-garage", "430-light-maintenance"]),
};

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
  await expect(page.getByRole("region", { name: "Последние операции" })).toContainText("АИ-95");
  await page.locator(".car-hero-img").evaluate((image: HTMLImageElement) => image.decode());
  await page.evaluate(() => document.fonts.ready.then(() => undefined));
}

async function checkWidth(page: Page) {
  const overflow = await page.locator(".app-chrome, .app-scroll, .mini-app-bar, .sheet-body, .sheet-nav, .tab-label, .hero-stats strong")
    .evaluateAll(nodes => nodes.filter(el => el.scrollWidth > el.clientWidth + 1)
      .map(el => [el.className, el.scrollWidth, el.clientWidth]));
  expect(overflow).toEqual([]);
}

for (const size of [null, { width: 375, height: 812 }, { width: 430, height: 932 }]) {
  for (const colorScheme of ["light", "dark"] as const) {
    test(`гараж и разделы: ${size?.width ?? "размер проекта"}, ${colorScheme}`, async ({ page }) => {
      const viewport = page.viewportSize()!;
      test.skip(size !== null && viewport.width !== 320, "Дополнительные размеры проверяются в chromium-320");
      if (size) await page.setViewportSize(size);
      const width = size?.width ?? viewport.width;
      const prefix = `${width}-${colorScheme}`;
      await page.emulateMedia({ colorScheme, reducedMotion: "reduce" });
      await seedGarage(page, 749210000 + width * 2 + Number(colorScheme === "dark"));
      await expect(page.locator("html")).toHaveAttribute("data-theme", colorScheme);
      async function capture(name: string) {
        await checkWidth(page);
        const screen = `${prefix}-${name}`;
        if (referenceScreens.has(screen)) {
          const snapshot = platformReferenceScreens[process.platform]?.has(screen)
            ? `${screen}-${process.platform}` : screen;
          await expect(page).toHaveScreenshot(`${snapshot}.png`, {
            stylePath: visualStyle, maxDiffPixelRatio: 0.015,
          });
        }
      }
      const tab = (name: string) => page.getByRole("tab", { name, exact: true });
      await expect(page.getByRole("tab")).toHaveText(["Авто", /^Сервис/, "Расходы"]);
      await expect(page.getByRole("button", { name: "Заправка" })).toBeInViewport({ ratio: 1 });
      await expect(page.getByRole("button", { name: /Расходы за месяц/ })).toContainText(/11\s030,50/);
      await capture("garage");
      await tab("Расходы").click();
      await expect(page.getByRole("button", { name: /АИ-95/ })).toBeVisible();
      await capture("journal");
      await page.getByRole("button", { name: "Аналитика", exact: true }).click();
      await expect(page.getByRole("region", { name: "Итог за месяц" })).toContainText(/11\s030,50/);
      await capture("expenses");
      await tab("Сервис").click();
      await expect(page.getByRole("region", { name: "Радар ближайших 10 000 км" })).toBeVisible();
      await page.getByRole("group", { name: "Разделы сервиса" }).getByRole("button", { name: "История", exact: true }).click();
      await expect(page.getByRole("heading", { name: "История ремонтов и ТО" })).toBeVisible();
      await capture("maintenance");
      await page.getByRole("button", { name: "Добавить расход", exact: true }).click();
      await page.getByLabel(/Сумма в рублях/).fill("2150,50");
      await capture("expense");
      await page.keyboard.press("Escape");
      const profile = await openProfile(page);
      await expect(profile.getByRole("button", { name: /Семейный доступ/ })).toBeVisible();
      await capture("profile");
      await page.keyboard.press("Escape");
    });
  }
}

test("крупный текст, длинная заметка и сумма не обрезают навигацию и поля", async ({ page }) => {
  await seedGarage(page, 749300000 + page.viewportSize()!.width, true);
  await page.evaluate(() => { document.documentElement.style.fontSize = "150%"; });
  await expect(page.getByRole("button", { name: /Расходы за месяц/ })).toContainText(/100\s004\s330,49/);
  await page.getByRole("link", { name: "К содержимому" }).press("Enter");
  await expect(page.getByRole("main")).toBeFocused();
  for (const name of ["Авто", "Сервис", "Расходы"]) {
    await page.getByRole("tab", { name, exact: true }).click();
    await expect(page.getByRole("tabpanel", { name, exact: true })).toBeVisible();
    if (name === "Расходы") {
      await expect(page.getByRole("button", { name: /ДлинноеНазвание/ })).toBeVisible();
      await checkWidth(page);
      await page.getByRole("button", { name: "Аналитика", exact: true }).click();
    }
    if (name === "Расходы" || name === "Сервис") {
      const reading = name === "Расходы"
        ? page.locator(".expenses-metric-total")
        : page.locator(".maintenance-odometer .maintenance-row-title");
      await expect(reading).toHaveText(name === "Расходы" ? /100\s004\s330,49\s₽/ : /84\s312\sкм/);
      const fitsOneLine = await reading.evaluate(el =>
        el.scrollWidth <= el.clientWidth + 1 && el.scrollHeight <= parseFloat(getComputedStyle(el).lineHeight) + 1);
      expect(fitsOneLine, name).toBe(true);
    }
    await checkWidth(page);
  }
  await page.getByRole("button", { name: "Добавить расход", exact: true }).press("Enter");
  await page.getByLabel(/Сумма в рублях/).fill("99 999 999,99");
  await checkWidth(page);
});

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
        const value = token === "white" ? "#ffffff" : root.getPropertyValue("--" + token).trim();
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
      for (const surface of ["canvas-bg", "card-bg", "sheet-bg", "sheet-surface"]) {
        for (const color of ["label", "label-2", "label-3", "tint", "red", "green", "cat-service"]) check(color, surface);
      }
      check("white", "action");
      check("tint", "tint-soft");
      return belowAA;
    });
    expect(failures, colorScheme).toEqual([]);
  }
});
