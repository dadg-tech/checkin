import assert from "node:assert/strict";
import test from "node:test";
import {
  captureAnchor,
  clampTransitionDuration,
  clearAnchor,
  computeFlipTransform,
  consumeAnchor,
  morphFromRect,
  setMorphAnimator,
  type RectSnapshot,
} from "./sharedElement.ts";
import { flyTokensToTargets } from "./fieldLift.ts";

type Rect = { left: number; top: number; width: number; height: number };

function installGlobals(values: Record<string, unknown>): () => void {
  const previous = new Map<string, PropertyDescriptor | undefined>();
  for (const [key, value] of Object.entries(values)) {
    previous.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
    Object.defineProperty(globalThis, key, {
      value,
      configurable: true,
      writable: true,
    });
  }
  return () => {
    for (const [key, descriptor] of previous) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else Reflect.deleteProperty(globalThis, key);
    }
  };
}

function createAnimation() {
  let resolveFinished!: () => void;
  let rejectFinished!: (reason?: unknown) => void;
  const finished = new Promise<void>((resolve, reject) => {
    resolveFinished = resolve;
    rejectFinished = reject;
  });
  let state: AnimationPlayState = "running";
  let cancelCount = 0;
  const animation = {
    get playState() {
      return state;
    },
    finished,
    cancel() {
      cancelCount++;
      state = "idle";
      rejectFinished(new Error("cancelled"));
    },
  };
  return {
    animation: animation as unknown as Animation,
    finish() {
      state = "finished";
      resolveFinished();
    },
    cancelCount: () => cancelCount,
  };
}

function fakeTarget(rect: Rect) {
  const animateCalls: { frames: Keyframe[]; options?: KeyframeAnimationOptions }[] = [];
  const created: ReturnType<typeof createAnimation>[] = [];
  const style: Record<string, string> = {
    transform: "old",
    opacity: "old",
    borderRadius: "old",
  };
  const target = {
    style,
    getBoundingClientRect: () => rect,
    animate(frames: Keyframe[], options?: KeyframeAnimationOptions) {
      animateCalls.push({ frames, options });
      const animation = createAnimation();
      created.push(animation);
      return animation.animation;
    },
  };
  return { target: target as unknown as HTMLElement, style, animateCalls, created };
}

function fakeDestination(rect: Rect) {
  const attrs = new Map<string, string>();
  const el = {
    getBoundingClientRect: () => rect,
    setAttribute: (key: string, value: string) => {
      attrs.set(key, value);
    },
    removeAttribute: (key: string) => {
      attrs.delete(key);
    },
  };
  return { el: el as unknown as HTMLElement, attrs };
}

function createDocumentMock() {
  const created: {
    className: string;
    textContent: string;
    style: Record<string, string>;
    attrs: Map<string, string>;
    removed: number;
    remove(): void;
    setAttribute(key: string, value: string): void;
    animate(frames: Keyframe[], options?: KeyframeAnimationOptions): Animation;
  }[] = [];
  const appended: unknown[] = [];
  const animations: ReturnType<typeof createAnimation>[] = [];
  const animateCalls: { frames: Keyframe[]; options?: KeyframeAnimationOptions }[] = [];
  const doc = {
    body: {
      appendChild(node: unknown) {
        appended.push(node);
      },
    },
    createElement() {
      const attrs = new Map<string, string>();
      const chip = {
        className: "",
        textContent: "",
        style: {} as Record<string, string>,
        attrs,
        removed: 0,
        remove() {
          chip.removed++;
        },
        setAttribute(key: string, value: string) {
          attrs.set(key, value);
        },
        animate(frames: Keyframe[], options?: KeyframeAnimationOptions) {
          animateCalls.push({ frames, options });
          const animation = createAnimation();
          animations.push(animation);
          return animation.animation;
        },
      };
      created.push(chip);
      return chip;
    },
  };
  return { doc: doc as unknown as Document, created, appended, animations, animateCalls };
}

function installTimers() {
  const timers: { fn: () => void; ms: number; cleared: boolean }[] = [];
  const restore = installGlobals({
    setTimeout: (fn: () => void, ms?: number) => {
      const timer = { fn, ms: ms ?? 0, cleared: false };
      timers.push(timer);
      return { timer } as unknown as ReturnType<typeof setTimeout>;
    },
    clearTimeout: (handle: unknown) => {
      const timer = (handle as { timer?: { cleared: boolean } }).timer;
      if (timer) timer.cleared = true;
    },
  });
  return { timers, restore };
}

