import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { gzipSync } from "node:zlib";
import { chromium, type APIRequestContext, type APIResponse, type BrowserContext, type Page } from "@playwright/test";
import globalSetup from "../global-setup.ts";
import { withGarageServer } from "../garage.ts";
import { collectSample, observe, verifyGarageReads, type Mode, type SampleResult, type State } from "./metrics.ts";
import { createPerformanceProxy } from "./proxy.ts";

const TELEGRAM_ID = 987654321;

export type PerformanceOptions = {
  runs: number;
  out: string;
  port: number;
  origin: string;
  sharedLink: boolean;
};

type MeasureOptions = {
  out: string;
  origin: string;
  sharedLink: boolean;
  results: SampleResult[];
};

function signedLaunch(): string {
  const params = new URLSearchParams({
    auth_date: String(Math.floor(Date.now() / 1000)),
    query_id: crypto.randomUUID(),
    user: JSON.stringify({ id: TELEGRAM_ID, first_name: "Test" }),
  });
  const key = createHmac("sha256", "WebAppData").update("123:local-test").digest();
  const payload = [...params].map(pair => pair.join("=")).join("\n");
  params.set("hash", createHmac("sha256", key).update(payload).digest("hex"));
  return "#tgWebAppPlatform=ios&tgWebAppData=" + encodeURIComponent(params.toString());
}

async function json<T>(response: APIResponse): Promise<T | null> {
  assert(response.ok(), await response.text());
  return response.status() === 204 ? null : (await response.json()) as T;
}

async function seed(api: APIRequestContext, baseURL: string): Promise<string> {
  await json<null>(await api.post(baseURL + "/api/v1/auth/dev-login", { data: { telegramId: TELEGRAM_ID } }));
  const { cars } = (await json<{ cars: { id: string }[] }>(await api.get(baseURL + "/api/v1/cars")))!;
  const car = "/api/v1/cars/" + cars[0]!.id;
  await json<null>(await api.put(baseURL + car + "/onboarding", { data: { name: "BMW 320Li", odometerKm: 65000 } }));
  for (let i = 0; i < 24; i++) {
    await json<null>(await api.post(baseURL + car + "/expenses", {
      data: { category: i % 2 ? "wash" : "fuel", amountKopecks: 100000 + i * 100 },
    }));
  }
  return car;
}

