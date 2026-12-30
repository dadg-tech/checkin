import { expect, getActiveCar, openCarTab, test } from "./garage.ts";

test("в пустом гараже доступна карта до настройки машины и после пропуска", async ({ page }) => {
  await page.route("https://telegram.org/**", route => route.abort());
  const telegramId = 783300000 + page.viewportSize()!.width;
  await expect(await page.request.post("/api/v1/auth/dev-login", { data: { telegramId } })).toBeOK();
  await page.goto("/");
  await openCarTab(page);
  const card = page.getByRole("region", { name: "Карточка автомобиля" });
  const modes = card.getByRole("group", { name: "Вид автомобиля" });
  await expect(modes.getByRole("button")).toHaveText(["Обзор", "Карта", "Рентген"]);
  await expect(card).toContainText("Схема BMW 5 серии (G30)");
  await modes.getByRole("button", { name: "Карта" }).press("Enter");
  await expect(card.getByRole("group", { name: "Карта узлов BMW" }).getByRole("button")).toHaveCount(8);
  const { car, path } = await getActiveCar(page.request);
  expect(car).toMatchObject({ name: "Мой автомобиль", onboardingPending: true });

  await expect(await page.request.put(`${path}/onboarding`, { data: { skip: true } })).toBeOK();
  await page.reload();
  await openCarTab(page);
  await expect(modes).toBeVisible();
  await card.getByRole("button", { name: "Открыть карту узлов BMW" }).click();
  await expect(modes.getByRole("button", { name: "Карта" })).toHaveAttribute("aria-pressed", "true");

  await expect(await page.request.put(`${path}/passport`, { data: { vin: "WVGZZZ5NZKW123456", items: [] } })).toBeOK();
  const passport = page.waitForResponse(`**${path}/passport`);
  await page.reload();
  await openCarTab(page);
  await (await passport).finished();
  await expect(modes.getByRole("button")).toHaveText(["Обзор", "Карта"]);
  await expect(modes.getByRole("button", { name: "Рентген" })).toHaveCount(0);
});

