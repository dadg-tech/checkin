import type { CDPSession, Locator } from "@playwright/test";
import { expect, getActiveCar, test } from "./garage.ts";

for (const reducedMotion of ["no-preference", "reduce"] as const) {
  test(`garage controls, theme changes and sheet gestures with ${reducedMotion}`, async ({ page }) => {
    const reduced = reducedMotion === "reduce";
    const compact = page.viewportSize()!.width < 768;
    const errors: string[] = [];
    page.on("pageerror", error => errors.push(error.message));
    await page.emulateMedia({ reducedMotion });
    await page.route("https://telegram.org/**", route => route.abort());
    const telegramId = 749920000 + page.viewportSize()!.width + Number(reduced);
    await expect(await page.request.post("/api/v1/auth/dev-login", { data: { telegramId } })).toBeOK();
    const { path } = await getActiveCar(page.request);
    await expect(await page.request.put(path + "/onboarding", { data: { name: "BMW 530i", odometerKm: 84312 } })).toBeOK();
    if (compact) await expect(await page.request.post(path + "/telemetry", {
      data: { source: "obd2", batteryV: 12.6, observedAt: new Date().toISOString() },
    })).toBeOK();
    const features = /\/(features(?:-animation)?|layout)-[\w-]+\.js$/;
    const requests: string[] = [];
    page.on("request", request => {
      const chunk = features.exec(request.url())?.[1];
      if (chunk) requests.push(chunk);
    });
    await page.goto("/");
    await expect(page.locator(".auto-id")).toContainText("BMW 530i");
    const selected = page.locator('[role="tab"][aria-selected="true"] .tab-pill');
    await expect(selected).toBeVisible();
    const expenses = page.locator("#tab-expenses");
    const axis = compact ? "x" : "y";
    const extent = compact ? "width" : "height";
    // Loading Motion can replace the indicator between visibility and measurement.
    let initial = 0;
    await expect.poll(async () => {
      const box = await selected.boundingBox();
      if (!box || box[extent] <= 0) return false;
      initial = box[axis];
      return true;
    }).toBe(true);
    const transforms = await page.evaluate(async () => {
      document.querySelector<HTMLButtonElement>("#tab-maintenance")!.click();
      document.querySelector<HTMLButtonElement>("#tab-expenses")!.click();
      const samples = [];
      for (let i = 0; i < 6; i++) {
        await new Promise(requestAnimationFrame);
        samples.push(getComputedStyle(document.querySelector("#mobile-view")!).transform);
      }
      return samples;
    });
    await expect(page.locator("html")).not.toHaveAttribute("data-page-vt");
    await expect(expenses.locator(".tab-pill")).toHaveCount(1);
    await expect(page.locator("#mobile-view")).toHaveCount(1);
    if (reduced) expect([...new Set(transforms)]).toEqual(["none"]);
    await expect.poll(async () => {
      const pill = await selected.boundingBox();
      const target = await expenses.boundingBox();
      if (!pill || !target) return false;
      const center = pill[axis] + pill[extent] / 2;
      return pill[axis] > initial + 1 && Math.abs(center - target[axis] - target[extent] / 2) < 2;
    }).toBe(true);
    if (!reduced) await expect(page.locator(".record-face")).toBeVisible();
    const trigger = page.locator(".tab-plus");
    await trigger.click();
    const dialog = page.getByRole("dialog", { name: "Новый расход" });
    await expect(dialog).toBeVisible();
    await expect(dialog.locator("#rec-amount")).toBeFocused();
    await expect(page.locator(".app-canvas")).toHaveJSProperty("inert", true);
    await expect(dialog).toHaveCSS("transform", "none");
    if (compact) {
      const grip = dialog.locator(".panel-grab");
      for (const distance of [28, 105]) {
        const box = (await grip.boundingBox())!;
        const x = box.x + box.width / 2;
        const y = box.y + box.height / 2;
        await page.mouse.move(x, y);
        await page.mouse.down();
        await page.mouse.move(x, y + distance, { steps: 5 });
        if (reduced) await expect(dialog).toHaveCSS("transform", "none");
        else {
          await expect(dialog).not.toHaveCSS("transform", "none");
          const opacity = await page.locator(".overlay-backdrop").evaluate(el => Number(getComputedStyle(el).opacity));
          expect(opacity).toBeLessThan(1);
        }
        await page.mouse.up();
        if (distance < 64) await expect(dialog).toHaveCSS("transform", "none");
      }
    } else await page.keyboard.press("Escape");
    await expect(dialog).toBeHidden();
    await expect(page.locator(".app-canvas")).toHaveJSProperty("inert", false);
    await expect(trigger).toBeFocused();
    if (compact) {
      await page.locator("#tab-overview").click();
      await page.locator(".home-telemetry").click();
      const viewer = page.locator(".home-vehicle-viewer");
      await expect(viewer).toBeVisible();
      await expect(viewer.locator("[data-viewer-info]")).toContainText(/12,6\s*В/);
      for (const distance of [24, 100]) {
        await expect(viewer).toHaveCSS("transform", "none");
        const handle = (await viewer.locator("[data-sheet-drag]").boundingBox())!;
        const x = handle.x + handle.width / 2;
        const y = handle.y + handle.height / 2;
        await page.mouse.move(x, y);
        await page.mouse.down();
        await page.mouse.move(x, y + distance, { steps: 5 });
        await page.mouse.up();
        if (distance < 64) await expect(viewer).toBeVisible();
      }
      await expect(viewer).toBeHidden();
      await page.locator("#tab-more").click();
      await page.locator('.more-grid [data-route="profile"]').click();
    }
    if (compact) await page.locator(".theme-toggle").click();
    const toggle = compact ? page.getByRole("menuitemradio", { name: "Тёмная" }) : page.locator(".workspace-theme");
    const chrome = page.locator('meta[name="theme-color"]');
    await expect(chrome).toHaveCount(2);
    for (const meta of await chrome.all()) await expect(meta).toHaveAttribute("content", /^#ffffff$/i);
    await toggle.click();
    await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
    await expect(page.locator(".app-viewport .screen")).toHaveCSS("background-color", "rgb(0, 0, 0)");
    for (const meta of await chrome.all()) await expect(meta).toHaveAttribute("content", "#000000");
    expect(requests.sort()).toEqual(reduced ? [] : ["features", "features-animation", "layout"]);
    await page.reload();
    await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
    expect(errors).toEqual([]);
  });
}

async function settle(target: Locator) {
  await target.evaluate(async el => {
    await Promise.allSettled(el.getAnimations().map(animation => animation.finished));
  });
}

async function swipe(cdp: CDPSession, x: number, y: number, dx: number, dy = 0) {
  await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x, y }] });
  for (let i = 1; i <= 6; i++) {
    await cdp.send("Input.dispatchTouchEvent", { type: "touchMove",
      touchPoints: [{ x: x + dx * i / 6, y: y + dy * i / 6 }] });
  }
  await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
}