async function measure(
  context: BrowserContext,
  mode: Mode,
  state: State,
  car: string,
  baseURL: string,
  run: number,
  options: MeasureOptions,
): Promise<void> {
  const { out, origin, sharedLink, results } = options;
  let page: Page;
  if (mode === "pwa") {
    const cdp = await context.newCDPSession(context.pages()[0]!);
    const opened = context.waitForEvent("page");
    await cdp.send("PWA.launch", { manifestId: origin, url: origin + "favicon.svg" });
    page = await opened;
    await page.waitForLoadState();
  } else page = await context.newPage();
  page.setDefaultTimeout(12000);
  const session = await context.newCDPSession(page);
  await session.send("Emulation.setCPUThrottlingRate", { rate: 3 });
  // Cross-check chunk waterfalls with a single bandwidth limit for the page.
  // This does not shape worker traffic, so only compare cold navigations.
  if (sharedLink) {
    await session.send("Network.enable");
    await session.send("Network.emulateNetworkConditions", {
      offline: false, latency: 0, downloadThroughput: 625000, uploadThroughput: 625000,
    });
  }
  await page.addInitScript(observe, { mode, theme: process.env.THEME });
  const trace: unknown[] = [];
  if (process.env.TRACE) {
    session.on("Tracing.dataCollected", ({ value }: { value: unknown[] }) => {
      trace.push(...value);
    });
    await session.send("Tracing.start", { categories: "devtools.timeline,blink.user_timing,loading,v8" });
  }
  const launch = mode === "telegram" ? signedLaunch() : "";
  const signed = launch ? page.waitForResponse(r => r.url().endsWith("/auth/telegram/miniapp")) : null;
  const shot = async (name: string) => {
    if (process.env.SHOTS) await page.screenshot({ path: `${out}/${mode}-${state}-${name}.png` });
  };
  try {
    await page.goto(origin + launch);
    if (signed) assert.equal((await signed).status(), 200);
    await page.waitForFunction(() => window.marks.ready);
    await page.waitForTimeout(450);
    await shot("garage");
    await page.locator("#tab-expenses").tap();
    await page.locator(".mobile-month-total").waitFor();
    // Keep the tab transition sample independent of the amount sheet.
    await page.waitForTimeout(350);
    await page.locator(".tab-plus").tap();
    await page.waitForFunction(() => window.marks.form);
    await page.waitForTimeout(350);
    await shot("form");
    await page.locator("#rec-amount").fill("1234");
    const saved = page.waitForResponse(r => r.url().endsWith(car + "/expenses") && r.request().method() === "POST");
    await page.locator("#rec-submit").tap();
    const response = await saved;
    assert(response.ok());
    const expense = (await response.json()) as { id: string; amountKopecks: number };
    assert.equal(expense.amountKopecks, 123400);
    await page.waitForFunction(() => window.marks.recent);
    const point = await page.waitForFunction(() => {
      const tab = document.querySelector(".mobile-journal-link");
      if (!(tab instanceof HTMLElement)) return;
      const rect = tab.getBoundingClientRect();
      const x = rect.left + rect.width / 2;
      const y = rect.top + rect.height / 2;
      if (tab.contains(document.elementFromPoint(x, y))) return { x, y };
    });
    const { x, y } = (await point.jsonValue()) as { x: number; y: number };
    await page.touchscreen.tap(x, y);
    await page.waitForFunction(() => window.marks.journal);
    await page.waitForTimeout(350);
    await shot("journal");
    assert((await context.request.delete(baseURL + car + "/expenses/" + expense.id)).ok());
    if (process.env.TRACE) {
      const finished = new Promise<void>(resolve => session.once("Tracing.tracingComplete", () => resolve()));
      await session.send("Tracing.end");
      await finished;
      writeFileSync(`${out}/${mode}-${state}.json.gz`, gzipSync(JSON.stringify({ traceEvents: trace })));
    }
    if (process.env.SHOTS || process.env.TRACE) return;
    const sample = await collectSample(page);
    if (car) {
      assert(sample.journal > 0 && sample.recent >= 0 && sample.form > 0);
      verifyGarageReads(sample, car, mode);
    }
    if (state === "cold" && !sharedLink) {
      // Upper bound: control may already have passed during the interaction.
      await page.waitForFunction(() => Boolean(navigator.serviceWorker.controller), null, { timeout: 30000 });
      sample.controlled = await page.evaluate(() => performance.now());
    }
    results.push({ run, mode, state, ...sample });
    const { resources, events, gaps, tabGaps, ...summary } = results.at(-1)!;
    console.log(JSON.stringify(summary, (_key: string, value: unknown) => typeof value === "number" ? Math.round(value) : value));
    writeFileSync(out + "/samples.json", JSON.stringify(results));
  } catch (error) {
    console.error(await page.locator("body").innerText().then(text => text.slice(0, 900)));
    throw error;
  } finally {
    await page.close();
  }
}

export async function runPerformance(options: PerformanceOptions): Promise<void> {
  const { runs, out, port, origin, sharedLink } = options;
  const results: SampleResult[] = [];
  const measurement: MeasureOptions = { out, origin, sharedLink, results };
  mkdirSync(out, { recursive: true });
  globalSetup();
  for (let run = 1; run <= runs; run++) {
    for (const modeName of (process.env.MODES ?? "browser,pwa,telegram").split(",")) {
      const mode = modeName as Mode;
      await withGarageServer(port, "performance", async ({ baseURL }) => {
        const server = createPerformanceProxy({ upstreamPort: port, sharedLink }).listen(port + 1, "127.0.0.1");
        const context = await chromium.launchPersistentContext("", {
          channel: "chromium", headless: true, isMobile: true, hasTouch: true, timezoneId: "UTC",
          reducedMotion: process.env.REDUCE ? "reduce" : "no-preference",
          viewport: { width: 390, height: 844 }, deviceScaleFactor: 2,
          args: ["--host-resolver-rules=MAP telegram.org ~NOTFOUND"],
        });
        try {
          const cdp = await context.newCDPSession(context.pages()[0]!);
          if (mode === "pwa") {
            await cdp.send("PWA.install", { manifestId: origin, installUrlOrBundleUrl: origin });
            await cdp.send("Storage.clearDataForOrigin", { origin, storageTypes: "all" });
            await cdp.send("Network.clearBrowserCache");
          }
          const car = await seed(context.request, baseURL);
          if (mode === "telegram") await context.clearCookies();
          const states: State[] = sharedLink || process.env.SHOTS || process.env.TRACE ? ["cold"] : ["cold", "warm"];
          for (const state of states) await measure(context, mode, state, car, baseURL, run, measurement);
          if (mode === "pwa") await cdp.send("PWA.uninstall", { manifestId: origin });
        } finally {
          await context.close();
          server.close();
          server.closeAllConnections();
        }
      });
    }
  }
}
