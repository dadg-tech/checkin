import { expect, getActiveCar, test } from "./garage.ts";

for (const reducedMotion of ["no-preference", "reduce"] as const) {
  test(`compact actions and motion with ${reducedMotion}`, async ({ page }) => {
    test.skip(page.viewportSize()!.width >= 768, "Compact workspace only");
    await page.emulateMedia({ reducedMotion });
    await page.route("https://telegram.org/**", route => route.abort());
    const telegramId = 749980000 + page.viewportSize()!.width + Number(reducedMotion === "reduce");
    await expect(await page.request.post("/api/v1/auth/dev-login", { data: { telegramId } })).toBeOK();
    const { path } = await getActiveCar(page.request);
    await expect(await page.request.put(path + "/onboarding", { data: { name: "BMW 530i", odometerKm: 84312 } })).toBeOK();
    await page.goto("/");
    await page.locator(".tabs [data-route=assistant]").click();
    await expect(page.locator("#chat-input")).toBeVisible();
    await expect(page.locator("[data-chat-history], [data-action=garage-list]")).toHaveCount(0);
    await expect(page.locator("[data-chat-new]")).toHaveCount(0);
    await page.locator(".tabs [data-route=service]").click();
    await expect(page.locator(".plan-empty")).toBeVisible();
    await expect(page.locator("[data-plan-add], [data-service-pencil]")).toHaveCount(1);
    await page.locator(".tabs [data-route=trips]").click();
    await expect(page.locator(".more-road")).toBeVisible();
    await expect(page.locator(".more-grid [data-route=profile]")).toHaveCount(1);
    await expect(page.locator(".m-head, .mobile-scroll .avatar")).toHaveCount(0);
    expect((await page.locator(".more-road").boundingBox())!.height).toBeLessThan(80);
    await expect(page.locator(".more-road > .ic").first()).toHaveCSS("animation-name",
      reducedMotion === "reduce" ? "none" : "ci-confirm");
    await page.locator(".more-grid [data-route=profile]").click();
    await expect(page.locator(".mobile-profile-id")).toBeVisible();
    await page.locator(".m-back").click();
    await expect(page.locator(".more-road")).toBeVisible();
  });
}
