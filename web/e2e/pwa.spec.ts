import type { Page } from "@playwright/test";
import { expect, test } from "./garage.ts";

async function openSettings(page: Page, isMobile: boolean) {
  await page.route("https://telegram.org/**", route => route.abort());
  await page.goto("/");
  await page.getByRole("button", { name: "Локальный вход (dev)" }).click();
  await (isMobile ? page.getByRole("button", { name: "Настройки гаража" }) : page.locator(".sidebar-car-btn")).click();
  return page.getByRole("dialog", { name: "Автомобиль" }).getByRole("region", { name: "Приложение", exact: true });
}

test("synthetic iOS guidance covers browsers without an install prompt", async ({ page, isMobile }) => {
  await page.addInitScript(() => Object.defineProperty(navigator, "userAgent", { value: "iPhone CriOS" }));
  const panel = await openSettings(page, isMobile);
  await expect(panel).toContainText("Safari");
  await expect(panel).toContainText("Данные машины и очередь сохраняются на этом устройстве");
  expect(await panel.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
});

test("synthetic Android prompt can be dismissed without claiming installation", async ({ page, isMobile }) => {
  await page.addInitScript(() => Object.defineProperty(navigator, "userAgent", { value: "Android" }));
  const panel = await openSettings(page, isMobile);
  await expect(panel).toContainText("Добавить на главный экран");
  await page.evaluate(() => {
    window.dispatchEvent(Object.assign(new Event("beforeinstallprompt", { cancelable: true }), {
      prompt: async () => undefined, userChoice: Promise.resolve({ outcome: "dismissed" }),
    }));
  });
  await panel.getByRole("button", { name: "Установить на экран «Домой»" }).click();
  await expect(panel.getByRole("status")).toContainText("не установлено");
  await page.evaluate(() => window.dispatchEvent(new Event("appinstalled")));
  await expect(panel).toContainText("Приложение установлено");
  await expect(panel).not.toContainText("не установлено");
  await expect(panel.getByText("Установить на экран «Домой»")).toHaveCount(0);
});

async function fakeWorker(page: Page) {
  await page.addInitScript(() => {
    const workers = Object.assign(new EventTarget(), {
      controller: {}, register: async () => ({}),
      getRegistration: async () => ({
        update: async () => {
          workers.controller = {};
          workers.dispatchEvent(new Event("controllerchange"));
        },
      }),
    });
    Object.defineProperty(navigator, "serviceWorker", { value: workers });
  });
}

test("synthetic worker updates never reload an open sheet or expose details in the notice", async ({ page, isMobile }) => {
  await fakeWorker(page);
  const panel = await openSettings(page, isMobile);
  await panel.getByRole("button", { name: "Проверить обновления" }).click();
  await expect(panel.getByRole("status")).toContainText("Проверка завершена");
  const notice = page.locator(".update-notice");
  await expect(notice).toHaveCount(0);
  await page.keyboard.press("Escape");
  await expect(notice).toContainText("Доступна новая версия");
  await notice.getByRole("button", { name: "Обновить позже" }).click();
  await expect(notice).toHaveCount(0);
});

test("a pending offline expense delays the synthetic update until sync succeeds", async ({ page, context, isMobile }) => {
  await fakeWorker(page);
  const panel = await openSettings(page, isMobile);
  await expect(panel).toBeVisible();
  await page.keyboard.press("Escape");
  await context.setOffline(true);
  await page.evaluate(() => window.dispatchEvent(new Event("offline")));
  await expect(page.locator(".app-canvas")).toHaveAttribute("data-has-offline", "true");
  await page.getByRole("group", { name: "Быстрые действия" }).getByRole("button", { name: "Мойка" }).click();
  const form = page.getByRole("dialog", { name: "Новый расход" });
  await form.getByLabel(/Сумма в рублях/).fill("801");
  await form.getByRole("button", { name: "Сохранить", exact: true }).click();
  await expect(page.locator(".offline-banner")).toContainText("Ждёт отправки · 1");
  await page.evaluate(async () => (await navigator.serviceWorker.getRegistration())?.update());
  const notice = page.locator(".update-notice");
  await expect(notice).toHaveCount(0);
  let release!: () => void;
  const hold = new Promise<void>(resolve => { release = resolve; });
  await page.route("**/expenses", async route => {
    if (route.request().method() === "POST") await hold;
    await route.continue();
  });
  const request = page.waitForRequest(r => r.method() === "POST" && r.url().endsWith("/expenses"));
  await context.setOffline(false);
  await page.evaluate(() => window.dispatchEvent(new Event("online")));
  try {
    await request;
    await expect(notice).toHaveCount(0);
  } finally {
    release();
  }
  await expect(page.locator(".offline-banner")).toContainText("Сохранено на сервере");
  await expect(notice).toBeVisible();
  await expect(notice).not.toContainText("801");
});
