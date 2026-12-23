import { CATEGORIES } from "../src/lib/categories.ts";
import type { CDPSession, Page } from "@playwright/test";
import { expect, getActiveCar, test } from "./garage.ts";

async function seedJournal(page: Page, telegramId: number) {
  await page.route("https://telegram.org/**", route => route.abort());
  await page.clock.setFixedTime(new Date("2026-11-30T12:00:00Z"));
  await expect(await page.request.post("/api/v1/auth/dev-login", { data: { telegramId } })).toBeOK();
  const { path } = await getActiveCar(page.request);
  await expect(await page.request.put(`${path}/onboarding`, {
    data: { name: "BMW 530i", odometerKm: 84312 },
  })).toBeOK();
  const categories = ["fuel", "service", "wash", "parking", "insurance", "other"];
  for (let index = 0; index < 16; index++) {
    await expect(await page.request.post(`${path}/expenses`, {
      data: {
        category: categories[index % categories.length],
        amountKopecks: 10000 + index * 250,
        comment: `Операция ${index + 1}`,
        date: `2026-11-${String(1 + (index % 10)).padStart(2, "0")}`,
      },
    })).toBeOK();
  }
}

async function geometry(page: Page) {
  return page.evaluate(() => {
    const strip = document.querySelector<HTMLElement>(".filter-pills")!;
    const bounds = strip.getBoundingClientRect();
    return {
      scrollWidth: strip.scrollWidth,
      clientWidth: strip.clientWidth,
      scrollLeft: strip.scrollLeft,
      maxScroll: strip.scrollWidth - strip.clientWidth,
      rect: { left: bounds.left, right: bounds.right, width: bounds.width, height: bounds.height },
      pills: [...strip.querySelectorAll<HTMLButtonElement>(".filter-pill")].map(pill => {
        const box = pill.getBoundingClientRect();
        const visibleWidth = Math.max(0, Math.min(box.right, bounds.right) - Math.max(box.left, bounds.left));
        return {
          text: pill.textContent?.trim() ?? "",
          pressed: pill.getAttribute("aria-pressed"),
          left: box.left,
          right: box.right,
          width: box.width,
          height: box.height,
          visibleWidth,
          fullyVisible: box.left >= bounds.left - 0.5 && box.right <= bounds.right + 0.5,
        };
      }),
      pageScrollWidth: document.documentElement.scrollWidth,
      pageClientWidth: document.documentElement.clientWidth,
    };
  });
}

type TouchPoint = { x: number; y: number; radiusX: number; radiusY: number; force: number; id: number };

async function swipe(client: CDPSession, page: Page, fromX: number, fromY: number, toX: number, toY: number) {
  const touch = (type: "touchStart" | "touchMove" | "touchEnd", touchPoints: TouchPoint[]) =>
    client.send("Input.dispatchTouchEvent", { type, touchPoints });
  await touch("touchStart", [{ x: fromX, y: fromY, radiusX: 4, radiusY: 4, force: 1, id: 1 }]);
  for (let step = 1; step <= 8; step++) {
    await touch("touchMove", [{
      x: fromX + (toX - fromX) * step / 8,
      y: fromY + (toY - fromY) * step / 8,
      radiusX: 4, radiusY: 4, force: 1, id: 1,
    }]);
    await page.evaluate(() => new Promise<number>(resolve => requestAnimationFrame(resolve)));
  }
  await touch("touchEnd", []);
}