test("в гараже BMW связаны обзор, схема, список и рентген", async ({ page, browserName }) => {
  await page.addInitScript(() => localStorage.setItem("checkin_theme_pref", "system"));
  await page.route("https://telegram.org/**", (route) => route.abort());
  await page.clock.setFixedTime(new Date("2026-12-12T12:00:00Z"));
  const telegramId = 783100000 + page.viewportSize()!.width;
  await expect(await page.request.post("/api/v1/auth/dev-login", { data: { telegramId } })).toBeOK();
  const { path } = await getActiveCar(page.request);
  await expect(await page.request.put(`${path}/onboarding`, { data: {
    name: "BMW 530i", odometerKm: 84312,
  } })).toBeOK();
  await expect(await page.request.post(`${path}/service-logs`, { data: {
    kind: "repair", title: "Замена колодок", doneDate: "2026-05-12", odometerKm: 81930,
    zones: ["brakes"], amountKopecks: 600000,
  } })).toBeOK();
  for (const data of [
    { category: "fuel", amountKopecks: 320000, liters: 42, odometerKm: 83712, date: "2026-12-04" },
    { category: "wash", amountKopecks: 95000, date: "2026-12-07" },
    { category: "parking", amountKopecks: 20000, date: "2026-12-08" },
    { category: "fuel", amountKopecks: 368000, liters: 51.6, odometerKm: 84312, date: "2026-12-12" },
  ]) await expect(await page.request.post(`${path}/expenses`, { data })).toBeOK();
  await expect(await page.request.post(`${path}/maintenance`, { data: {
    title: "Замена масла", kind: "service", intervalKm: 10000, lastDoneOdometerKm: 75512, zones: ["engine"],
  } })).toBeOK();

  const requests: string[] = [];
  page.on("request", r => { if (/service-map|BmwXray-.*\.js/.test(r.url())) requests.push(r.url()); });
  await page.emulateMedia({ colorScheme: "dark" });
  await page.goto("/");
  const recent = page.getByRole("region", { name: "Последние операции" });
  await expect(page.getByRole("tabpanel", { name: "Авто", exact: true })).toBeVisible();
  await expect(page.getByRole("group", { name: "Вид автомобиля" })).toHaveCount(0);
  await openCarTab(page);
  await expect(recent).toContainText("Мойка");
  const modes = page.getByRole("group", { name: "Вид автомобиля" });
  const diagram = page.getByRole("group", { name: "Карта узлов BMW" });
  const hero = page.getByRole("button", { name: "Открыть карту узлов BMW" });
  await expect(modes.getByRole("button", { name: "Обзор" })).toHaveAttribute("aria-pressed", "true");
  await expect(page.getByRole("region", { name: "Карточка автомобиля" }).getByRole("button", { name: /Замена масла/ })).toContainText(/Осталось 1\s200\sкм/);
  await expect(page.getByRole("region", { name: "Карточка автомобиля" })).toContainText(/71,32\s₽\/л/);
  expect(requests).toEqual([]);

  const lights = page.getByRole("button", { name: "Подсветка фар на изображении" });
  await expect(lights).toHaveAttribute("aria-pressed", "true");
  await lights.press("Space");
  await expect(lights).toHaveAttribute("aria-pressed", "false");

  await hero.click();
  await expect(diagram.getByRole("button")).toHaveCount(8);
  const brakes = diagram.getByRole("button", { name: "Тормоза", exact: true });
  await brakes.click();
  const history = page.getByRole("region", { name: "История по узлам" });
  await expect(history.getByRole("heading", { name: "Тормоза" })).toBeVisible();
  await expect(history.getByRole("article", { name: "Замена колодок" })).toBeVisible();
  await history.getByRole("button", { name: "Все узлы списком" }).click();
  await expect(history.getByRole("group", { name: "Список узлов" })).toBeVisible();
  await history.getByRole("button", { name: "К карте узлов" }).click();
  await expect(brakes).toHaveAttribute("aria-pressed", "true");
  expect(requests.some(url => url.includes("BmwXray-"))).toBe(false);

  await modes.getByRole("button", { name: "Рентген" }).click();
  if (browserName === "chromium") {
    await expect(history.getByRole("slider", { name: "Прозрачность кузова" })).toHaveValue("76");
    await expect(history.getByRole("combobox", { name: "Узлы автомобиля" })).toHaveValue("brakes");
  } else {
    await expect(history.getByRole("slider").or(history.getByText(/3D недоступно/))).toBeVisible();
  }
  await modes.getByRole("button", { name: "Обзор" }).click();
  await expect(page.getByRole("group", { name: "Вид автомобиля" })).toBeVisible();
  await modes.getByRole("button", { name: "Карта" }).click();
  await expect(brakes).toHaveAttribute("aria-pressed", "true");
  await history.getByRole("button", { name: "Записать ремонт" }).click();
  await expect(page.getByRole("dialog")).toBeVisible();
});