test("touch gestures keep car and month actions separate from tab navigation", async ({ page }, info) => {
  test.skip(info.project.name !== "chromium-320", "Native multi-event touch input requires Chromium CDP");
  await page.route("https://telegram.org/**", route => route.abort());
  await page.clock.setFixedTime(new Date("2026-12-12T12:00:00Z"));
  await page.addInitScript(() => {
    Object.defineProperty(navigator, "vibrate", { value: (ms: number) => {
      document.body.dataset.pulse = String(ms);
      return true;
    } });
  });
  await expect(await page.request.post("/api/v1/auth/dev-login", { data: { telegramId: 749921320 } })).toBeOK();
  const { path } = await getActiveCar(page.request);
  await expect(await page.request.put(path + "/onboarding", { data: { name: "BMW 530i", odometerKm: 84312 } })).toBeOK();
  for (const [date, amountKopecks] of [["2026-11-10", 37000], ["2026-12-11", 52000]] as const) {
    await expect(await page.request.post(path + "/expenses", { data: { date, category: "wash", amountKopecks } })).toBeOK();
  }
  await expect(await page.request.post(path + "/mobile-records/notes", {
    headers: { "Idempotency-Key": "motion-garage-note" }, data: { kind: "note", text: "Test note" },
  })).toBeOK();
  await page.goto("/");
  const photo = page.locator(".auto-photo");
  await photo.tap();
  await expect(page.locator(".bmw-diagram-stage")).toBeInViewport();
  await page.locator("#tab-overview").tap();
  const arrange = page.getByRole("button", { name: "Порядок блоков", exact: true });
  await arrange.tap();
  await expect(page.getByRole("dialog", { name: "Порядок блоков" })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog")).toHaveCount(0);
  const cdp = await page.context().newCDPSession(page);
  async function hold(selector: string, name: string) {
    await page.locator(selector).scrollIntoViewIfNeeded();
    const box = (await page.locator(selector).boundingBox())!;
    await cdp.send("Input.dispatchTouchEvent", { type: "touchStart",
      touchPoints: [{ x: box.x + box.width / 2, y: box.y + box.height / 2 }] });
    const menu = page.getByRole("dialog", { name });
    await expect(menu).toBeVisible();
    await settle(menu);
    await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
    return menu;
  }
  const order = await hold(".home-notes .auto-section-title", "Порядок блоков");
  await expect(page.locator("body")).toHaveAttribute("data-pulse", "12");
  await order.getByRole("button", { name: "Заметки · Выше" }).tap();
  await page.keyboard.press("Escape");
  await page.reload();
  await expect(page.locator(".garage-block:has(.home-notes) + .garage-block .mobile-documents")).toBeVisible();

  const quick = await hold("#tab-maintenance", "Сервис");
  await quick.getByRole("button", { name: "Карта" }).tap();
  const diagram = page.locator(".bmw-diagram-stage");
  await expect(diagram).toBeInViewport();
  const bounds = (await diagram.boundingBox())!;
  for (const distance of [24, 32, 44, 55]) {
    await cdp.send("Input.dispatchTouchEvent", {
      type: distance === 24 ? "touchStart" : "touchMove",
      touchPoints: [-1, 1].map((sign, id) => ({ id, x: bounds.x + bounds.width / 2 + sign * distance, y: bounds.y + bounds.height / 2 })),
    });
  }
  await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
  await page.getByRole("button", { name: "Сбросить масштаб" }).tap();
  await expect(diagram).toHaveCSS("transform", "none");
  await swipe(cdp, 22, 150, 155);
  await expect(photo).toBeVisible();

  const active = page.getByRole("tablist", { name: "Разделы гаража" }).getByRole("tab", { selected: true });
  const panel = page.locator("#mobile-view");
  await swipe(cdp, 220, 165, -26);
  expect(await panel.evaluate(el => parseFloat(getComputedStyle(el).translate))).toBeLessThan(0);
  await expect(panel).toHaveCSS("translate", "none");
  await expect(active).toHaveAccessibleName("Авто");
  await swipe(cdp, 220, 165, -120);
  await expect(active).toHaveAccessibleName("Сервис");
  // The tab changes before the lazy page mounts and starts its entrance.
  await expect(panel.locator("h1")).toHaveText("Сервис");
  await settle(panel);
  // Linux Chromium suppresses the click of a tap immediately following a CDP fling.
  // Separate the two gestures even if the lazy panel has already finished animating.
  await page.waitForTimeout(400);
  await page.locator("#tab-assistant").tap();
  await expect(active).toHaveAttribute("id", "tab-assistant");
  await expect(panel.locator(".chat-scroll")).toBeVisible();
  await settle(panel);
  await swipe(cdp, 220, 158, -125);
  await expect(active).toHaveAccessibleName("Расходы");

  const month = page.locator(".expense-month");
  await expect(month).toHaveValue("2026-12");
  const total = page.locator(".mobile-month-total");
  async function swipeMonth(direction: number, period: string, amount: string) {
    await total.scrollIntoViewIfNeeded();
    const box = (await total.boundingBox())!;
    const distance = direction * Math.min(110, box.width * .6);
    await swipe(cdp, box.x + (box.width - distance) / 2, box.y + box.height / 2, distance);
    await expect(month).toHaveValue(period);
    await expect(total).toContainText(amount);
    await settle(total);
  }
  await settle(page.locator("#mobile-view"));
  await expect(total).toContainText("520");
  await swipeMonth(1, "2026-11", "370");
  await swipeMonth(-1, "2026-12", "520");
  const plot = page.locator(".chart-plot");
  await plot.scrollIntoViewIfNeeded();
  const months = plot.locator(".chart-col");
  expect(await months.evaluateAll(nodes => nodes.every(node => node.getBoundingClientRect().width >= 44))).toBe(true);
  for (const [key, target] of [["Home", months.first()], ["End", months.last()]] as const) {
    await plot.locator('[tabindex="0"]').press(key);
    await expect(target).toBeFocused();
    await expect.poll(() => target.evaluate(node => {
      const bar = node.getBoundingClientRect();
      const viewport = node.parentElement!.getBoundingClientRect();
      return bar.left >= viewport.left - 1 && bar.right <= viewport.right + 1;
    })).toBe(true);
  }
  await page.evaluate(() => { document.documentElement.style.fontSize = "200%"; });
  await expect.poll(() => plot.evaluate(el => el.scrollLeft)).toBeGreaterThan(0);
  await plot.scrollIntoViewIfNeeded();
  const chart = (await plot.boundingBox())!;
  const initial = await plot.evaluate(el => el.scrollLeft);
  await swipe(cdp, chart.x + chart.width * .2, chart.y + chart.height / 2, 110);
  await expect.poll(() => plot.evaluate(el => el.scrollLeft)).toBeLessThan(initial);
  await page.evaluate(() => { document.documentElement.style.removeProperty("font-size"); });
  await expect(month).toHaveValue("2026-12");
  await expect(total).toContainText("520");
  await expect(active).toHaveAccessibleName("Расходы");
  await page.getByRole("button", { name: "Журнал операций" }).click();
  await expect(page.locator(".app-viewport")).toHaveAttribute("data-route", "journal");
  await expect(page.locator(".op-row[data-op]")).toContainText("520");
  await page.locator("#tab-more").tap();
  await page.locator('.more-grid [data-route="profile"]').tap();
  await expect(page.locator(".mobile-profile-id")).toBeVisible();
  await settle(page.locator("#mobile-view"));
  await swipe(cdp, 5, 260, 175);
  await expect(page.locator(".more-road")).toBeVisible();
});

test("touch gestures open the journal and reveal actions without changing tabs", async ({ page }, info) => {
  test.skip(info.project.name !== "chromium-320", "Native multi-event touch input requires Chromium CDP");
  await page.route("https://telegram.org/**", route => route.abort());
  await page.clock.setFixedTime(new Date("2026-12-12T12:00:00Z"));
  await expect(await page.request.post("/api/v1/auth/dev-login", { data: { telegramId: 749922320 } })).toBeOK();
  const { path } = await getActiveCar(page.request);
  // Parking requires confirmation. Plain expenses use immediate deletion with Undo.
  await expect(await page.request.post(path + "/expenses", {
    data: { date: "2026-12-11", category: "parking", amountKopecks: 52000 },
  })).toBeOK();
  const cdp = await page.context().newCDPSession(page);
  await page.goto("/");
  await page.getByRole("tab", { name: "Расходы", exact: true }).tap();
  await expect(page.locator(".mobile-month-total")).toContainText("520");
  await page.getByRole("button", { name: "Журнал операций" }).tap();
  await expect(page.locator(".app-viewport")).toHaveAttribute("data-route", "journal");
  const row = page.locator(".op-row[data-op]").first();
  await expect(row).toBeVisible();
  await page.getByRole("button", { name: "Инструменты журнала" }).tap();
  const tools = page.getByRole("dialog", { name: "Инструменты журнала" });
  await expect(tools.getByRole("button", { name: "Сверка банковской выписки" })).toBeVisible();
  await tools.getByRole("button", { name: "История автомобиля" }).tap();
  await page.getByRole("button", { name: "К операциям" }).tap();
  await expect(row).toBeVisible();
  const category = page.getByRole("combobox", { name: "Категория операций" });
  await category.selectOption("fuel");
  await expect(row).toHaveCount(0);
  await category.selectOption("parking");
  await expect(row).toContainText("520");
  // A cancelled drag should follow the finger without enabling either action.
  await row.scrollIntoViewIfNeeded();
  const before = (await row.boundingBox())!;
  const y = before.y + before.height / 2;
  await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x: 238, y }] });
  await cdp.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x: 195, y }] });
  await expect.poll(async () => (await row.boundingBox())!.x).toBeLessThan(before.x - 20);
  await expect(page.getByRole("button", { name: "Изменить", exact: true })).toHaveCount(0);
  await cdp.send("Input.dispatchTouchEvent", { type: "touchCancel", touchPoints: [] });
  expect((await row.boundingBox())!.x).toBeLessThan(before.x - 1);
  await expect.poll(async () => (await row.boundingBox())!.x).toBeCloseTo(before.x, 0);
  await expect(page.locator(".journal-item[data-revealed]")).toHaveCount(0);
  async function revealActions() {
    await row.scrollIntoViewIfNeeded();
    const box = (await row.boundingBox())!;
    await swipe(cdp, 238, box.y + box.height / 2, -122);
    const actions = page.locator(".journal-item[data-revealed] .journal-actions");
    await expect(actions).toBeVisible();
    await Promise.all([settle(row), settle(actions)]);
    await expect(page.getByRole("button", { name: "Изменить", exact: true })).toBeInViewport({ ratio: 1 });
  }
  await revealActions();
  await page.locator(".journal-actions button").first().focus();
  await page.keyboard.press("Escape");
  await expect(row).toBeFocused();
  await expect(page.locator(".journal-item[data-revealed]")).toHaveCount(0);
  await settle(row);
  await revealActions();
  await expect(row).toContainText("520");
  for (const action of await page.locator(".journal-actions button").all()) {
    await expect(action).toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
    const target = await action.boundingBox();
    expect(Math.min(target!.width, target!.height)).toBeGreaterThanOrEqual(44);
  }
  // Use a separate pointer for activation after the CDP touch stream.
  await page.getByRole("button", { name: "Изменить", exact: true }).click();
  await expect(page.getByRole("dialog", { name: "Изменить расход" })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog")).toHaveCount(0);
  const remove = page.getByRole("button", { name: "Удалить", exact: true });
  for (const confirm of [false, true]) {
    await revealActions();
    await remove.click();
    const dialog = page.getByRole("dialog");
    await expect(dialog.locator("[data-confirm-delete]")).toContainText("520");
    await settle(dialog);
    await dialog.getByRole("button", { name: confirm ? "Удалить" : "Оставить", exact: true }).click();
    await expect(dialog).toHaveCount(0);
    await expect(row).toHaveCount(confirm ? 0 : 1);
  }
});

