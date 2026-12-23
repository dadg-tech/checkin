import { spawn, type ChildProcess } from "node:child_process";
import { once } from "node:events";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test as base, request as playwrightRequest, type APIRequestContext, type Page } from "@playwright/test";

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

export async function openProfile(page: Page) {
  await page.getByRole("button", { name: "Профиль", exact: true }).click();
  const profile = page.getByRole("dialog", { name: "Профиль", exact: true });
  await expect(profile).toBeVisible();
  return profile;
}

export async function openCarTab(page: Page) {
  await page.getByRole("tab", { name: /^(Авто|Car)$/ }).click();
  await expect(page.getByRole("tab", { name: /^(Авто|Car)$/ })).toHaveAttribute("aria-selected", "true");
}

export async function openServiceSection(page: Page, section: "План" | "Проблемы" | "История" | "Plan" | "Issues" | "History" = "План") {
  await page.getByRole("tab", { name: /^(Сервис|Service)$/ }).click();
  const group = page.getByRole("group", { name: /Разделы сервиса|Service sections/ });
  await expect(group).toBeVisible();
  if (section !== "План" && section !== "Plan") {
    await group.getByRole("button", { name: section, exact: true }).click();
  }
}

export async function openCompactMore(page: Page) {
  const more = page.getByRole("dialog", { name: /Новый расход|New expense/ }).getByRole("button", { name: /^(Ещё|More)$/ });
  if (await more.isVisible()) {
    if ((await more.getAttribute("aria-expanded")) !== "true") await more.click();
  }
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