test("переходы режимов сохраняют состояние панели, прогревают 3D-чанк и выравнивают колонки", async ({ page, browserName }) => {
  await page.route("https://telegram.org/**", (route) => route.abort());
  const telegramId = 783500000 + page.viewportSize()!.width;
  await expect(await page.request.post("/api/v1/auth/dev-login", { data: { telegramId } })).toBeOK();
  const { path } = await getActiveCar(page.request);
  await expect(await page.request.put(`${path}/onboarding`, { data: {
    name: "BMW 530i", odometerKm: 84312,
  } })).toBeOK();
  await expect(await page.request.post(`${path}/issues`, { data: {
    title: "Скрип тормозов", zones: ["brakes"],
  } })).toBeOK();

  if (browserName === "chromium") {
    await page.addInitScript(() => {
      const contexts = new Set<WebGL2RenderingContext>();
      const linkProgram = WebGL2RenderingContext.prototype.linkProgram;
      WebGL2RenderingContext.prototype.linkProgram = function (program) {
        contexts.add(this);
        linkProgram.call(this, program);
      };
      Object.defineProperty(window, "garageWarmContexts", { get: () => contexts.size });
    });
  }
  const xrayRequests: string[] = [];
  page.on("request", (r) => { if (/BmwXray-.*\.js/.test(r.url())) xrayRequests.push(r.url()); });

  await page.goto("/");
  await openCarTab(page);
  const card = page.getByRole("region", { name: "Карточка автомобиля" });
  const modes = card.getByRole("group", { name: "Вид автомобиля" });
  const overviewBtn = modes.getByRole("button", { name: "Обзор" });
  const mapBtn = modes.getByRole("button", { name: "Карта" });
  const xrayBtn = modes.getByRole("button", { name: "Рентген" });

  // Measure Overview header, tabs, and right-column geometry before switching.
  const headerGeometry = () => card.evaluate((section) => {
    const origin = section.getBoundingClientRect();
    const measure = (selector: string) => {
      const rect = section.querySelector(selector)!.getBoundingClientRect();
      return { x: rect.x - origin.x, y: rect.y - origin.y, width: rect.width, height: rect.height };
    };
    return { top: measure(".hero-top"), modes: measure(".garage-modes") };
  });
  const initialHeader = await headerGeometry();
  const summaryBox = await card.locator(".hero-summary").boundingBox();
  expect(summaryBox).not.toBeNull();

  // Focusing "Рентген" prewarms the BmwXray chunk before clicking.
  expect(xrayRequests).toHaveLength(0);
  const prewarm = page.waitForRequest((r) => /BmwXray-.*\.js/.test(r.url()));
  await xrayBtn.focus();
  await prewarm;
  if (browserName === "chromium") {
    await expect.poll(() => page.evaluate(() => Reflect.get(window, "garageWarmContexts"))).toBe(1);
  }

  // WebKit scrolls the focused button into view. Compare viewport positions across the switch, not the focus.
  const initialModesBox = await modes.boundingBox();
  expect(initialModesBox).not.toBeNull();
  await mapBtn.click();
  const history = page.getByRole("region", { name: "История по узлам" });
  await expect(history.getByRole("group", { name: "Карта узлов BMW" })).toBeVisible();
  expect(await headerGeometry()).toEqual(initialHeader);
  expect(await modes.boundingBox()).toEqual(initialModesBox);

  if (page.viewportSize()!.width >= 768) {
    const detailBox = await history.locator(".map-detail").boundingBox();
    expect(detailBox).not.toBeNull();
    expect(Math.abs(detailBox!.x - summaryBox!.x)).toBeLessThanOrEqual(2);
    expect(Math.abs(detailBox!.width - summaryBox!.width)).toBeLessThanOrEqual(2);
  }

  await history.getByRole("button", { name: "Перед СТО" }).click();
  await expect(history.getByRole("heading", { name: "Перед визитом в сервис" })).toBeVisible();
  await history.locator(".map-detail").evaluate((el) => { el.setAttribute("data-preserved", "yes"); });

  // Switch Map -> X-ray: .map-detail keeps both its filter state and DOM identity.
  await xrayBtn.click();
  await expect(history.getByRole("heading", { name: "Перед визитом в сервис" })).toBeVisible();
  await expect(history.locator(".map-detail")).toHaveAttribute("data-preserved", "yes");
  expect(await headerGeometry()).toEqual(initialHeader);

  if (browserName === "chromium") {
    const canvas = history.getByRole("group", { name: /Модель BMW/ });
    await expect(history.getByText("Загружаем модель BMW…")).toBeHidden();
    await expect(canvas).toBeVisible();
    await canvas.evaluate((el) => { el.setAttribute("data-stage-token", "warm"); });

    // Switch X-ray -> Map -> X-ray (kept mounted in MapContent) and verify canvas reuse.
    await mapBtn.click();
    await expect(history.locator(".map-detail")).toHaveAttribute("data-preserved", "yes");
    await xrayBtn.click();
    await expect(history.getByRole("group", { name: /Модель BMW/ })).toHaveAttribute("data-stage-token", "warm");

    // Switch X-ray -> Overview -> X-ray (restored from warm WebGL pool) and verify canvas reuse.
    await overviewBtn.click();
    await expect(page.getByRole("group", { name: "Вид автомобиля" })).toBeVisible();
    await xrayBtn.click();
    await expect(history.getByRole("group", { name: /Модель BMW/ })).toHaveAttribute("data-stage-token", "warm");
  }

  // Rapid interruptible switching settles cleanly with no stuck view-transition state.
  await mapBtn.click();
  await overviewBtn.click();
  await mapBtn.click();
  await expect(mapBtn).toHaveAttribute("aria-pressed", "true");
  await expect(history.getByRole("group", { name: "Карта узлов BMW" })).toBeVisible();
  await expect(page.locator("html")).not.toHaveAttribute("data-garage-vt", /.+/);
  await expect(history.locator('[data-layer-state="active"]')).toHaveCount(1);
});

