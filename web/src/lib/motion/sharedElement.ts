import { prefersReducedMotion } from "../motion.ts";

export interface RectSnapshot {
  left: number;
  top: number;
  width: number;
  height: number;
  borderRadius: string;
  capturedAt: number;
}

export interface SharedElementHandle {
  finished: Promise<void>;
  cancel(): void;
}

export interface FlipTransform {
  dx: number;
  dy: number;
  sx: number;
  sy: number;
  valid: boolean;
}

export interface MorphOptions {
  durationMs?: number;
}

export interface LiftItem {
  from: RectSnapshot;
  to: HTMLElement;
  label: string;
  delayMs?: number;
}

export interface LiftOptions {
  durationMs?: number;
}

type RectGeometry = Pick<RectSnapshot, "left" | "top" | "width" | "height">;

const EASING = "cubic-bezier(0.22, 1, 0.36, 1)";
const ANCHOR_MAX_AGE_MS = 1500;
const REDUCED_FADE_MS = 180;
const LIFT_ATTR = "data-field-lifted";
const LIFT_CLEAR_MS = 700;

const anchors = new Map<string, RectSnapshot>();

export function clampTransitionDuration(ms?: number): number {
  if (ms === undefined || !Number.isFinite(ms)) return 280;
  return Math.min(350, Math.max(200, ms));
}

export function computeFlipTransform(from: RectGeometry, to: RectGeometry): FlipTransform {
  if (from.width <= 0 || from.height <= 0 || to.width <= 0 || to.height <= 0) {
    return { dx: 0, dy: 0, sx: 1, sy: 1, valid: false };
  }
  const dx = from.left - to.left;
  const dy = from.top - to.top;
  const sx = from.width / to.width;
  const sy = from.height / to.height;
  const tiny =
    Math.abs(dx) < 1 &&
    Math.abs(dy) < 1 &&
    Math.abs(sx - 1) < 0.01 &&
    Math.abs(sy - 1) < 0.01;
  return { dx, dy, sx, sy, valid: !tiny };
}

function borderRadiusOf(el: Element): string {
  if (typeof getComputedStyle !== "function") return "";
  return getComputedStyle(el).borderRadius ?? "";
}

export function captureAnchor(key: string, el: HTMLElement): RectSnapshot {
  const rect = el.getBoundingClientRect();
  const snapshot: RectSnapshot = {
    left: rect.left,
    top: rect.top,
    width: rect.width,
    height: rect.height,
    borderRadius: borderRadiusOf(el),
    capturedAt: Date.now(),
  };
  anchors.set(key, snapshot);
  return snapshot;
}

export function consumeAnchor(key: string, maxAgeMs = ANCHOR_MAX_AGE_MS): RectSnapshot | null {
  const snapshot = anchors.get(key);
  if (!snapshot) return null;
  anchors.delete(key);
  if (Date.now() - snapshot.capturedAt > maxAgeMs) return null;
  return snapshot;
}

export function clearAnchor(key: string): void {
  anchors.delete(key);
}

function clearInline(target: HTMLElement): void {
  target.style.transform = "";
  target.style.opacity = "";
  target.style.borderRadius = "";
}

export function morphFromRect(
  target: HTMLElement,
  from: RectSnapshot,
  options?: MorphOptions,
): SharedElementHandle {
  if (typeof target.animate !== "function") {
    clearInline(target);
    return { finished: Promise.resolve(), cancel: () => clearInline(target) };
  }

  if (prefersReducedMotion()) {
    const animation = target.animate([{ opacity: 0 }, { opacity: 1 }], {
      duration: REDUCED_FADE_MS,
      easing: "linear",
    });
    const finished = animation.finished.then(
      () => {
        if (animation.playState !== "idle") animation.cancel();
        clearInline(target);
      },
      () => undefined,
    );
    return {
      finished,
      cancel() {
        if (animation.playState !== "idle") animation.cancel();
        clearInline(target);
      },
    };
  }

  const toRect = target.getBoundingClientRect();
  const flip = computeFlipTransform(from, toRect);
  if (!flip.valid) {
    clearInline(target);
    return { finished: Promise.resolve(), cancel: () => clearInline(target) };
  }

  const duration = clampTransitionDuration(options?.durationMs);
  const frames: Keyframe[] = [
    {
      transform: `translate(${flip.dx}px, ${flip.dy}px) scale(${flip.sx}, ${flip.sy})`,
      transformOrigin: "top left",
      opacity: 0,
      borderRadius: from.borderRadius || "0px",
    },
    {
      transform: "translate(0px, 0px) scale(1, 1)",
      transformOrigin: "top left",
      opacity: 1,
      borderRadius: borderRadiusOf(target) || "0px",
    },
  ];
  const animation = target.animate(frames, { duration, easing: EASING, fill: "forwards" });
  let settled = false;
  const settle = () => {
    if (settled) return;
    settled = true;
    if (animation.playState !== "idle") animation.cancel();
    clearInline(target);
  };
  const finished = animation.finished.then(settle, () => undefined);
  return {
    finished,
    cancel() {
      settled = true;
      if (animation.playState !== "idle") animation.cancel();
      clearInline(target);
    },
  };
}