test("pulling at the top refreshes the current car on Home, Service and Journal", async ({ page }, info) => {
  test.skip(info.project.name !== "chromium-320", "Native touch input requires Chromium CDP");
  await page.route("https://telegram.org/**", route => route.abort());
  await expect(await page.request.post("/api/v1/auth/dev-login", { data: { telegramId: 749923320 } })).toBeOK();
  const { path } = await getActiveCar(page.request);
  await expect(await page.request.put(path + "/onboarding", { data: { name: "City car", odometerKm: 42000 } })).toBeOK();
  await expect(await page.request.post(path + "/expenses", { data: { category: "wash", amountKopecks: 52000 } })).toBeOK();
  await page.goto("/");
  const cdp = await page.context().newCDPSession(page);
  await expect(page.locator(".auto-id")).toContainText("City car");
  await expect(await page.request.patch(path, { data: { name: "New name" } })).toBeOK();
  await swipe(cdp, 145, 118, 0, 32);
  await expect(page.locator(".auto-id")).toContainText("City car");
  async function refresh(endpoint: string) {
    await settle(page.locator("#mobile-view"));
    const heading = page.locator("#mobile-view").getByRole("heading", { level: 1 });
    const srOnly = await heading.evaluate(el => el.classList.contains("sr-only"));
    let startY = 110;
    if (!srOnly) {
      await expect(heading).toBeInViewport();
      const title = (await heading.boundingBox())!;
      startY = title.y + title.height / 2;
    }
    const response = page.waitForResponse(r => new URL(r.url()).pathname === path + endpoint && r.request().method() === "GET");
    await swipe(cdp, 130, startY, 0, 110);
    expect((await response).ok()).toBe(true);
    await expect(page.locator(".pull-refresh")).toHaveCSS("opacity", "0");
  }
  const bell = (await page.locator(".events-trigger").boundingBox())!;
  await swipe(cdp, bell.x + bell.width / 2, bell.y + bell.height / 2, 0, 100);
  await expect(page.locator(".events-panel")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.locator(".events-panel")).toHaveCount(0);
  await refresh("/telemetry/latest");
  await expect(page.locator(".auto-id")).toContainText("New name");
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await page.locator("#tab-maintenance").tap();
  await expect(page.locator("#mobile-view h1")).toHaveText("Сервис");
  await refresh("/maintenance");
  await page.locator("#tab-expenses").tap();
  await page.getByRole("button", { name: /Журнал операций$/ }).tap();
  await expect(page.locator(".money-journal")).toBeVisible();
  await refresh("/expenses");
});

