import { EventEmitter, once } from "node:events";
import type { Page } from "@playwright/test";
import type { InviteStatus, IssuedInvite, SessionResponse } from "../../shared/types.ts";
import { closeProfile, expect, openProfile, test } from "./garage.ts";

const inviteURL = "https://t.me/checkin_test_bot?start=inv_Abcde12345";
const shareURL = `https://t.me/share/url?url=${encodeURIComponent(inviteURL)}`;

async function openTelegram(page: Page, initData: string) {
  await page.addInitScript((data) => {
    window.Telegram = {
      WebApp: {
        initData: data,
        version: "8.0",
        platform: "ios",
        ready() {},
        expand() {},
        openTelegramLink(url) {
          document.documentElement.dataset.sharedInvite = url;
        },
      },
    };
  }, initData);
}

async function enableInvites(page: Page, source: "channel" | "owner") {
  await page.route("**/api/v1/auth/{session,dev-login}", async (route) => {
    const response = await route.fetch();
    const session: SessionResponse = await response.json();
    session.authModes.invitations = true;
    if (session.authenticated) {
      session.access = { status: "club_member", source, tier: "club", role: source === "owner" ? "owner" : "club_member", checkedAt: null };
    }
    await route.fulfill({ response, json: session });
  });
}

test.beforeEach(async ({ page }) => {
  await page.route("https://telegram.org/**", (route) => route.abort());
});

