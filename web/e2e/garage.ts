import { spawn, type ChildProcess } from "node:child_process";
import { once } from "node:events";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test as base, request as playwrightRequest, type APIRequestContext, type FrameLocator, type Page } from "@playwright/test";

import type { CarsResponse } from "../../shared/types.ts";

type Garage = {
  baseURL: string;
};

const webDir = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const basePort = Number(process.env.CHECKIN_E2E_BASE_PORT ?? 16739);
const healthTimeoutMs = 20_000;
const pollIntervalMs = 15;

function delay(ms: number) {
  return new Promise<void>((resolveDelay) => {
    setTimeout(resolveDelay, ms);
  });
}

async function waitForOwnServer(port: number, server: ChildProcess, getOutput: () => string) {
  const baseURL = `http://127.0.0.1:${port}`;
  const healthURL = `${baseURL}/api/v1/health`;
  const addr = `127.0.0.1:${port}`;
  const listenMarks = [`"addr":"${addr}"`, `addr=${addr}`];
  const deadline = Date.now() + healthTimeoutMs;

  while (Date.now() < deadline) {
    if (server.exitCode !== null || server.signalCode !== null) {
      throw new Error(
        `Garage server exited before becoming healthy (code=${server.exitCode}, signal=${server.signalCode}):\n${getOutput()}`,
      );
    }

    const out = getOutput();
    if (listenMarks.some((mark) => out.includes(mark))) {
      try {
        const remainingMs = Math.max(100, deadline - Date.now());
        const response = await fetch(healthURL, {
          signal: AbortSignal.timeout(Math.min(1000, remainingMs)),
        });
        if (response.status === 200) {
          return;
        }
      } catch {
        // The process has logged its listen address, but the socket may not accept yet.
      }
    }

    await delay(pollIntervalMs);
  }

  throw new Error(`Timed out waiting for ${healthURL} after ${healthTimeoutMs}ms:\n${getOutput()}`);
}

async function stopServer(server: ChildProcess) {
  if (server.pid === undefined || server.exitCode !== null || server.signalCode !== null) {
    return;
  }
  const exited = once(server, "exit");
  server.kill("SIGTERM");
  await exited;
}

export async function withGarageServer(port: number, mode: "garage" | "admin" | "performance", use: (garage: Garage) => Promise<void>) {
  const baseURL = `http://127.0.0.1:${port}`;
  const server = spawn("sh", ["e2e/serve.sh", String(port), mode], {
    cwd: webDir,
    stdio: ["ignore", "pipe", "pipe"],
  });

  let output = "";
  const appendOutput = (chunk: Buffer) => {
    output = (output + chunk.toString("utf8")).slice(-8192);
  };
  server.stdout?.on("data", appendOutput);
  server.stderr?.on("data", appendOutput);

  try {
    await waitForOwnServer(port, server, () => output);
    await use({ baseURL });
  } finally {
    await stopServer(server);
  }
}

export const test = base.extend<{}, { garage: Garage }>({
  garage: [
    async ({}, use, workerInfo) => {
      // A replacement worker can reuse parallelIndex before the previous Go server exits.
      await withGarageServer(basePort + workerInfo.workerIndex, "garage", use);
    },
    { scope: "worker" },
  ],
  baseURL: async ({ garage }, use) => {
    await use(garage.baseURL);
  },
});

export { expect };

export async function installTelegramBackButton(page: Page) {
  await page.addInitScript(() => {
    window.Telegram = {
      WebApp: {
        initData: "",
        version: "8.0",
        platform: "ios",
        colorScheme: "dark",
        ready() {},
        expand() {},
        BackButton: {
          show() { this.isVisible = true; },
          hide() { this.isVisible = false; },
          onClick(callback) { window.addEventListener("telegram-back", callback); },
          offClick(callback) { window.removeEventListener("telegram-back", callback); },
        },
      },
    };
  });
}

export async function isMobileGarage(page: Page) {
  const viewport = page.locator(".app-viewport[data-platform]");
  await expect(viewport).toBeVisible();
  return await viewport.getAttribute("data-platform") === "mobile";
}

/** Settings live under More on phones and in the sidebar on wide screens. */
export async function openSettings(page: Page | FrameLocator) {
  const viewport = page.locator(".app-viewport[data-platform]");
  await expect(viewport).toBeVisible();
  if (await viewport.getAttribute("data-platform") === "mobile") {
    await page.getByRole("tab", { name: /^(Ещё|More)$/ }).click();
    await page.locator('.more-grid [data-route="profile"]').press("Enter");
  } else await page.locator(".rail-profile").press("Enter");
}