test("нажатие у края кнопки открывает карту", async ({ page }) => {
  await page.route("https://telegram.org/**", route => route.abort());
  await page.emulateMedia({ reducedMotion: "no-preference" });
  const telegramId = 783810000 + page.viewportSize()!.width;
  await expect(await page.request.post("/api/v1/auth/dev-login", { data: { telegramId } })).toBeOK();
  await page.goto("/");
  await openCarTab(page);
  const card = page.getByRole("region", { name: "Карточка автомобиля" });
  const map = card.getByRole("button", { name: "Карта", exact: true });
  await expect(map).toBeVisible();
  await map.scrollIntoViewIfNeeded();
  const bounds = (await map.boundingBox())!;

  await page.mouse.move(Math.floor(bounds.x) + 1, Math.round(bounds.y + bounds.height / 2));
  await page.mouse.down();
  await map.evaluate(async button => {
    await Promise.allSettled(button.getAnimations({ subtree: true }).map(animation => animation.finished));
  });
  await page.mouse.up();

  await expect(card.getByRole("group", { name: "Карта узлов BMW" })).toBeVisible();
});

test("карта открывается после загрузки модуля, даже если гараж обновился", async ({ page }) => {
  await page.route("https://telegram.org/**", route => route.abort());
  await page.emulateMedia({ reducedMotion: "reduce" });
  const telegramId = 783600000 + page.viewportSize()!.width;
  await expect(await page.request.post("/api/v1/auth/dev-login", { data: { telegramId } })).toBeOK();
  const chunk = /\/ServiceMap-[^/]+\.js$/;
  const download = Promise.withResolvers<void>();
  await page.route(chunk, async route => {
    await download.promise;
    await route.continue();
  });

  await page.goto("/");
  await openCarTab(page);
  const card = page.getByRole("region", { name: "Карточка автомобиля" });
  const map = card.getByRole("button", { name: "Карта", exact: true });
  const requested = page.waitForRequest(chunk);
  try {
    await map.click();
    await requested;
    await expect(map).toHaveAttribute("aria-pressed", "true");
    await expect(card).toHaveAttribute("data-garage-mode", "overview");
    await page.evaluate(() => window.dispatchEvent(new Event("offline")));
    await expect(page.locator(".app-canvas")).toHaveAttribute("data-has-offline", "true");
  } finally {
    download.resolve();
  }

  await expect(card.getByRole("group", { name: "Карта узлов BMW" })).toBeVisible();
});

test("отменённый переход из обзора не открывает карту", async ({ page }) => {
  await page.route("https://telegram.org/**", route => route.abort());
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await page.addInitScript(() => {
    document.startViewTransition = (update) => {
      const finished = new Promise<void>(resolve => {
        document.addEventListener("finish-test-view-transition", () => {
          if (typeof update === "function") update();
          resolve();
        }, { once: true });
      });
      // Skipping the animation still allows the browser to run the queued update.
      return { finished, skipTransition() {} } as ViewTransition;
    };
  });
  const telegramId = 783700000 + page.viewportSize()!.width;
  await expect(await page.request.post("/api/v1/auth/dev-login", { data: { telegramId } })).toBeOK();
  await page.goto("/");
  await openCarTab(page);
  const card = page.getByRole("region", { name: "Карточка автомобиля" });
  const modes = card.getByRole("group", { name: "Вид автомобиля" });
  const root = page.locator("html");

  await modes.getByRole("button", { name: "Карта" }).click();
  await expect(root).toHaveAttribute("data-garage-vt", "morph");
  await expect(card).toHaveAttribute("data-garage-mode", "overview");
  await modes.getByRole("button", { name: "Обзор" }).click();
  await page.evaluate(() => document.dispatchEvent(new Event("finish-test-view-transition")));

  await expect(card).toHaveAttribute("data-garage-mode", "overview");
  await expect(root).not.toHaveAttribute("data-garage-vt", /.+/);
});