function snapshot(overrides: Partial<RectSnapshot> = {}): RectSnapshot {
  return {
    left: 10,
    top: 20,
    width: 100,
    height: 50,
    borderRadius: "8px",
    capturedAt: 1000,
    ...overrides,
  };
}

test("computeFlipTransform computes translation and scale between two rects", () => {
  const flip = computeFlipTransform(
    { left: 10, top: 20, width: 100, height: 50 },
    { left: 60, top: 40, width: 50, height: 25 },
  );
  assert.deepEqual(flip, { dx: -50, dy: -20, sx: 2, sy: 2, valid: true });
});

test("computeFlipTransform rejects non-positive dimensions", () => {
  const zeroFrom = computeFlipTransform(
    { left: 0, top: 0, width: 0, height: 50 },
    { left: 20, top: 0, width: 50, height: 50 },
  );
  assert.deepEqual(zeroFrom, { dx: 0, dy: 0, sx: 1, sy: 1, valid: false });

  const negativeTo = computeFlipTransform(
    { left: 0, top: 0, width: 50, height: 50 },
    { left: 20, top: 0, width: 50, height: -1 },
  );
  assert.equal(negativeTo.valid, false);
});

test("computeFlipTransform rejects tiny movement but accepts threshold changes", () => {
  const tiny = computeFlipTransform(
    { left: 0, top: 0, width: 100, height: 100 },
    { left: 0.4, top: 0.4, width: 100.5, height: 100 },
  );
  assert.equal(tiny.valid, false);

  const moved = computeFlipTransform(
    { left: 0, top: 0, width: 100, height: 100 },
    { left: 1, top: 0, width: 100, height: 100 },
  );
  assert.equal(moved.valid, true);

  const scaled = computeFlipTransform(
    { left: 0, top: 0, width: 100, height: 100 },
    { left: 0, top: 0, width: 102, height: 100 },
  );
  assert.equal(scaled.valid, true);
  assert.ok(Math.abs(scaled.sx - 100 / 102) < 1e-9);
});

test("clampTransitionDuration clamps to 200-350ms with a 280ms default", () => {
  assert.equal(clampTransitionDuration(), 280);
  assert.equal(clampTransitionDuration(Number.NaN), 280);
  assert.equal(clampTransitionDuration(Number.POSITIVE_INFINITY), 280);
  assert.equal(clampTransitionDuration(50), 200);
  assert.equal(clampTransitionDuration(999), 350);
  assert.equal(clampTransitionDuration(200), 200);
  assert.equal(clampTransitionDuration(350), 350);
  assert.equal(clampTransitionDuration(275), 275);
});

test("anchors capture geometry and borderRadius, then consume and delete", () => {
  const originalNow = Date.now;
  Date.now = () => 5000;
  const restore = installGlobals({
    getComputedStyle: () => ({ borderRadius: "12px" }),
  });
  try {
    const el = {
      getBoundingClientRect: () => ({ left: 11, top: 22, width: 33, height: 44 }),
    } as unknown as HTMLElement;
    const captured = captureAnchor("coffee", el);
    assert.deepEqual(captured, {
      left: 11,
      top: 22,
      width: 33,
      height: 44,
      borderRadius: "12px",
      capturedAt: 5000,
    });
    const consumed = consumeAnchor("coffee");
    assert.deepEqual(consumed, captured);
    assert.equal(consumeAnchor("coffee"), null);
  } finally {
    restore();
    Date.now = originalNow;
  }
});

test("consumeAnchor returns null for expired snapshots and deletes them", () => {
  const originalNow = Date.now;
  Date.now = () => 1000;
  try {
    const el = {
      getBoundingClientRect: () => ({ left: 0, top: 0, width: 10, height: 10 }),
    } as unknown as HTMLElement;
    captureAnchor("expired", el);
    Date.now = () => 2501;
    assert.equal(consumeAnchor("expired"), null);
    assert.equal(consumeAnchor("expired"), null);

    Date.now = () => 1000;
    captureAnchor("custom", el);
    Date.now = () => 1101;
    assert.equal(consumeAnchor("custom", 100), null);

    captureAnchor("boundary", el);
    Date.now = () => 1100;
    assert.notEqual(consumeAnchor("boundary", 100), null);
    assert.equal(consumeAnchor("missing"), null);
  } finally {
    Date.now = originalNow;
  }
});