test("mobile sheets and the vehicle stage expand from their openers", async ({ page }, info) => {
  test.skip(info.project.name !== "chromium-320");
  await page.route("https://telegram.org/**", route => route.abort());
  await page.clock.setFixedTime(new Date("2026-12-12T12:00:00Z"));
  await expect(await page.request.post("/api/v1/auth/dev-login", { data: { telegramId: 749924320 } })).toBeOK();
  const { path } = await getActiveCar(page.request);
  await expect(await page.request.put(path + "/onboarding", { data: { name: "BMW 530i", odometerKm: 84312 } })).toBeOK();
  await expect(await page.request.post(path + "/expenses", {
    data: { date: "2026-12-11", category: "fuel", amountKopecks: 300000, liters: 50 },
  })).toBeOK();
  await page.goto("/");
  async function morph(trigger: string, target: string, grows: boolean) {
    await page.locator(trigger).tap();
    await page.waitForFunction(({ target, grows }) => {
      const element = document.querySelector(target);
      if (!element) return false;
      const matrix = new DOMMatrix(getComputedStyle(element).transform);
      return grows ? matrix.a < .995 : matrix.a > 1.005;
    }, { target, grows }, { timeout: 2500 });
    await settle(page.locator(target));
    await expect(page.locator(target)).toHaveCSS("transform", "none");
  }
  await morph(".auto-photo", ".map-stage-viewport", true);
  await morph(".hero-back", ".auto-photo", false);
  await morph(".home-month-latest:not(.home-month-empty)", ".panel-sheet", true);
  await page.keyboard.press("Escape");
  await morph(".tab-plus", ".compose-sheet", true);
  await page.keyboard.press("Escape");
  await page.locator("#tab-expenses").tap();
  await morph(".tab-plus", ".mobile-record-sheet", true);
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: /Журнал операций$/ }).tap();
  await morph(".op-row[data-op]", ".panel-sheet", true);
});