/** On phones search is in the menu that opens when the plus on the home screen is held. */
export async function openSearch(page: Page) {
  if (!await isMobileGarage(page)) {
    await page.locator(".workspace-find").click();
    return;
  }
  await page.locator("#tab-overview").click();
  await expect(page.locator(".home-dashboard .auto-head")).toBeVisible();
  await expect(page.locator(".home-settling")).toHaveCount(0);
  // An empty home replaces the plus with its own first-record buttons.
  if (await page.locator(".home-first").isVisible()) {
    const { path } = await getActiveCar(page.request);
    await expect(await page.request.post(path + "/expenses", {
      data: { date: "2026-01-01", category: "wash", amountKopecks: 65000 },
    })).toBeOK();
    await page.reload();
    await expect(page.locator(".home-settling")).toHaveCount(0);
  }
  await page.locator(".tab-plus").press("ArrowUp");
  await page.locator('.record-menu [data-source="search"]').click();
}

type Section = "data" | "subscription" | "install" | "export" | "backup" | "security" | "garage" | "family" | "invite" | "reminders" | "language" | "region" | "mcp" | "shortcuts" | "calendar" | "mail";

async function dismissGaragePicker(page: Page) {
  const picker = page.getByRole("dialog").and(page.locator(".more-garage-sheet"));
  if (!await picker.isVisible()) return false;
  await picker.getByRole("button", { name: /^(Закрыть|Close)$/ }).click();
  await expect(picker).toBeHidden();
  return true;
}

async function openMobileMore(page: Page) {
  const dismissedPicker = await dismissGaragePicker(page);
  if (!dismissedPicker && await page.locator('.mobile-profile-sheet[data-open="true"]').isVisible()) {
    await page.keyboard.press("Escape");
  }
  if (await page.locator('.app-viewport[data-route="profile"]').isVisible()) {
    await page.getByRole("button", { name: /^(Назад|Back)$/ }).click();
  }
  await page.getByRole("tab", { name: /^(Ещё|More)$/ }).click();
}

export async function openProfile(page: Page, section: Section = "security") {
  await openMobileMore(page);
  if (section === "family") {
    await page.getByRole("button", { name: /^(Семья|Family)/ }).click();
  } else if (section === "reminders") {
    await page.locator('.more-grid [data-report="reminders"]').click();
  } else if (section === "garage") {
    await page.getByRole("button", { name: /^(Мои авто|My cars)/ }).click();
    await page.getByRole("button", { name: /^(Добавление и архив машин|Add and archive cars)/ }).click();
  } else {
    await page.locator(".more-grid").getByRole("button", { name: /^(Настройки|Settings)/ }).click();
    if (section === "data") {
      const group = page.locator('.settings-group').filter({ has: page.locator('[data-report="export"]') });
      await expect(group).toBeVisible();
      return group;
    }
    await page.locator('button[data-report="' + (section === "backup" ? "export" : section) + '"]').click();
  }
  const dialog = page.getByRole("dialog").and(page.locator(".mobile-profile-sheet"));
  await expect(dialog).toBeVisible();
  return dialog;
}

export async function closeProfile(page: Page) {
  if (!await dismissGaragePicker(page) && await page.getByRole("dialog").count()) await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog")).toBeHidden();
  if (await page.locator('.app-viewport[data-route="profile"]').isVisible()) {
    await page.getByRole("button", { name: /^(Назад|Back)$/ }).click();
  }
  await page.getByRole("tab", { name: /^(Авто|Car)$/ }).click();
}

export async function openCarSettings(page: Page) {
  await openMobileMore(page);
  await page.getByRole("button", { name: /^(Мои авто|My cars)/ }).click();
  await page.getByRole("button", { name: /^(Данные автомобиля|Car details)$/ }).click();
  const dialog = page.getByRole("dialog", { name: /^(Автомобиль|Car)$/ });
  await expect(dialog).toBeVisible();
  return dialog;
}

export async function openTools(page: Page, tab: "overview" | "maintenance" | "journal" | "expenses") {
  if (tab === "journal") {
    await openJournal(page);
    return;
  }
  const routes = { overview: "garage", maintenance: "service", expenses: "expenses" };
  const viewport = page.locator(".app-viewport");
  await expect(viewport).toBeVisible();
  if (await viewport.getAttribute("data-route") !== routes[tab] || await viewport.getAttribute("data-detail")) {
    await page.locator("#tab-" + tab).click();
  }
  await expect(viewport).toHaveAttribute("data-route", routes[tab]);
}