for (const width of [768, 1024, 1280]) {
  test(`режимы гаража сохраняют геометрию при ширине ${width}px`, async ({ page }, info) => {
    test.skip(info.project.name !== "desktop-1280");
    await page.setViewportSize({ width, height: 800 });
    await page.route("https://telegram.org/**", route => route.abort());
    await expect(await page.request.post("/api/v1/auth/dev-login", {
      data: { telegramId: 783900000 + width },
    })).toBeOK();
    if (width === 1024) {
      const { path } = await getActiveCar(page.request);
      for (let i = 1; i <= 8; i++) {
        await expect(await page.request.post(`${path}/issues`, { data: {
          title: `Проверка тормозов №${i}`, zones: ["brakes"],
        } })).toBeOK();
      }
    }
    const historyResponse = Promise.withResolvers<void>();
    await page.route(/\/service-map$/, async route => {
      await historyResponse.promise;
      await route.continue();
    });
    await page.goto("/");
    await expect(page.locator(".app-viewport")).toHaveAttribute("data-layout", "wide");
    await expect(page.getByRole("tablist", { name: "Разделы гаража" })).toHaveAttribute("aria-orientation", "vertical");
    await openCarTab(page);

    const card = page.getByRole("region", { name: "Карточка автомобиля" });
    const diagram = card.getByRole("group", { name: "Карта узлов BMW" });
    const map = card.getByRole("button", { name: "Карта", exact: true });
    const xray = card.getByRole("button", { name: "Рентген", exact: true });
    const overview = card.getByRole("button", { name: "Обзор", exact: true });
    await expect(card.getByRole("button", { name: "Открыть карту узлов BMW" })).toBeVisible();
    await expect(page.locator('[data-section="tires-heading"]')).toBeVisible();

    const layout = () => page.locator(".overview-grid").evaluate(async grid => {
      await document.fonts.ready;
      await new Promise(requestAnimationFrame);
      await new Promise(requestAnimationFrame);
      await Promise.allSettled([...grid.children].flatMap(node =>
        node.getAnimations().map(animation => animation.finished)));
      // Scrolling long repair histories into view moves the entire grid, not the panels inside it.
      const top = grid.getBoundingClientRect().top;
      function box(selector: string) {
        const { x, y, width } = grid.querySelector(selector)!.getBoundingClientRect();
        // Keep Chromium's 1/64 px layout precision when subtracting scrolled viewport coordinates.
        return { x, y: Math.round((y - top) * 64) / 64, width };
      }
      return {
        car: box(".vehicle-panel"), detail: box(".garage-panel"),
        content: box(":scope > .overview-col"), tires: box("[data-section='tires-heading']"),
      };
    });
    const settled = () => expect(page.locator("html")).not.toHaveAttribute("data-garage-vt", /.+/);
    const baseline = await layout();
    const shifts = await page.evaluateHandle(() => {
      const values: number[] = [];
      const observer = new PerformanceObserver(list => {
        for (const entry of list.getEntries()) {
          const shift = entry as PerformanceEntry & { hadRecentInput: boolean; value: number };
          if (!shift.hadRecentInput) values.push(shift.value);
        }
      });
      observer.observe({ type: "layout-shift" });
      return { values, observer };
    });
    await xray.focus();
    try {
      await map.click();
      await expect(card.getByRole("status")).toHaveText("Загружаем историю…");
      await settled();
      expect(await layout()).toEqual(baseline);
    } finally {
      historyResponse.resolve();
    }

    await expect(diagram.getByRole("button")).toHaveCount(8);
    const buttonsFit = await diagram.evaluate(async node => {
      await Promise.allSettled(node.getAnimations({ subtree: true }).map(animation => animation.finished));
      const frame = node.closest(".garage-stage")!.getBoundingClientRect();
      return [...node.querySelectorAll("button")].every(button => {
        const rect = button.getBoundingClientRect();
        return rect.width >= 44 && rect.height >= 44 && rect.left >= frame.left &&
          rect.right <= frame.right && rect.top >= frame.top && rect.bottom <= frame.bottom;
      });
    });
    expect(buttonsFit).toBe(true);
    if (width === 1024) {
      const panel = card.locator(".map-detail");
      await expect(panel.getByRole("article")).toHaveCount(8);
      expect(await panel.evaluate(node => node.scrollHeight > node.clientHeight)).toBe(true);
      await panel.getByRole("article").last().scrollIntoViewIfNeeded();
      await expect(panel.getByRole("article").last()).toBeInViewport();
    }
    expect(await layout()).toEqual(baseline);

    await xray.click();
    await expect(card.getByRole("slider", { name: "Прозрачность кузова" })).toBeVisible();
    await settled();
    expect(await layout()).toEqual(baseline);

    expect(await shifts.evaluate(({ values, observer }) => {
      observer.disconnect();
      return values;
    })).toEqual([]);

    const toggle = card.getByRole("button", { name: "Все узлы списком" });
    await toggle.scrollIntoViewIfNeeded();
    const toggleY = (await toggle.boundingBox())!.y;
    await toggle.click();
    await expect(card.getByRole("group", { name: "Список узлов" })).toBeVisible();
    await settled();
    await expect.poll(async () => (await layout()).content.y).toBeGreaterThan(baseline.content.y);
    expect((await card.getByRole("button", { name: "К карте узлов" }).boundingBox())!.y).toBe(toggleY);

    await overview.click();
    await settled();
    await expect.poll(layout).toEqual(baseline);
  });
}