test("отказ OIDC не теряет ссылку на раздел и параметры запуска", async ({ page }) => {
  await page.goto("/?auth=closed_beta&tab=journal&campaign=beta#help");
  await expect(page.getByRole("alert")).toContainText("Закрытая бета");
  await expect(page.getByRole("alert")).toContainText("откройте ссылку-приглашение в Telegram");
  await expect(page).toHaveURL(/\/\?tab=journal&campaign=beta#help$/);
  await expect(page.getByRole("region", { name: "Пригласить друга" })).toHaveCount(0);

  await page.getByRole("button", { name: "Локальный вход (dev)" }).press("Enter");
  await expect(page.getByRole("tab", { name: "Расходы" })).toHaveAttribute("aria-selected", "true");
  await expect(page).toHaveURL(/campaign=beta.*#help$/);
});

test("Telegram проверяет подписанный запуск, прежде чем открыть гараж из существующей сессии", async ({ page }) => {
  const initData = `user=${encodeURIComponent(JSON.stringify({ id: 42 }))}&hash=test`;
  await openTelegram(page, initData);
  await page.route("**/api/v1/auth/session", (route) => route.fulfill({
    json: {
      authenticated: true,
      isAdmin: false,
      cars: [{ id: 11, name: "Старая машина", archivedAt: null, onboardingPending: false, accessRole: "owner", writesAllowed: true }],
      user: {
        id: 1, telegramId: 123456789, displayName: "Владелец гаража", activeCarCount: 1, carLimit: 1,
        notifications: { dueSoon: true, overdue: true, missedFuel: true, monthlyReport: true },
      },
      authModes: { telegramOidc: false, telegramMiniApp: true, devBypass: false },
    } satisfies SessionResponse,
  }));
  const loginGate = new EventEmitter();
  const allowResponse = once(loginGate, "release");
  await page.route("**/api/v1/auth/telegram/miniapp", async (route) => {
    await allowResponse;
    await route.fulfill({
      status: 403,
      json: { error: { code: "closed_beta", message: "Forbidden" } },
    });
  });
  const signInRequest = page.waitForRequest("**/api/v1/auth/telegram/miniapp");
  const garageRequests: string[] = [];
  const publicInfoRequests: Promise<Record<string, string>>[] = [];
  page.on("request", (request) => {
    const pathname = new URL(request.url()).pathname;
    if (pathname === "/api/v1/info" && request.method() === "GET") {
      publicInfoRequests.push(request.allHeaders());
      return;
    }
    if (pathname.startsWith("/api/v1/") && !pathname.startsWith("/api/v1/auth/")) {
      garageRequests.push(pathname);
    }
  });

  try {
    await page.goto("/?campaign=beta#help");
    expect((await signInRequest).postDataJSON()).toEqual({ initData });
    await expect(page.getByRole("button", { name: "Входим через Telegram…" })).toBeDisabled();
    await expect(page.getByRole("heading", { name: /Ваш гараж/ })).toHaveCount(0);
    await expect(page.locator("video")).toHaveCount(0);
    await expect(page.getByRole("tablist", { name: "Разделы гаража" })).toHaveCount(0);
    await expect(page.getByText("Старая машина")).toHaveCount(0);
  } finally {
    loginGate.emit("release");
  }
  await expect(page.getByRole("alert")).toContainText("Закрытая бета");
  await expect(page.getByRole("heading", { name: /Твой гараж/ })).toHaveCount(0);
  await expect(page.getByRole("region", { name: "Пригласить друга" })).toHaveCount(0);
  await expect(page).toHaveURL(/campaign=beta.*#help$/);
  expect(garageRequests).toEqual([]);
  for (const headers of await Promise.all(publicInfoRequests)) {
    expect(headers.cookie).toBeUndefined();
    expect(headers.authorization).toBeUndefined();
  }
  await expect(page.getByText("Старая машина")).toHaveCount(0);
});

test("повторяет выдачу той же ссылки и делится ей после исчерпания лимита", async ({ page }) => {
  await openTelegram(page, "");
  await enableInvites(page, "channel");
  let remaining = 1;
  const issuanceKeys: Array<string | undefined> = [];
  await page.route("**/api/v1/invites", async (route) => {
    if (route.request().method() === "GET") {
      await route.fulfill({ json: { remaining, quota: 2 } satisfies InviteStatus });
      return;
    }
    issuanceKeys.push(route.request().headers()["idempotency-key"]);
    remaining = 0;
    if (issuanceKeys.length === 1) {
      await route.fulfill({
        status: 503,
        json: { error: { code: "invites_unavailable", message: "Unavailable" } },
      });
      return;
    }
    await route.fulfill({
      status: 201,
      json: { id: 1, remaining, quota: 2, url: inviteURL, shareUrl: shareURL } satisfies IssuedInvite,
    });
  });

  await page.goto("/");
  await page.getByRole("button", { name: "Локальный вход (dev)" }).click();
  const settings = await openProfile(page, "invite");
  await expect(settings).toHaveAccessibleName("Поделиться приложением");
  await expect(settings.getByLabel("Роль по приглашению")).toHaveCount(0);
  const invitations = settings.getByRole("region", { name: "Пригласить друга" });
  await expect(invitations.getByRole("status")).toHaveText("Осталось приглашений: 1 из 2");
  await invitations.getByRole("button", { name: "Создать приглашение" }).press("Enter");
  await expect(invitations.getByRole("alert")).toContainText("Приглашения временно недоступны");
  await closeProfile(page);
  await expect(settings).toBeHidden();
  await openProfile(page, "invite");
  await expect(invitations.getByRole("status")).toHaveText("Осталось приглашений: 0 из 2");
  await invitations.getByRole("button", { name: "Повторить создание" }).click();

  await expect(invitations.getByText(inviteURL, { exact: true })).toBeVisible();
  await expect(invitations.getByRole("button", { name: "Создать приглашение" })).toBeDisabled();
  const share = invitations.getByRole("link", { name: "Поделиться в Telegram" });
  await share.press("Enter");
  await expect(page.locator("html")).toHaveAttribute("data-shared-invite", shareURL);
  expect(issuanceKeys[0]).toMatch(/^[\w-]+$/);
  expect(issuanceKeys).toEqual([issuanceKeys[0], issuanceKeys[0]]);
});

test("в браузере показывает приглашения без ограничений и обрабатывает отказ из-за лимита", async ({ page }) => {
  await enableInvites(page, "owner");
  let statusAvailable = false;
  await page.route("**/api/v1/invites", async (route) => {
    if (route.request().method() === "POST") {
      await route.fulfill({
        status: 409,
        json: { error: { code: "invite_quota", message: "Quota exceeded" } },
      });
    } else if (statusAvailable) {
      await route.fulfill({ json: { remaining: null, quota: null } satisfies InviteStatus });
    } else {
      await route.fulfill({
        status: 503,
        json: { error: { code: "invites_unavailable", message: "Unavailable" } },
      });
    }
  });

  await page.goto("/");
  await page.getByRole("button", { name: "Открыть демогараж" }).click();
  const settings = await openProfile(page, "invite");
  const invitations = settings.getByRole("region", { name: "Пригласить друга" });
  const create = invitations.getByRole("button", { name: "Создать приглашение" });
  await expect(invitations.getByRole("alert")).toContainText("Приглашения временно недоступны");
  await expect(create).toBeDisabled();
  statusAvailable = true;
  await invitations.getByRole("button", { name: "Повторить загрузку" }).click();
  await expect(invitations.getByRole("status")).toHaveText("Приглашения без ограничений");
  await create.click();
  await expect(invitations.getByRole("alert")).toHaveText("Лимит приглашений закончился.");
  await expect(create).toBeDisabled();
  await expect(invitations.getByRole("link", { name: "Поделиться в Telegram" })).toHaveCount(0);
});
