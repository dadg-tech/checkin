import type { Page } from "@playwright/test";
import { closeProfile, expect, expenseAmount, expenseSave, openProfile, openQuickActions, test } from "./garage.ts";

async function openSettings(page: Page) {
  await page.route("https://telegram.org/**", route => route.abort());
  await page.goto("/");
  await page.getByRole("button", { name: "Открыть демогараж" }).click();
  return (await openProfile(page, "install")).getByRole("region", { name: "Приложение", exact: true });
}

test("synthetic iOS guidance covers browsers without an install prompt", async ({ page }) => {
  await page.addInitScript(() => Object.defineProperty(navigator, "userAgent", { value: "iPhone CriOS" }));
  const panel = await openSettings(page);
  await expect(panel).toContainText("Safari");
  await expect(panel).toContainText("Данные машины и очередь сохраняются на этом устройстве");
  expect(await panel.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
});

test("synthetic Android prompt can be dismissed without claiming installation", async ({ page }) => {
  await page.addInitScript(() => Object.defineProperty(navigator, "userAgent", { value: "Android" }));
  const panel = await openSettings(page);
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

test("synthetic worker updates never reload an open sheet or expose details in the notice", async ({ page }) => {
  await fakeWorker(page);
  const panel = await openSettings(page);
  await panel.getByRole("button", { name: "Проверить обновления" }).click();
  await expect(panel.getByRole("status")).toContainText("Проверка завершена");
  const notice = page.locator(".update-notice");
  await expect(notice).toHaveCount(0);
  await page.keyboard.press("Escape");
  await expect(notice).toContainText("Доступна новая версия");
  await notice.getByRole("button", { name: "Обновить позже" }).click();
  await expect(notice).toHaveCount(0);
});

const offlineTest = test.extend({ serviceWorkers: "allow" });

offlineTest("a pending offline expense delays the synthetic update until sync succeeds", async ({ page, context }) => {
  const panel = await openSettings(page);
  await expect(panel).toBeVisible();
  await page.waitForFunction(() => navigator.serviceWorker.controller !== null);
  await closeProfile(page);
  await context.setOffline(true);
  await page.evaluate(() => window.dispatchEvent(new Event("offline")));
  await expect(page.locator(".app-canvas")).toHaveAttribute("data-has-offline", "true");
  await (await openQuickActions(page)).getByRole("button", { name: "Мойка" }).click();
  await expenseAmount(page).fill("801");
  await expenseSave(page).click();
  await expect(page.locator(".offline-banner")).toContainText("Ждёт отправки · 1");
  await page.evaluate(() => {
    const workers = navigator.serviceWorker;
    Object.defineProperty(workers, "controller", { value: {} });
    workers.dispatchEvent(new Event("controllerchange"));
  });
  const notice = page.locator(".update-notice");
  await expect(notice).toHaveCount(0);
  let release!: () => void;
  const hold = new Promise<void>(resolve => { release = resolve; });
  // WebKit can bypass context.route when a service worker controls the page.
  // Hold the real sync request before it reaches the worker in every browser.
  let started!: () => void;
  const request = new Promise<void>(resolve => { started = resolve; });
  await page.exposeFunction("holdExpenseSync", () => { started(); return hold; });
  await page.evaluate(() => {
    const send = window.fetch;
    window.fetch = async (input, init) => {
      const method = init?.method ?? (input instanceof Request ? input.method : "GET");
      const url = new URL(input instanceof Request ? input.url : input, location.href);
      if (method === "POST" && url.pathname.endsWith("/expenses")) {
        await (window as typeof window & { holdExpenseSync: () => Promise<void> }).holdExpenseSync();
      }
      return send.call(window, input, init);
    };
  });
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
