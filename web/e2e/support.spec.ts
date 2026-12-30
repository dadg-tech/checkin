import { expect, openProfile, test } from "./garage.ts";

const support = "https://t.me/checkin_test_support_bot?start=";
const name = "Написать в поддержку";

test("поддержка доступна на экране входа и в профиле, в Mini App есть фолбэк на ссылку", async ({ page, context }) => {
  await page.route("https://telegram.org/**", route => route.abort());
  await context.route("https://t.me/**", route => route.fulfill({ contentType: "text/html", body: "Telegram" }));
  await page.addInitScript(() => {
    window.Telegram = { WebApp: {
      initData: "", platform: "ios", version: "8.0",
      ready() {}, expand() {},
      openTelegramLink(url) { document.documentElement.dataset.openedTelegram = url; },
    } };
  });
  await page.goto("/?auth=access_required&car=123&tab=journal");
  const link = page.getByRole("link", { name });
  await expect(link).toHaveAttribute("href", support + "login");
  await link.click();
  await expect(page.locator("html")).toHaveAttribute("data-opened-telegram", support + "login");

  await page.getByRole("button", { name: "Локальный вход (dev)" }).click();
  await openProfile(page);
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog")).toBeHidden();
  await expect(page.locator(".settings-groups").getByRole("link", { name })).toHaveAttribute("href", support + "profile");
  await link.click();
  await expect(page.locator("html")).toHaveAttribute("data-opened-telegram", support + "profile");
  expect(context.pages()).toHaveLength(1);

  await page.locator('button[data-report="security"]').click();
  const profileSupport = page.getByRole("dialog").getByRole("link", { name });
  await expect(profileSupport).toBeVisible();
  await page.evaluate(() => {
    window.Telegram!.WebApp!.openTelegramLink = () => { throw new Error("Bridge unavailable"); };
  });
  const [fallback] = await Promise.all([context.waitForEvent("page"), profileSupport.click()]);
  await expect(fallback).toHaveURL(support + "profile");
  expect(await fallback.evaluate(() => [document.referrer, window.opener === null])).toEqual(["", true]);
  await fallback.close();
});