for (const native of [true, false]) {
  test(`быстрые переключения со сниженным движением (${native ? "VT" : "CSS"})`, async ({ page }, info) => {
    test.skip(info.project.name !== "desktop-1280");
    await page.emulateMedia({ reducedMotion: "reduce" });
    if (!native) await page.addInitScript(() => {
      Object.defineProperty(document, "startViewTransition", { value: undefined });
    });
    await page.route("https://telegram.org/**", route => route.abort());
    await expect(await page.request.post("/api/v1/auth/dev-login", {
      data: { telegramId: 784000000 + Number(native) },
    })).toBeOK();
    await page.goto("/");
    await openCarTab(page);
    const card = page.getByRole("region", { name: "Карточка автомобиля" });
    const modes = card.getByRole("group", { name: "Вид автомобиля" });
    const map = modes.getByRole("button", { name: "Карта" });
    await map.click();
    await expect(card.getByRole("group", { name: "Карта узлов BMW" })).toBeVisible();

    const fades = await modes.evaluate(async (group, useVT) => {
      const [overview, diagram] = [...group.querySelectorAll("button")];
      if (!overview || !diagram) throw new Error("Garage tabs are missing");
      const effects = () => document.getAnimations().flatMap(animation => {
        const effect = animation.effect as KeyframeEffect;
        const matches = useVT ? effect.pseudoElement?.includes("garage-") :
          effect.target?.matches(".garage-stage, .garage-panel");
        if (!matches) return [];
        return [{
          duration: Number(effect.getComputedTiming().endTime),
          opacity: effect.getKeyframes().some(frame => frame.opacity !== undefined),
          transform: effect.getKeyframes().some(frame => frame.transform !== undefined),
        }];
      });
      overview.click();
      const measured: ReturnType<typeof effects> = [];
      for (let frame = 0; frame < 10; frame += 1) {
        await new Promise(requestAnimationFrame);
        measured.push(...effects());
        if (measured.length) break;
      }
      diagram.click();
      overview.click();
      diagram.click();
      return measured;
    }, native);
    expect(fades.length).toBeGreaterThan(0);
    expect(fades.every(fade => fade.duration <= 150 && fade.opacity && !fade.transform)).toBe(true);
    await expect(map).toHaveAttribute("aria-pressed", "true");
    await expect(card.getByRole("group", { name: "Карта узлов BMW" })).toBeVisible();
    await expect(card.locator('[data-layer-state="active"]')).toHaveCount(1);
    await expect(page.locator("html")).not.toHaveAttribute("data-garage-vt", /.+/);
  });
}
