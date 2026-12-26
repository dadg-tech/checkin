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
    const features = /\/features-[\w-]+\.js$/;
    const requests: string[] = [];
    page.on("request", request => {
      if (features.test(request.url())) requests.push(request.url());
    });
    await page.goto("/");
    await expect(page.locator(".auto-id")).toContainText("BMW 530i");
    if (!reduced) await expect(page.locator(".record-face")).toBeVisible();
    const selected = page.locator('[role="tab"][aria-selected="true"] .tab-pill');
    await expect(selected).toHaveCount(1);
    const expenses = page.locator("#tab-expenses");
    const axis = compact ? "x" : "y";
    const extent = compact ? "width" : "height";
    const initial = (await selected.boundingBox())![axis];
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
      await page.locator(".auto-photo").click();
      const viewer = page.locator(".home-vehicle-viewer");
      await expect(viewer).toBeVisible();
      await viewer.locator('[data-node="battery"]').click();
      await expect(viewer.locator('[data-node="battery"]')).toHaveAttribute("aria-pressed", "true");
      for (const distance of [24, 100]) {
        await expect(viewer).toHaveCSS("transform", "none");
        const photo = (await viewer.locator(".viewer-stage").boundingBox())!;
        const x = photo.x + photo.width * .8;
        const y = photo.y + photo.height * .2;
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
    const toggle = page.locator(compact ? ".theme-toggle" : ".workspace-theme");
    const chrome = page.locator('meta[name="theme-color"]');
    await expect(chrome).toHaveCount(2);
    for (const meta of await chrome.all()) await expect(meta).toHaveAttribute("content", /^#ffffff$/i);
    await toggle.click();
    await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
    await expect(page.locator(".app-viewport .screen")).toHaveCSS("background-color", "rgb(0, 0, 0)");
    for (const meta of await chrome.all()) await expect(meta).toHaveAttribute("content", "#000000");
    expect(requests).toHaveLength(reduced ? 0 : 1);
    await page.reload();
    await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
    expect(errors).toEqual([]);
  });
}