test("long mobile sheets stop midway, expand and dismiss", async ({ page }, info) => {
  test.skip(page.viewportSize()!.width >= 768, "Compact sheets only");
  await page.setViewportSize({ width: 320, height: 600 });
  await page.route("https://telegram.org/**", route => route.abort());
  const telegramId = info.project.name === "webkit-390" ? 749921421 : 749921420;
  await expect(await page.request.post("/api/v1/auth/dev-login", { data: { telegramId } })).toBeOK();
  const { path } = await getActiveCar(page.request);
  await expect(await page.request.post(`${path}/expenses`, {
    data: {
      category: "service",
      amountKopecks: 1850000,
      comment: "Замена моторного масла, фильтров и диагностика подвески. ".repeat(8),
      odometerKm: 84312,
    },
  })).toBeOK();
  await page.goto("/");
  await page.locator(".home-month-latest:not(.home-month-empty)").click();
  const panel = page.getByRole("dialog");
  await expect(panel).toBeVisible();
  const grip = panel.locator(".panel-grab");
  async function drag(distance: number) {
    await expect(panel).toHaveCSS("transform", "none");
    const box = (await grip.boundingBox())!;
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.down();
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2 + distance, { steps: 8 });
    await page.mouse.up();
  }
  await expect.poll(async () => (await panel.boundingBox())?.height ?? 0).toBeGreaterThan(420);
  await drag(90);
  await expect(panel).toHaveCSS("max-height", "60%");
  await expect.poll(async () => (await panel.boundingBox())?.height).toBe(360);
  await drag(-90);
  await expect.poll(async () => (await panel.boundingBox())?.height ?? 0).toBeGreaterThan(420);
  await drag(90);
  await expect(panel).toHaveCSS("max-height", "60%");
  await drag(90);
  await expect(panel).toBeHidden();
});