test("clearAnchor removes a captured snapshot", () => {
  const restore = installGlobals({
    getComputedStyle: () => ({ borderRadius: "0px" }),
  });
  try {
    const el = {
      getBoundingClientRect: () => ({ left: 0, top: 0, width: 10, height: 10 }),
    } as unknown as HTMLElement;
    captureAnchor("draft", el);
    clearAnchor("draft");
    assert.equal(consumeAnchor("draft"), null);
  } finally {
    restore();
  }
});

test("morphFromRect under reduced motion fades opacity for 180ms without spatial transform", async () => {
  const restore = installGlobals({
    window: { matchMedia: () => ({ matches: true }) },
  });
  try {
    const fake = fakeTarget({ left: 60, top: 40, width: 50, height: 25 });
    const handle = morphFromRect(fake.target, snapshot());
    assert.equal(fake.animateCalls.length, 1);
    const call = fake.animateCalls[0];
    assert.deepEqual(call?.frames, [{ opacity: 0 }, { opacity: 1 }]);
    assert.equal(call?.options?.duration, 180);
    assert.equal(call?.options?.easing, "linear");
    assert.equal(call?.options?.delay, undefined);

    fake.created[0]?.finish();
    await handle.finished;
    assert.deepEqual(fake.style, { transform: "", opacity: "", borderRadius: "" });
    assert.equal(fake.created[0]?.cancelCount(), 1);
    fake.style.transform = "translateY(12px)";
    handle.cancel();
    assert.equal(fake.style.transform, "translateY(12px)");
  } finally {
    restore();
  }
});

test("morphFromRect reduced-motion cancel cancels animation and clears inline styles", async () => {
  const restore = installGlobals({
    window: { matchMedia: () => ({ matches: true }) },
  });
  try {
    const fake = fakeTarget({ left: 0, top: 0, width: 10, height: 10 });
    const handle = morphFromRect(fake.target, snapshot());
    handle.cancel();
    await handle.finished;
    assert.equal(fake.created[0]?.cancelCount(), 1);
    assert.deepEqual(fake.style, { transform: "", opacity: "", borderRadius: "" });
  } finally {
    restore();
  }
});

test("morphFromRect uses WAAPI FLIP with cubic-bezier easing and clamped duration", async () => {
  const restore = installGlobals({
    window: { matchMedia: () => ({ matches: false }) },
    getComputedStyle: () => ({ borderRadius: "16px" }),
  });
  try {
    const fake = fakeTarget({ left: 60, top: 40, width: 50, height: 25 });
    const handle = morphFromRect(fake.target, snapshot());
    assert.equal(fake.animateCalls.length, 1);
    const call = fake.animateCalls[0];
    assert.equal(call?.options?.duration, 280);
    assert.equal(call?.options?.easing, "cubic-bezier(0.22, 1, 0.36, 1)");
    assert.equal(call?.options?.fill, "forwards");
    assert.equal(call?.frames.length, 2);
    assert.match(String(call?.frames[0]?.transform), /translate\(-50px,\s*-20px\)\s*scale\(2,\s*2\)/);
    assert.equal(call?.frames[0]?.borderRadius, "8px");
    assert.equal(call?.frames[1]?.transform, "translate(0px, 0px) scale(1, 1)");
    assert.equal(call?.frames[1]?.borderRadius, "16px");

    fake.created[0]?.finish();
    await handle.finished;
    assert.deepEqual(fake.style, { transform: "", opacity: "", borderRadius: "" });

    const clamped = fakeTarget({ left: 60, top: 40, width: 50, height: 25 });
    const clampedHandle = morphFromRect(clamped.target, snapshot(), { durationMs: 10 });
    assert.equal(clamped.animateCalls[0]?.options?.duration, 200);
    clampedHandle.cancel();
    await clampedHandle.finished;

    const long = fakeTarget({ left: 60, top: 40, width: 50, height: 25 });
    const longHandle = morphFromRect(long.target, snapshot(), { durationMs: 900 });
    assert.equal(long.animateCalls[0]?.options?.duration, 350);
    longHandle.cancel();
    await longHandle.finished;
  } finally {
    restore();
  }
});