test("полоса фильтров журнала: на мобильном скроллится, на десктопе переносится", async ({ page }) => {
  test.setTimeout(90_000);
  const browserName = page.context().browser()!.browserType().name();
  const viewportWidth = page.viewportSize()!.width;
  const mobile = viewportWidth < 768;
  await seedJournal(page, 749500000 + viewportWidth + (browserName === "webkit" ? 1000 : 0));
  await page.goto("/?tab=journal");

  const panel = page.getByRole("tabpanel", { name: "Расходы" });
  const strip = page.locator(".filter-pills");
  const pills = strip.locator(".filter-pill");
  await expect(panel).toBeVisible();
  await expect(panel.locator(".ios-row").first()).toBeVisible();
  const labels = ["Все", "Заказ-наряды", ...CATEGORIES.map(category => category.label)];
  await expect(pills).toHaveText(labels);

  const initial = await geometry(page);
  expect(initial.pageScrollWidth).toBeLessThanOrEqual(initial.pageClientWidth);

  if (!mobile) {
    expect(initial.scrollWidth).toBeLessThanOrEqual(initial.clientWidth + 1);
    expect(initial.pills.every(pill => pill.fullyVisible)).toBe(true);
    expect(await strip.evaluate(el => getComputedStyle(el).flexWrap)).toBe("wrap");
    await expect(pills.last()).toBeInViewport({ ratio: 1 });
    return;
  }

  expect(initial.scrollWidth).toBeGreaterThan(initial.clientWidth + 1);
  for (const pill of initial.pills) {
    expect(pill.height).toBeGreaterThanOrEqual(44);
    expect(pill.width).toBeGreaterThanOrEqual(44);
  }
  expect(initial.pills.find(pill => pill.text === "Все")?.pressed).toBe("true");
  // The next pill peeks past the right edge, so the rail reads as scrollable.
  expect(initial.pills[3]!.visibleWidth).toBeGreaterThan(0);
  expect(initial.pills[3]!.fullyVisible).toBe(false);

  const appScroll = page.locator(".app-scroll");
  const scrollTop = () => appScroll.evaluate(el => el.scrollTop);
  const scrollLeft = () => strip.evaluate(el => el.scrollLeft);
  const client = browserName === "chromium" ? await page.context().newCDPSession(page) : null;
  const stripBox = (await strip.boundingBox())!;
  const stripY = stripBox.y + stripBox.height / 2;

  // A vertical swipe starting on the rail scrolls the page, not the rail.
  const beforeVertical = await geometry(page);
  if (client) {
    // Wait for the vertical fling to finish before resetting for the horizontal gesture.
    const scrollEnd = await appScroll.evaluateHandle(el => {
      const state = { finished: false };
      el.addEventListener("scrollend", () => { state.finished = true; }, { once: true });
      return state;
    });
    const x = stripBox.x + stripBox.width * 0.78;
    await swipe(client, page, x, stripY + 8, x, stripY - 170);
    await expect.poll(() => scrollEnd.evaluate(state => state.finished)).toBe(true);
    await scrollEnd.dispose();
  } else {
    await appScroll.evaluate(el => el.scrollBy(0, 160));
  }
  await expect.poll(scrollTop).toBeGreaterThan(20);
  expect((await geometry(page)).scrollLeft).toBe(beforeVertical.scrollLeft);
  expect((await geometry(page)).pills.find(pill => pill.pressed === "true")?.text).toBe("Все");
  await appScroll.evaluate(el => { el.scrollTop = 0; });
  await expect.poll(scrollTop).toBe(0);

  // A horizontal swipe scrolls the rail without selecting a pill or moving the page.
  if (client) {
    const scrollEnd = await strip.evaluateHandle(el => {
      const state = { finished: false };
      el.addEventListener("scrollend", () => { state.finished = true; }, { once: true });
      return state;
    });
    const x = stripBox.x + stripBox.width * 0.78;
    await swipe(client, page, x, stripY, x - Math.min(160, stripBox.width * 0.55), stripY);
    await expect.poll(() => scrollEnd.evaluate(state => state.finished)).toBe(true);
    await scrollEnd.dispose();
  } else {
    // Mobile WebKit has no touch-swipe API in Playwright; verify the scroll mechanics directly.
    await strip.evaluate(el => { el.scrollLeft = el.clientWidth; });
  }
  await expect.poll(scrollLeft).toBeGreaterThan(0);
  const afterHorizontal = await geometry(page);
  expect(afterHorizontal.scrollLeft).toBeGreaterThan(0);
  expect(afterHorizontal.pills.find(pill => pill.pressed === "true")?.text).toBe("Все");
  await expect.poll(scrollTop).toBe(0);

  // Reach the last pill by scrolling, verify it is fully on screen and clickable.
  if (client) {
    for (let attempt = 0; attempt < 4; attempt++) {
      const before = await scrollLeft();
      if (before >= initial.maxScroll - 1) break;
      const scrollEnd = await strip.evaluateHandle(el => {
        const state = { finished: false };
        el.addEventListener("scrollend", () => { state.finished = true; }, { once: true });
        return state;
      });
      const x = stripBox.x + stripBox.width * 0.25;
      await swipe(client, page, x, stripY, x - Math.min(200, stripBox.width * 0.7), stripY);
      await expect.poll(() => scrollEnd.evaluate(state => state.finished)).toBe(true);
      await scrollEnd.dispose();
      await expect.poll(scrollLeft).toBeGreaterThan(before);
    }
  } else {
    await strip.evaluate(el => { el.scrollLeft = el.scrollWidth; });
  }
  await expect.poll(scrollLeft).toBeGreaterThanOrEqual(initial.maxScroll - 1);
  const atEnd = await geometry(page);
  expect(atEnd.maxScroll).toBeGreaterThan(0);
  expect(atEnd.scrollLeft).toBeGreaterThanOrEqual(atEnd.maxScroll - 1);
  expect(atEnd.pills.at(-1)!.text).toBe("Прочее");
  expect(atEnd.pills.at(-1)!.fullyVisible).toBe(true);

  // Every filter can be brought fully on screen and selected.
  for (let index = 0; index < labels.length; index++) {
    const pill = pills.nth(index);
    await pill.scrollIntoViewIfNeeded();
    await pill.click();
    await expect(pill).toHaveAttribute("aria-pressed", "true");
    const selected = await geometry(page);
    expect(
      selected.pills[index]!.fullyVisible,
      `pill ${index} ${selected.pills[index]!.text}: scrollLeft=${selected.scrollLeft} max=${selected.maxScroll} strip=${selected.rect.left}-${selected.rect.right} pill=${selected.pills[index]!.left}-${selected.pills[index]!.right}`,
    ).toBe(true);
  }

  // The chosen filter stays visible after the journal is remounted by a tab switch.
  await page.getByRole("tab", { name: /^Сервис/ }).click();
  await page.getByRole("tab", { name: "Расходы", exact: true }).click();
  await expect(panel).toBeVisible();
  await expect(pills.last()).toHaveAttribute("aria-pressed", "true");
  const afterReturn = await geometry(page);
  expect(afterReturn.pills.at(-1)!.fullyVisible).toBe(true);
  expect(afterReturn.pageScrollWidth).toBeLessThanOrEqual(afterReturn.pageClientWidth);
});
