import { defineConfig } from "@playwright/test";

export default defineConfig({
  testDir: "./e2e",
  fullyParallel: true,
  expect: {
    toHaveScreenshot: {
      pathTemplate: "{testDir}/visual/{testFilePath}/{arg}{ext}",
    },
  },
  workers: process.env.CI ? "100%" : undefined,
  globalSetup: "./e2e/global-setup.ts",
  use: {
    serviceWorkers: "block",
    timezoneId: "UTC",
    isMobile: true,
    hasTouch: true,
    trace: "retain-on-failure",
    screenshot: "only-on-failure",
  },
  projects: [
    {
      name: "chromium-320",
      use: { browserName: "chromium", viewport: { width: 320, height: 640 } },
    },
    {
      name: "webkit-390",
      use: { browserName: "webkit", viewport: { width: 390, height: 844 }, reducedMotion: "reduce" },
    },
    {
      name: "desktop-1280",
      use: {
        browserName: "chromium",
        viewport: { width: 1280, height: 800 },
        isMobile: false,
        hasTouch: false,
      },
    },
  ],
});