function clampLiftDuration(ms?: number): number {
  if (ms === undefined || !Number.isFinite(ms)) return 280;
  return Math.min(320, Math.max(240, ms));
}

export function flyTokensToTargets(
  items: LiftItem[],
  options?: LiftOptions,
): SharedElementHandle {
  let cancelled = false;
  const timers: ReturnType<typeof setTimeout>[] = [];
  const chips: HTMLElement[] = [];
  const animations: Animation[] = [];

  const markLifted = (to: HTMLElement) => {
    to.setAttribute(LIFT_ATTR, "true");
    const timer = setTimeout(() => {
      if (!cancelled) to.removeAttribute(LIFT_ATTR);
    }, LIFT_CLEAR_MS);
    timers.push(timer);
  };
  const clearLift = (to: HTMLElement) => {
    to.removeAttribute(LIFT_ATTR);
  };
  const cleanup = () => {
    for (const timer of timers) clearTimeout(timer);
    for (const animation of animations) {
      if (animation.playState !== "idle") animation.cancel();
    }
    for (const chip of chips) chip.remove();
    for (const item of items) clearLift(item.to);
  };

  const hasArea = (rect: RectGeometry) => rect.width > 0 && rect.height > 0;

  if (prefersReducedMotion()) {
    for (const item of items) {
      if (hasArea(item.from) && hasArea(item.to.getBoundingClientRect())) markLifted(item.to);
    }
    return {
      finished: Promise.resolve(),
      cancel() {
        if (cancelled) return;
        cancelled = true;
        cleanup();
      },
    };
  }

  const duration = clampLiftDuration(options?.durationMs);
  const container = typeof document !== "undefined" ? document.body : null;
  const pending: Promise<void>[] = [];

  for (const item of items) {
    const targetRect = item.to.getBoundingClientRect();
    if (!hasArea(item.from) || !hasArea(targetRect)) continue;
    markLifted(item.to);
    if (!container || typeof document === "undefined") continue;

    const dx =
      targetRect.left +
      targetRect.width / 2 -
      (item.from.left + item.from.width / 2);
    const dy =
      targetRect.top +
      targetRect.height / 2 -
      (item.from.top + item.from.height / 2);
    const arc = Math.min(90, Math.max(24, Math.hypot(dx, dy) * 0.22));

    const chip = document.createElement("div");
    chip.className = "shared-lift-chip";
    chip.setAttribute("aria-hidden", "true");
    chip.textContent = item.label;
    chip.style.position = "fixed";
    chip.style.left = `${item.from.left}px`;
    chip.style.top = `${item.from.top}px`;
    chip.style.width = `${item.from.width}px`;
    chip.style.height = `${item.from.height}px`;
    chip.style.borderRadius = item.from.borderRadius;
    chip.style.pointerEvents = "none";
    container.appendChild(chip);
    chips.push(chip);

    if (typeof chip.animate !== "function") {
      chip.remove();
      continue;
    }
    const frames: Keyframe[] = [
      { transform: "translate(0px, 0px) scale(1)", opacity: 1 },
      {
        transform: `translate(${dx * 0.5}px, ${dy * 0.5 - arc}px) scale(0.94)`,
        opacity: 0.92,
        offset: 0.5,
      },
      { transform: `translate(${dx}px, ${dy}px) scale(0.62)`, opacity: 0.15 },
    ];
    const animation = chip.animate(frames, {
      duration,
      delay: item.delayMs ?? 0,
      easing: EASING,
      fill: "forwards",
    });
    animations.push(animation);
    pending.push(animation.finished.then(() => undefined, () => undefined));
  }

  const finished = Promise.all(pending).then(() => {
    if (cancelled) return;
    for (const animation of animations) {
      if (animation.playState !== "idle") animation.cancel();
    }
    for (const chip of chips) chip.remove();
  });

  return {
    finished,
    cancel() {
      if (cancelled) return;
      cancelled = true;
      cleanup();
    },
  };
}
