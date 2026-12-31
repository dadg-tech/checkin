import type { Page } from "@playwright/test";
import { expect, getActiveCar, openProfile, test } from "./garage.ts";

const channelsPath = "/api/v1/notifications/channels";
const offer = "Получать напоминания на этом устройстве?";

async function start(page: Page, account: number, permission: NotificationPermission = "default") {
  await page.route("https://telegram.org/**", route => route.abort());
  const telegramId = account + page.viewportSize()!.width;
  await expect(await page.request.post("/api/v1/auth/dev-login", { data: { telegramId } })).toBeOK();
  const { path } = await getActiveCar(page.request);
  await expect(await page.request.put(path + "/onboarding", { data: { name: "BMW 530i", odometerKm: 84312 } })).toBeOK();
  const { webPush } = await (await page.request.get(channelsPath)).json();
  const keys = { p256dh: webPush.vapidPublicKey, auth: "AAAAAAAAAAAAAAAAAAAAAA" };
  await page.addInitScript(({ permission, keys, telegramId }) => {
    const endpoint = "https://push.example/" + telegramId;
    let subscribed = false;
    const subscription = {
      endpoint,
      unsubscribe: async () => { subscribed = false; return true; },
      toJSON: () => ({ endpoint, keys }),
    };
    const pushManager = {
      getSubscription: async () => subscribed ? subscription : null,
      subscribe: async () => {
        if (permission !== "granted") throw new Error("Permission required");
        subscribed = true;
        return subscription;
      },
    };
    const registration = { pushManager };
    Object.defineProperty(navigator.serviceWorker, "getRegistration", { value: async () => registration });
    Object.defineProperty(navigator.serviceWorker, "ready", { value: Promise.resolve(registration) });
    Object.defineProperty(window, "PushManager", { value: class {} });
    Object.defineProperty(window, "Notification", { value: {
      get permission() { return permission; },
      requestPermission: async () => { permission = "granted"; return permission; },
    } });
  }, { permission, keys, telegramId });
  await page.goto("/");
  await expect(page.locator(".auto-id")).toContainText("BMW 530i");
  return keys;
}

test("install offers push, identifies this browser and updates the device count after removal", async ({ page }) => {
  const keys = await start(page, 749610000);
  await expect(await page.request.post(channelsPath + "/web-push/subscriptions", {
    data: { endpoint: "https://push.example/other", keys, deviceLabel: "Other" },
  })).toBeOK();
  await page.evaluate(() => window.dispatchEvent(new Event("appinstalled")));
  await expect(page.getByText(offer)).toBeVisible();
  expect(await page.evaluate(() => Notification.permission)).toBe("default");
  await page.getByRole("button", { name: "Включить", exact: true }).click();
  await expect(page.getByText("Устройство подключено.")).toBeVisible();
  const profile = await openProfile(page, "reminders");
  const row = page.locator('[data-report="reminders"]');
  await expect(row).toContainText("2 устройства");
  const here = profile.getByRole("listitem").filter({ hasText: "Это устройство" });
  await expect(here).toHaveCount(1);
  await expect(here).not.toContainText("Other");
  await expect(profile.getByText("Подключить это устройство")).toHaveCount(0);
  await here.getByRole("button", { name: "Удалить" }).click();
  await expect(row).toContainText("1 устройство");
  await expect(profile.getByText("Подключить это устройство")).toBeVisible();
  expect(await page.evaluate(async () => (await navigator.serviceWorker.ready).pushManager.getSubscription())).toBeNull();
  await profile.getByRole("switch", { name: "Присылать на подключённые устройства" }).click();
  await expect(row).toContainText("Нет канала");
  const delivery = profile.getByRole("region", { name: "Способы получения уведомлений" });
  await expect(delivery).toContainText("Уведомления не придут");
  const summary = delivery.getByRole("status").filter({ hasText: "Уведомления не придут" });
  await expect(summary).toContainText("Выбрано событий — 4");
  await profile.getByRole("switch", { name: "Ближайшие сроки" }).click();
  await expect(summary).toContainText("Выбрано событий — 3");
  const topics = profile.getByRole("heading", { name: "О чём напоминать" });
  expect((await topics.boundingBox())!.y).toBeLessThan((await delivery.boundingBox())!.y);
});

test("iPhone explains Home Screen installation and the permission step separately", async ({ page }) => {
  await page.addInitScript(() => {
    Object.defineProperty(navigator, "userAgent", { value: "iPhone" });
    Object.defineProperty(navigator, "standalone", { value: false });
  });
  await start(page, 749625000);
  const profile = await openProfile(page, "reminders");
  await expect(profile.getByText(/экран «Домой».*откройте.*разрешите уведомления/)).toBeVisible();
  await expect(profile.getByRole("button", { name: "Подключить это устройство" })).toHaveCount(0);
});