test("morphFromRect cancel stops the animation and clears inline transform/opacity/borderRadius", async () => {
  const restore = installGlobals({
    window: { matchMedia: () => ({ matches: false }) },
    getComputedStyle: () => ({ borderRadius: "16px" }),
  });
  try {
    const fake = fakeTarget({ left: 60, top: 40, width: 50, height: 25 });
    fake.style.transform = "translate(5px, 5px)";
    fake.style.opacity = "0.4";
    fake.style.borderRadius = "4px";
    const handle = morphFromRect(fake.target, snapshot(), { durationMs: 300 });
    handle.cancel();
    handle.cancel();
    await handle.finished;
    assert.equal(fake.created[0]?.cancelCount(), 1);
    assert.deepEqual(fake.style, { transform: "", opacity: "", borderRadius: "" });
  } finally {
    restore();
  }
});

test("morphFromRect skips animation for invalid flip rects", async () => {
  const restore = installGlobals({
    window: { matchMedia: () => ({ matches: false }) },
  });
  try {
    const fake = fakeTarget({ left: 10, top: 20, width: 100, height: 50 });
    const handle = morphFromRect(fake.target, snapshot());
    await handle.finished;
    assert.equal(fake.animateCalls.length, 0);
    assert.deepEqual(fake.style, { transform: "", opacity: "", borderRadius: "" });
  } finally {
    restore();
  }
});

test("flyTokensToTargets creates animated lift chips, marks destinations, and removes chips on finish", async () => {
  const timers = installTimers();
  const doc = createDocumentMock();
  const restore = installGlobals({
    window: { matchMedia: () => ({ matches: false }) },
    document: doc.doc,
  });
  try {
    const target = fakeDestination({ left: 200, top: 100, width: 80, height: 40 });
    const handle = flyTokensToTargets(
      [{ from: snapshot({ left: 0, top: 0, width: 20, height: 20 }), to: target.el, label: "Coffee", delayMs: 30 }],
      { durationMs: 999 },
    );
    assert.equal(doc.created.length, 1);
    const chip = doc.created[0];
    assert.equal(chip?.className, "shared-lift-chip");
    assert.equal(chip?.attrs.get("aria-hidden"), "true");
    assert.equal(chip?.textContent, "Coffee");
    assert.equal(chip?.style.position, "fixed");
    assert.equal(chip?.style.left, "0px");
    assert.equal(chip?.style.top, "0px");
    assert.equal(chip?.style.width, "20px");
    assert.equal(chip?.style.height, "20px");
    assert.equal(chip?.style.borderRadius, "8px");
    assert.equal(chip?.style.pointerEvents, "none");
    assert.deepEqual(doc.appended, [chip]);
    assert.equal(target.attrs.get("data-field-lifted"), "true");

    const call = doc.animateCalls[0];
    assert.equal(call?.options?.duration, 320);
    assert.equal(call?.options?.delay, 30);
    assert.equal(call?.options?.easing, "cubic-bezier(0.22, 1, 0.36, 1)");
    assert.equal(call?.frames.length, 3);
    assert.equal(call?.frames[1]?.offset, 0.5);
    assert.equal(timers.timers.length, 1);
    assert.equal(timers.timers[0]?.ms, 700);

    doc.animations[0]?.finish();
    await handle.finished;
    assert.equal(chip?.removed, 1);
    assert.equal(target.attrs.get("data-field-lifted"), "true");
    timers.timers[0]?.fn();
    assert.equal(target.attrs.has("data-field-lifted"), false);
  } finally {
    restore();
    timers.restore();
  }
});

test("flyTokensToTargets cancel removes chips, clears lift marks and timers, and cancels animations", async () => {
  const timers = installTimers();
  const doc = createDocumentMock();
  const restore = installGlobals({
    window: { matchMedia: () => ({ matches: false }) },
    document: doc.doc,
  });
  try {
    const target = fakeDestination({ left: 200, top: 100, width: 80, height: 40 });
    const handle = flyTokensToTargets([
      { from: snapshot({ left: 0, top: 0, width: 20, height: 20 }), to: target.el, label: "Mileage" },
    ]);
    handle.cancel();
    handle.cancel();
    await handle.finished;
    assert.equal(doc.created[0]?.removed, 1);
    assert.equal(target.attrs.has("data-field-lifted"), false);
    assert.equal(timers.timers[0]?.cleared, true);
    assert.equal(doc.animations[0]?.cancelCount(), 1);
  } finally {
    restore();
    timers.restore();
  }
});

