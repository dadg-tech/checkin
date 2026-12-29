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
  revealHeight?: number;
  initialOpacity?: number;
}

type RectGeometry = Pick<RectSnapshot, "left" | "top" | "width" | "height">;

const EASING = "cubic-bezier(0.22, 1, 0.36, 1)";
const ANCHOR_MAX_AGE_MS = 1500;
const REDUCED_FADE_MS = 180;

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
  const height = options?.revealHeight ?? toRect.height;
  const flip = computeFlipTransform(from, { left: toRect.left, top: toRect.top, width: toRect.width, height });
  if (!flip.valid) {
    clearInline(target);
    return { finished: Promise.resolve(), cancel: () => clearInline(target) };
  }

  const duration = clampTransitionDuration(options?.durationMs);
  const frames: [Keyframe, Keyframe] = [
    {
      transform: `translate(${flip.dx}px, ${flip.dy}px) scale(${flip.sx}, ${flip.sy})`,
      transformOrigin: "top left",
      opacity: options?.initialOpacity ?? 0,
      borderRadius: from.borderRadius || "0px",
    },
    {
      transform: "translate(0px, 0px) scale(1, 1)",
      transformOrigin: "top left",
      opacity: 1,
      borderRadius: borderRadiusOf(target) || "0px",
    },
  ];
  if (height < toRect.height) {
    frames[0].clipPath = `inset(0 0 ${toRect.height - height}px 0)`;
    frames[1].clipPath = "inset(0)";
  }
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

