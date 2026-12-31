import { closeProfile, expect, openCarSettings, openTools, test } from "./garage.ts";
import { loginWithCar } from "./fixtures/seed-car.ts";

for (const theme of ["light", "dark"] as const) {
  const canvas = theme === "dark" ? "rgb(0, 0, 0)" : "rgb(255, 255, 255)";
  const accent = theme === "dark" ? "rgb(250, 250, 250)" : "rgb(10, 10, 10)";
  test("login, Parts and garage tools share the " + theme + " theme", async ({ page }) => {
    await page.route("https://telegram.org/**", route => route.abort());
    await page.addInitScript(pref => localStorage.setItem("checkin_theme_pref", pref), theme);
    await page.emulateMedia({ colorScheme: theme === "dark" ? "light" : "dark", reducedMotion: theme === "dark" ? "no-preference" : "reduce" });
    const features: string[] = [];
    page.on("request", request => {
      if (/\/features-[\w-]+\.js$/.test(request.url())) features.push(request.url());
    });
    await page.goto("/");
    await expect(page.locator(".auth-screen")).toHaveCSS("background-color", canvas);
    await expect(page.locator(".auth-wordmark img")).toHaveJSProperty("naturalWidth", 192);
    await expect(page.getByRole("button", { name: "English (beta)" })).toBeInViewport();
    await expect(page.locator(".auth-primary-btn").first()).toHaveCSS("background-color",
      theme === "dark" ? "rgb(162, 212, 255)" : "rgb(17, 27, 41)");
    await expect(page.locator(".auth-card")).toHaveCSS("animation-name", theme === "dark" ? "sign-in-enter" : "none");
    const path = await loginWithCar(page.request, 749510000 + page.viewportSize()!.width * 2 + Number(theme === "dark"));
    await expect(await page.request.put(path + "/onboarding", { data: { name: "BMW 530i", odometerKm: 84312 } })).toBeOK();
    await page.goto("/parts/");
    await expect(page.locator("body")).toHaveCSS("background-color", canvas);
    await expect(page.locator('.parts-app-tabs [aria-pressed="true"]')).toHaveCSS("background-color", accent);
    await page.locator(".parts-app-tabs button").last().click();
    await expect(page.locator(".parts-panel.ownership")).toBeVisible();
    expect(features).toEqual([]);
    await page.goto("/");
    await expect(page.locator(".auto-id")).toBeVisible();
    const dialog = await openCarSettings(page);
    await expect(dialog).toHaveCSS("color", accent);
    await page.keyboard.press("Escape");
    await expect(dialog).toBeHidden();
    await expect(page.getByRole("dialog", { name: "Мои авто", exact: true })).toBeVisible();
    await closeProfile(page);
    for (const tab of ["overview", "maintenance", "expenses", "journal"] as const) {
      await openTools(page, tab);
      const panel = page.locator("#mobile-view");
      await expect(panel.locator(":scope > :not(.loading-shell, .garage-notice, .m-head)").first()).toBeVisible();
      await expect(panel).toHaveCSS("color", accent);
      await expect.poll(() => panel.evaluate(node => node.scrollWidth <= node.clientWidth + 1)).toBe(true);
    }
  });
}

test("Parts follows system appearance changes without reloading", async ({ page }) => {
  await page.route("https://telegram.org/**", route => route.abort());
  await page.addInitScript(() => localStorage.setItem("checkin_theme_pref", "system"));
  await page.emulateMedia({ colorScheme: "dark" });
  await page.goto("/parts/");
  await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
  await page.emulateMedia({ colorScheme: "light" });
  await expect(page.locator("html")).toHaveAttribute("data-theme", "light");
});
