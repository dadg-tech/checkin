// Run from web/ against a production build. No real accounts or external API calls.
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { once } from "node:events";
import { mkdirSync, writeFileSync } from "node:fs";
import { createServer, request } from "node:http";
import { gzipSync } from "node:zlib";
import { chromium } from "@playwright/test";
import globalSetup from "./global-setup.ts";
import { withGarageServer } from "./garage.ts";

const runs = Number(process.env.RUNS ?? (process.env.SHOTS || process.env.TRACE ? 1 : 8));
assert(Number.isInteger(runs) && runs > 0);
const out = process.env.OUT ?? "test-results/performance";
const port = Number(process.env.CHECKIN_E2E_BASE_PORT ?? 18390);
const origin = `http://127.0.0.1:${port + 1}/`;
const telegramId = 987654321;
const results = [];
const sharedLink = process.env.COLD_CDP === "1";
mkdirSync(out, { recursive: true });

// Include requests made by the worker, which page CDP throttling misses.
// Fixed RTT plus transfer time per response. Only static text is compressed.
function proxy() {
  return createServer((req, res) => {
    if (!req.url?.startsWith("/") || req.url.startsWith("//")) {
      res.writeHead(400).end();
      return;
    }
    const upstream = request({
      hostname: "127.0.0.1", port, path: req.url, method: req.method, headers: req.headers,
    }, async (response) => {
      const chunks = [];
      for await (const chunk of response) chunks.push(chunk);
      let data = Buffer.concat(chunks);
      const headers = response.headers;
      if (!req.url.startsWith("/api/") && data.length > 512 && /javascript|text|svg/.test(headers["content-type"])) {
        data = gzipSync(data);
        headers["content-encoding"] = "gzip";
      }
      delete headers["transfer-encoding"];
      headers["content-length"] = String(data.length);
      setTimeout(() => {
        res.writeHead(response.statusCode, headers);
        res.end(data);
      }, 50 + (sharedLink ? 0 : data.length / 625));
    });
    upstream.on("error", () => res.destroy());
    req.pipe(upstream);
  });
}

function signedLaunch() {
  const params = new URLSearchParams({
    auth_date: String(Math.floor(Date.now() / 1000)),
    query_id: crypto.randomUUID(),
    user: JSON.stringify({ id: telegramId, first_name: "Test" }),
  });
  const key = createHmac("sha256", "WebAppData").update("123:local-test").digest();
  const payload = [...params].map(pair => pair.join("=")).join("\n");
  params.set("hash", createHmac("sha256", key).update(payload).digest("hex"));
  return "#tgWebAppPlatform=ios&tgWebAppData=" + encodeURIComponent(params.toString());
}

async function seed(api, baseURL) {
  async function json(response) {
    assert(response.ok(), await response.text());
    return response.status() === 204 ? null : response.json();
  }
  await json(await api.post(baseURL + "/api/v1/auth/dev-login", { data: { telegramId } }));
  const { cars } = await json(await api.get(baseURL + "/api/v1/cars"));
  const car = "/api/v1/cars/" + cars[0].id;
  await json(await api.put(baseURL + car + "/onboarding", { data: { name: "BMW 320Li", odometerKm: 65000 } }));
  for (let i = 0; i < 24; i++) {
    await json(await api.post(baseURL + car + "/expenses", {
      data: { category: i % 2 ? "wash" : "fuel", amountKopecks: 100000 + i * 100 },
    }));
  }
  return car;
}

function observe({ mode, theme }) {
  if (mode === "pwa" && !matchMedia("(display-mode: standalone)").matches) {
    Object.defineProperty(navigator, "standalone", { value: true });
  }
  if (theme) localStorage.setItem("checkin_theme_pref", theme);
  const marks = window.marks = { frames: [], events: [] };
  new PerformanceObserver(list => {
    for (const entry of list.getEntries()) marks.lcp = entry.startTime;
  }).observe({ type: "largest-contentful-paint", buffered: true });
  new PerformanceObserver(list => {
    for (const e of list.getEntries()) {
      if (e.interactionId) marks.events.push([e.name, e.startTime, e.processingStart - e.startTime, e.duration]);
    }
  }).observe({ type: "event", durationThreshold: 16, buffered: true });
  addEventListener("pointerdown", e => {
    if (e.target.closest("#tab-expenses")) marks.expenses = e.timeStamp;
    if (e.target.closest(".mobile-journal-link")) marks.tab = e.timeStamp;
    if (e.target.closest(".tab-plus")) marks.tap = e.timeStamp;
    if (e.target.closest("#rec-submit")) marks.save = e.timeStamp;
  }, true);
  function visible(el) {
    if (!el || el.disabled || !el.checkVisibility({ opacityProperty: true })) return false;
    const box = el.getBoundingClientRect();
    return box.top >= 0 && box.bottom <= innerHeight && el.contains(document.elementFromPoint(
      box.left + box.width / 2, box.top + box.height / 2,
    ));
  }
  function tick(time) {
    marks.frames.push(time);
    if (!marks.ready && visible(document.querySelector("#tab-expenses"))) {
      marks.ready = performance.now();
    }
    if (marks.tap && !marks.form) {
      const input = document.querySelector("#rec-amount");
      if (visible(input) && !input.readOnly) marks.form = performance.now() - marks.tap;
    }
    if (marks.save && !marks.journal) {
      if (!marks.recent && document.querySelector(".toast-pill .saved-check")) marks.recent = performance.now();
      const row = document.querySelector("[data-journal-list] .op-row");
      if (visible(row) && row.textContent.replace(/\s/g, "").includes("1234₽")) marks.journal = performance.now();
    }
    requestAnimationFrame(tick);
  }
  requestAnimationFrame(tick);
}