test("blocked permission shows recovery immediately and channel forms expand on demand", async ({ page }) => {
  await start(page, 749620000, "denied");
  await page.evaluate(() => window.dispatchEvent(new Event("appinstalled")));
  const profile = await openProfile(page, "reminders");
  await expect(profile.getByRole("heading", { name: "О чём напоминать" })).toBeVisible();
  await expect(profile.getByRole("switch", { name: /Погодные напоминания/ }))
    .toHaveAccessibleDescription("Сначала выберите город для прогноза.");
  await expect(profile.getByText(/Уведомления запрещены/)).toBeVisible();
  await expect(profile.getByText("Подключить это устройство")).toHaveCount(0);
  await expect(profile.getByLabel("Тема", { exact: true })).toBeHidden();
  const otherMethods = profile.getByRole("button", { name: "Другие способы" });
  await expect(otherMethods).toHaveAttribute("aria-expanded", "false");
  await expect(profile.getByRole("button", { name: /ntfy/ })).toBeHidden();
  await otherMethods.press("Enter");
  await expect(otherMethods).toHaveAttribute("aria-expanded", "true");
  await profile.getByRole("button", { name: /ntfy/ }).click();
  const topic = profile.getByLabel("Тема", { exact: true });
  await topic.fill("   ");
  await profile.locator(".notification-channel-form").filter({ has: page.getByLabel("Тема", { exact: true }) })
    .getByRole("button", { name: "Сохранить" }).click();
  await expect(topic).toBeFocused();
  await expect(topic).toHaveAttribute("aria-invalid", "true");
  await expect(topic).toHaveAccessibleDescription("Укажите тему ntfy.");
  await expect(profile.getByText("Укажите тему ntfy.")).toBeInViewport();
  await topic.fill("demo");
  await expect(topic).not.toHaveAttribute("aria-invalid", "true");
  const email = profile.locator(".notification-channel").filter({ hasText: "Почта" });
  await expect(email.locator("p").first()).toBeHidden();
  await email.getByRole("button", { name: /Почта/ }).click();
  await expect(email.locator("p").first()).toBeVisible();
  await otherMethods.click();
  await expect(topic).toBeHidden();
  await otherMethods.click();
  await expect(topic).toHaveValue("demo");
  await page.keyboard.press("Escape");
  const confirmation = page.getByRole("alertdialog", { name: "Закрыть без сохранения?" });
  await confirmation.getByRole("button", { name: "Продолжить ввод" }).click();
  await expect(topic).toHaveValue("demo");
  await page.keyboard.press("Escape");
  await confirmation.getByRole("button", { name: "Не сохранять" }).click();
  await expect(profile).toBeHidden();
  await expect(page.getByText(offer)).toHaveCount(0);
});

test("timed parking offers push and remembers dismissal", async ({ page }) => {
  await start(page, 749630000);
  await page.getByRole("tab", { name: "Ещё" }).click();
  await page.locator(".more-road").click();
  await page.locator('[data-action="parking"]').click();
  const parking = page.getByRole("dialog", { name: "Парковка", exact: true });
  await parking.locator('[name="place"]').fill("У вокзала");
  await parking.getByRole("button", { name: "60 мин", exact: true }).click();
  await parking.getByRole("button", { name: "Я припарковался" }).click();
  await expect(page.getByText(offer)).toBeVisible();
  await page.getByRole("button", { name: "Закрыть уведомление" }).click();
  await expect(page.getByText(offer)).toBeHidden();
  await page.reload();
  await expect(page.locator(".auto-id")).toBeVisible();
  await page.evaluate(() => window.dispatchEvent(new Event("appinstalled")));
  await openProfile(page, "reminders");
  await page.keyboard.press("Escape");
  await expect(page.getByText(offer)).toHaveCount(0);
  expect(await page.evaluate(() => Notification.permission)).toBe("default");
});

test("saving a scheduled maintenance task offers push after the sheet closes", async ({ page }) => {
  await start(page, 749640000);
  await page.getByRole("tab", { name: "Сервис" }).click();
  await page.locator('[data-layout="compact"] [data-service-pencil], [data-layout="wide"] [data-plan-add]').click();
  await page.locator(".service-menu [data-action=add-plan]").click();
  const sheet = page.locator(".mobile-service-sheet");
  await sheet.locator("[name=taskName]").fill("Замена масла");
  await sheet.locator("[name=period]").selectOption("km");
  await sheet.locator("[name=km]").fill("10000");
  await sheet.getByRole("button", { name: "Добавить в план" }).click();
  await expect(sheet).toBeHidden();
  await expect(page.getByText(offer)).toBeVisible({ timeout: 10000 });
});

test("the English status lists only channels ready to deliver", async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem("checkin.language", "en"));
  await start(page, 749650000);
  await page.route("**/api/v1/notifications/channels", async route => {
    const response = await route.fetch();
    const state = await response.json();
    state.telegram = { available: true, enabled: true };
    state.ntfy = { ...state.ntfy, available: true, enabled: true, topic: "checkin" };
    state.email = { ...state.email, available: true, enabled: true, verified: false, address: "test@example.com" };
    await route.fulfill({ response, json: state });
  });
  await page.getByRole("tab", { name: "More", exact: true }).click();
  await expect(page.locator('[data-report="reminders"]')).toHaveAccessibleName("Reminders Telegram · ntfy");
});

test("removing a device does not revive an install offer", async ({ page }) => {
  await start(page, 749660000);
  const profile = await openProfile(page, "reminders");
  await profile.getByRole("button", { name: "Подключить это устройство" }).click();
  const device = profile.getByRole("listitem").filter({ hasText: "Это устройство" });
  await expect(device).toBeVisible();
  await page.evaluate(() => window.dispatchEvent(new Event("appinstalled")));
  await device.getByRole("button", { name: "Удалить" }).click();
  await expect(profile.getByText("Подключить это устройство")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(profile).toBeHidden();
  await expect(page.getByText(offer)).toHaveCount(0);
});