test("flyTokensToTargets skips items with zero-area source or target rects", async () => {
  const timers = installTimers();
  const doc = createDocumentMock();
  const restore = installGlobals({
    window: { matchMedia: () => ({ matches: false }) },
    document: doc.doc,
  });
  try {
    const collapsedTarget = fakeDestination({ left: 0, top: 0, width: 0, height: 40 });
    const collapsedSource = fakeDestination({ left: 200, top: 100, width: 80, height: 40 });
    const visibleTarget = fakeDestination({ left: 200, top: 100, width: 80, height: 40 });
    const handle = flyTokensToTargets([
      { from: snapshot({ left: 0, top: 0, width: 20, height: 20 }), to: collapsedTarget.el, label: "Hidden" },
      { from: snapshot({ left: 0, top: 0, width: 0, height: 20 }), to: collapsedSource.el, label: "ZeroSource" },
      { from: snapshot({ left: 0, top: 0, width: 20, height: 20 }), to: visibleTarget.el, label: "Visible" },
    ]);
    assert.equal(doc.created.length, 1);
    assert.equal(doc.created[0]?.textContent, "Visible");
    assert.equal(collapsedTarget.attrs.has("data-field-lifted"), false);
    assert.equal(collapsedSource.attrs.has("data-field-lifted"), false);
    assert.equal(visibleTarget.attrs.get("data-field-lifted"), "true");
    assert.equal(timers.timers.length, 1);
    doc.animations[0]?.finish();
    await handle.finished;
    assert.equal(visibleTarget.attrs.get("data-field-lifted"), "true");
  } finally {
    restore();
    timers.restore();
  }
});

test("flyTokensToTargets under reduced motion skips chips and only pulses destination marks", async () => {
  const timers = installTimers();
  const doc = createDocumentMock();
  const restore = installGlobals({
    window: { matchMedia: () => ({ matches: true }) },
    document: doc.doc,
  });
  try {
    const target = fakeDestination({ left: 200, top: 100, width: 80, height: 40 });
    const handle = flyTokensToTargets([
      { from: snapshot(), to: target.el, label: "Date" },
    ]);
    await handle.finished;
    assert.equal(doc.created.length, 0);
    assert.equal(doc.animateCalls.length, 0);
    assert.equal(target.attrs.get("data-field-lifted"), "true");
    assert.equal(timers.timers.length, 1);
    assert.equal(timers.timers[0]?.ms, 700);
    timers.timers[0]?.fn();
    assert.equal(target.attrs.has("data-field-lifted"), false);
  } finally {
    restore();
    timers.restore();
  }
});

for (const cancel of [true, false]) {
  test(`Motion morph restores the clipping region on ${cancel ? "interruption" : "completion"}`, async () => {
    const restore = installGlobals({
      window: { matchMedia: () => ({ matches: false }) },
      getComputedStyle: () => ({ borderRadius: "16px" }),
    });
    const fake = fakeTarget({ left: 60, top: 40, width: 50, height: 100 });
    fake.style.transformOrigin = "center";
    fake.style.clipPath = "inset(2px)";
    let stops = 0;
    setMorphAnimator((target, frames, options) => {
      assert.equal(target, fake.target);
      assert.equal(options?.duration, .28);
      assert.deepEqual(frames.clipPath, ["inset(0 0 75px 0)", "inset(0)"]);
      fake.style.clipPath = "inset(0)";
      return {
        finished: cancel ? new Promise(() => {}) : Promise.resolve(),
        cancel: () => { stops++; },
      };
    });
    try {
      const handle = morphFromRect(fake.target, snapshot(), { revealHeight: 25 });
      if (cancel) handle.cancel();
      await handle.finished;
      handle.cancel();
      assert.equal(stops, 1);
      assert.equal(fake.style.transformOrigin, "center");
      assert.equal(fake.style.clipPath, "inset(2px)");
      assert.equal(fake.style.transform, "");
      assert.equal(fake.animateCalls.length, 0);
    } finally {
      setMorphAnimator(undefined);
      restore();
    }
  });
}