async function measure(context, mode, state, car, baseURL, run) {
  let page;
  if (mode === "pwa") {
    const cdp = await context.newCDPSession(context.pages()[0]);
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
  const trace = [];
  if (process.env.TRACE) {
    session.on("Tracing.dataCollected", ({ value }) => trace.push(...value));
    await session.send("Tracing.start", { categories: "devtools.timeline,blink.user_timing,loading,v8" });
  }
  const launch = mode === "telegram" ? signedLaunch() : "";
  const signed = launch && page.waitForResponse(r => r.url().endsWith("/auth/telegram/miniapp"));
  const shot = async name => {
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
    const expense = await response.json();
    assert.equal(expense.amountKopecks, 123400);
    await page.waitForFunction(() => window.marks.recent);
    const point = await page.waitForFunction(() => {
      const tab = document.querySelector(".mobile-journal-link");
      const rect = tab.getBoundingClientRect();
      const x = rect.left + rect.width / 2;
      const y = rect.top + rect.height / 2;
      if (tab.contains(document.elementFromPoint(x, y))) return { x, y };
    });
    const { x, y } = await point.jsonValue();
    await page.touchscreen.tap(x, y);
    await page.waitForFunction(() => window.marks.journal);
    await page.waitForTimeout(350);
    await shot("journal");
    assert((await context.request.delete(baseURL + car + "/expenses/" + expense.id)).ok());
    if (process.env.TRACE) {
      const finished = once(session, "Tracing.tracingComplete");
      await session.send("Tracing.end");
      await finished;
      writeFileSync(`${out}/${mode}-${state}.json.gz`, gzipSync(JSON.stringify({ traceEvents: trace })));
    }
    if (process.env.SHOTS || process.env.TRACE) return;
    const sample = await page.evaluate(() => {
      const { frames, events, ready, form, lcp, recent, journal, save, tap } = window.marks;
      const resources = performance.getEntriesByType("resource");
      const end = resources.find(r => r.name.endsWith("/expenses") && r.startTime >= save)?.responseEnd;
      const gaps = frames.slice(1).map((t, i) => t - frames[i]);
      const start = window.marks.expenses;
      const tabGaps = gaps.filter((_, i) => frames[i + 1] > start && frames[i] < start + 350);
      if (!tabGaps.length) throw new Error("Missing expenses tab frames");
      return {
        fcp: performance.getEntriesByName("first-contentful-paint")[0].startTime, ready, lcp, form,
        recent: recent - end, journal: journal - end,
        interaction: Math.max(0, ...events.map(e => e[3])),
        frameP95: [...gaps].sort((a,b) => a-b)[Math.ceil(gaps.length * .95) - 1],
        slowFrames: gaps.filter(gap => gap > 25).length, frames: frames.length,
        tabSlowFrames: tabGaps.filter(gap => gap > 25).length, tabGaps,
        events, tap, save, end, gaps, tab: journal - window.marks.tab,
        resources: resources.map(r => [new URL(r.name).pathname, r.startTime, r.responseEnd, r.encodedBodySize]),
      };
    });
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
    const { resources, events, gaps, tabGaps, ...summary } = results.at(-1);
    console.log(JSON.stringify(summary, (_, v) => typeof v === "number" ? Math.round(v) : v));
    writeFileSync(out + "/samples.json", JSON.stringify(results));
  } catch (error) {
    console.error(await page.locator("body").innerText().then(text => text.slice(0, 900)));
    throw error;
  } finally {
    await page.close();
  }
}

function verifyGarageReads(sample, car, mode) {
  const initial = sample.resources.filter(([, start]) => start < sample.tap);
  const reads = initial.filter(([path]) => path.startsWith("/api/v1/cars/"));
  for (const path of [car, car + "/summary"]) {
    assert.equal(reads.filter(([url]) => url === path).length, 1, "Expected one initial request for " + path);
  }
  assert(reads.every(([path]) => path === car || path.startsWith(car + "/")), "Unexpected car");
  if (mode === "telegram") {
    const login = initial.find(([path]) => path.endsWith("/auth/telegram/miniapp"));
    assert(login && reads.every(([, start]) => start >= login[2]), "Garage read before signed login");
  }
}

globalSetup();
for (let run = 1; run <= runs; run++) {
  for (const mode of (process.env.MODES ?? "browser,pwa,telegram").split(",")) {
    await withGarageServer(port, "performance", async ({ baseURL }) => {
      const server = proxy().listen(port + 1, "127.0.0.1");
      const context = await chromium.launchPersistentContext("", {
        channel: "chromium", headless: true, isMobile: true, hasTouch: true, timezoneId: "UTC",
        reducedMotion: process.env.REDUCE ? "reduce" : "no-preference",
        viewport: { width: 390, height: 844 }, deviceScaleFactor: 2,
        args: ["--host-resolver-rules=MAP telegram.org ~NOTFOUND"],
      });
      try {
        const cdp = await context.newCDPSession(context.pages()[0]);
        if (mode === "pwa") {
          await cdp.send("PWA.install", { manifestId: origin, installUrlOrBundleUrl: origin });
          await cdp.send("Storage.clearDataForOrigin", { origin, storageTypes: "all" });
          await cdp.send("Network.clearBrowserCache");
        }
        const car = await seed(context.request, baseURL);
        if (mode === "telegram") await context.clearCookies();
        const states = sharedLink || process.env.SHOTS || process.env.TRACE ? ["cold"] : ["cold", "warm"];
        for (const state of states) await measure(context, mode, state, car, baseURL, run);
        if (mode === "pwa") await cdp.send("PWA.uninstall", { manifestId: origin });
      } finally {
        await context.close();
        server.close();
        server.closeAllConnections();
      }
    });
  }
}
