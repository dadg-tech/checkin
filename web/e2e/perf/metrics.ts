import assert from "node:assert/strict";
import type { Page } from "@playwright/test";

export type Mode = "browser" | "pwa" | "telegram";
export type State = "cold" | "warm";
export type ResourceTuple = [path: string, start: number, end: number, size: number];
type EventTuple = [name: string, start: number, processingStart: number, duration: number];

export type Marks = {
  frames: number[];
  events: EventTuple[];
  expenses?: number;
  tab?: number;
  tap?: number;
  save?: number;
  ready?: number;
  form?: number;
  journal?: number;
  recent?: number;
  lcp?: number;
};

declare global {
  interface Window {
    marks: Marks;
  }
}

export type Sample = {
  fcp: number;
  ready: number;
  lcp: number;
  form: number;
  recent: number;
  journal: number;
  interaction: number;
  frameP95: number;
  slowFrames: number;
  frames: number;
  tabSlowFrames: number;
  tabGaps: number[];
  events: EventTuple[];
  tap: number;
  save: number;
  end: number;
  gaps: number[];
  tab: number;
  resources: ResourceTuple[];
  controlled?: number;
};

export type SampleResult = Sample & {
  run: number;
  mode: Mode;
  state: State;
};

export function observe({ mode, theme }: { mode: string; theme: string | undefined }): void {
  if (mode === "pwa" && !matchMedia("(display-mode: standalone)").matches) {
    Object.defineProperty(navigator, "standalone", { value: true });
  }
  if (theme) localStorage.setItem("checkin_theme_pref", theme);
  window.marks = { frames: [], events: [] };
  const marks = window.marks;
  new PerformanceObserver(list => {
    for (const entry of list.getEntries()) marks.lcp = entry.startTime;
  }).observe({ type: "largest-contentful-paint", buffered: true });
  new PerformanceObserver(list => {
    for (const e of list.getEntries() as PerformanceEventTiming[]) {
      if (e.interactionId) marks.events.push([e.name, e.startTime, e.processingStart - e.startTime, e.duration]);
    }
  }).observe({ type: "event", durationThreshold: 16, buffered: true } as PerformanceObserverInit);
  addEventListener("pointerdown", e => {
    const target = e.target;
    if (!(target instanceof Element)) return;
    if (target.closest("#tab-expenses")) marks.expenses = e.timeStamp;
    if (target.closest(".mobile-journal-link")) marks.tab = e.timeStamp;
    if (target.closest(".tab-plus")) marks.tap = e.timeStamp;
    if (target.closest("#rec-submit")) marks.save = e.timeStamp;
  }, true);
  function visible(el: Element | null): boolean {
    if (!(el instanceof HTMLElement) || (el as HTMLElement & { disabled?: boolean }).disabled || !el.checkVisibility({ opacityProperty: true })) return false;
    const box = el.getBoundingClientRect();
    return box.top >= 0 && box.bottom <= innerHeight && el.contains(document.elementFromPoint(
      box.left + box.width / 2, box.top + box.height / 2,
    ));
  }
  function tick(time: number) {
    marks.frames.push(time);
    if (!marks.ready && visible(document.querySelector("#tab-expenses"))) {
      marks.ready = performance.now();
    }
    if (marks.tap && !marks.form) {
      const input = document.querySelector<HTMLInputElement>("#rec-amount");
      if (input && visible(input) && !input.readOnly) marks.form = performance.now() - marks.tap;
    }
    if (marks.save && !marks.journal) {
      if (!marks.recent && document.querySelector(".toast-pill .saved-check")) marks.recent = performance.now();
      const row = document.querySelector<HTMLElement>("[data-journal-list] .op-row");
      if (row && visible(row) && row.textContent!.replace(/\s/g, "").includes("1234₽")) marks.journal = performance.now();
    }
    requestAnimationFrame(tick);
  }
  requestAnimationFrame(tick);
}

export async function collectSample(page: Page): Promise<Sample> {
  return page.evaluate((): Sample => {
    const { frames, events, ready, form, lcp, recent, journal, save, tap } = window.marks;
    const resources = performance.getEntriesByType("resource") as PerformanceResourceTiming[];
    const end = resources.find(r => r.name.endsWith("/expenses") && r.startTime >= save!)?.responseEnd;
    const gaps = frames.slice(1).map((t, i) => t - frames[i]!);
    const start = window.marks.expenses!;
    const tabGaps = gaps.filter((_, i) => frames[i + 1]! > start && frames[i]! < start + 350);
    if (!tabGaps.length) throw new Error("Missing expenses tab frames");
    return {
      fcp: performance.getEntriesByName("first-contentful-paint")[0]!.startTime, ready: ready!, lcp: lcp!, form: form!,
      recent: recent! - end!, journal: journal! - end!,
      interaction: Math.max(0, ...events.map(e => e[3])),
      frameP95: [...gaps].sort((a, b) => a - b)[Math.ceil(gaps.length * 0.95) - 1]!,
      slowFrames: gaps.filter(gap => gap > 25).length, frames: frames.length,
      tabSlowFrames: tabGaps.filter(gap => gap > 25).length, tabGaps,
      events, tap: tap!, save: save!, end: end!, gaps, tab: journal! - window.marks.tab!,
      resources: resources.map((r): ResourceTuple => [new URL(r.name).pathname, r.startTime, r.responseEnd, r.encodedBodySize]),
    };
  });
}

export function verifyGarageReads(sample: Sample, car: string, mode: Mode): void {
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