export async function openJournal(page: Page) {
  const journal = page.locator("[data-journal-period]");
  if (!await journal.isVisible()) {
    await openTools(page, "expenses");
    await page.locator(".mobile-journal-link[data-route=journal]").first().click();
  }
  await expect(journal).toBeVisible();
}

export const openAnalytics = (page: Page) => openTools(page, "expenses");

export async function chooseCostMode(page: Page, mode: "cash" | "ownership") {
  const ownership = page.getByRole("dialog", { name: /^(Стоимость владения|Ownership cost)$/ });
  if (mode === "cash") {
    if (await ownership.isVisible()) await ownership.getByRole("button", { name: /^(Закрыть|Close)$/ }).click();
    return;
  }
  if (!await ownership.isVisible()) {
    const opener = page.getByRole("button", { name: /^(Аналитика и выписки|Analytics & statements)$/ });
    const showReport = page.locator("[data-show-report]");
    await expect(opener.or(showReport).first()).toBeVisible();
    if (!await opener.isVisible() && await showReport.isVisible()) {
      await showReport.click();
    }
    await opener.click();
    await page.getByRole("button", { name: /^(Стоимость владения|Ownership cost)/ }).click();
  }
  await expect(ownership).toBeVisible();
}

export function expenseAmount(page: Page) {
  return page.getByRole("dialog").getByRole("textbox", { name: /^(?:Сумма(?: в рублях)?|Amount(?: in rubles)?)(?: \([^)]+\)|, .*)?$/i });
}

export function expenseSave(page: Page) {
  return page.getByRole("dialog").locator('#rec-submit, .sheet-footer button[type="submit"], .sheet-nav button[type="submit"]').or(
    page.getByRole("dialog").getByRole("button", { name: /^(Сохранить|Save)$/ }));
}

export async function openExpense(page: Page) {
  await page.getByRole("tab", { name: /^(Расходы|Expenses)$/ }).click();
  await page.getByRole("button", { name: /^(Новый расход|New expense)$/ }).click();
  const form = page.getByRole("dialog", { name: /^(Новый расход|New expense)$/ });
  await expect(form).toBeVisible();
  return form;
}

export async function openCarTab(page: Page) {
  await page.getByRole("tab", { name: /^(Авто|Car)$/ }).click();
  await expect(page.getByRole("tab", { name: /^(Авто|Car)$/ })).toHaveAttribute("aria-selected", "true");
  await openVehicleView(page);
}

export async function openVehicleView(page: Page) {
  const card = page.getByRole("region", { name: /^(Карточка автомобиля|Car card)$/ });
  if (!await card.isVisible()) {
    await openTools(page, "overview");
    await page.locator(".auto-photo").click();
    await expect(card).toBeVisible();
  }
  const overview = card.getByRole("button", { name: /^(Обзор|Overview)$/ });
  if (await overview.getAttribute("aria-pressed") === "false") await overview.click();
  await expect(card).toHaveAttribute("data-garage-mode", "overview");
  return card;
}

export async function openQuickActions(page: Page) {
  await openTools(page, "overview");
  const group = page.getByRole("region", { name: /^(Быстрые действия|Quick actions)$/ });
  await expect(group).toBeVisible();
  return group;
}

export async function openServiceSection(page: Page, section: "План" | "Проблемы" | "История" | "Plan" | "Issues" | "History" = "План") {
  await openTools(page, "maintenance");
  const id = section === "Проблемы" || section === "Issues" ? "diag" : section === "История" || section === "History" ? "history" : "plan";
  const tab = page.locator("#svc-tab-" + id);
  await tab.click();
  await expect(tab).toHaveAttribute("aria-selected", "true");
}

export async function openCompactMore(page: Page) {
  const details = page.locator("#rec-details-toggle");
  await expect(details).toBeVisible();
  if (await details.getAttribute("aria-expanded") !== "true") await details.click();
  const extra = page.locator("#rec-details details.record-extra");
  if (await extra.getAttribute("open") === null) await extra.locator(":scope > summary").click();
}

export async function getActiveCar(request: APIRequestContext) {
  const response = await request.get("/api/v1/cars");
  await expect(response).toBeOK();
  const { cars }: CarsResponse = await response.json();
  const car = cars.find((option) => option.archivedAt === null);
  if (!car) throw new Error("Expected an active car");
  return { car, path: `/api/v1/cars/${car.id}` };
}

export async function withOwnerRequest<T>(baseURL: string, use: (request: APIRequestContext) => Promise<T>) {
  const request = await playwrightRequest.newContext({ baseURL });
  try {
    return await use(request);
  } finally {
    await request.dispose();
  }
}