for (const reducedMotion of ["no-preference", "reduce"] as const) {
  test(`disclosures fade in and press feedback scales once with ${reducedMotion}`, async ({ page }) => {
    const reduced = reducedMotion === "reduce";
    await page.emulateMedia({ reducedMotion });
    await page.route("https://telegram.org/**", route => route.abort());
    const telegramId = 749930000 + page.viewportSize()!.width + Number(reduced);
    await expect(await page.request.post("/api/v1/auth/dev-login", { data: { telegramId } })).toBeOK();
    await page.goto("/");
    await page.locator("#tab-assistant").click();
    await page.locator("#chat-input").fill("Test");
    const button = page.locator(".ask-form .send-btn");
    await button.hover();
    await page.mouse.down();
    await expect(button).toHaveCSS("scale", reduced ? "none" : "0.95");
    await expect(button).toHaveCSS("transform", "none");
    await expect(button.locator("svg")).toHaveCSS("scale", "none");
    await page.mouse.move(0, 0);
    await page.mouse.up();

    await page.getByRole("tab", { name: "Ещё" }).click();
    await page.locator(".more-road").click();
    await page.getByRole("button", { name: "Добавить место" }).click();
    const editor = page.getByRole("dialog", { name: "Новое место" });
    const details = editor.locator(".saved-place-location");
    const latitude = details.getByLabel("Широта");
    await expect(latitude).toBeHidden();
    if (!reduced) await expect.poll(() => details.evaluate(el => getComputedStyle(el, "::details-content").opacity)).toBe("0");
    const opacity = await details.evaluate(details => {
      const read = () => Number(getComputedStyle(details, "::details-content").opacity);
      const closed = read();
      details.querySelector("summary")!.click();
      return { closed, opening: read() };
    });
    if (reduced) expect(opacity.opening).toBe(1);
    else {
      expect(opacity.closed).toBe(0);
      expect(opacity.opening).toBeLessThan(1);
    }
    await expect.poll(() => details.evaluate(el => getComputedStyle(el, "::details-content").opacity)).toBe("1");
    await expect(latitude).toBeVisible();
    await details.locator("summary").click();
    await expect(latitude).toBeHidden();
  });
}
