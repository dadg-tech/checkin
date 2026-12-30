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

const ease: [number, number, number, number] = [.22, 1, .36, 1];
type AnimateElement = typeof import("motion/mini").animate;
type MorphAnimator = (...args: Parameters<AnimateElement>) => Playback;
let animateElement: MorphAnimator | undefined;

export function setMorphAnimator(animate: typeof animateElement) {
  animateElement = animate;
}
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

interface Playback {
  finished: Promise<unknown>;
  cancel(): void;
}

function morphHandle(target: HTMLElement, animation?: Playback, restore?: () => void): SharedElementHandle {
  // Motion cancellation does not settle its finished promise. Always release the opener.
  let finish: () => void;
  const finished = new Promise<void>(resolve => { finish = resolve; });
  let settled = false;
  function settle() {
    if (settled) return;
    settled = true;
    animation?.cancel();
    restore?.();
    clearInline(target);
    finish();
  }
  if (animation) void animation.finished.then(settle, settle);
  else settle();
  return { finished, cancel: settle };
}

export function morphFromRect(
  target: HTMLElement,
  from: RectSnapshot,
  options?: MorphOptions,
): SharedElementHandle {
  if (typeof target.animate !== "function") return morphHandle(target);

  if (prefersReducedMotion()) {
    return morphHandle(target, target.animate([{ opacity: 0 }, { opacity: 1 }], {
      duration: REDUCED_FADE_MS,
      easing: "linear",
    }));
  }

  const toRect = target.getBoundingClientRect();
  const height = options?.revealHeight ?? toRect.height;
  const flip = computeFlipTransform(from, { left: toRect.left, top: toRect.top, width: toRect.width, height });
  if (!flip.valid) return morphHandle(target);

  const duration = clampTransitionDuration(options?.durationMs);
  const transform = [
    `translate(${flip.dx}px, ${flip.dy}px) scale(${flip.sx}, ${flip.sy})`,
    "translate(0px, 0px) scale(1, 1)",
  ];
  const opacity = [options?.initialOpacity ?? 0, 1];
  const borderRadius = [from.borderRadius || "0px", borderRadiusOf(target) || "0px"];
  const clipPath = height < toRect.height ? [`inset(0 0 ${toRect.height - height}px 0)`, "inset(0)"] : undefined;
  // Before the deferred Motion runtime is ready, use the same frames directly.
  if (!animateElement) {
    const frames = transform.map((value, index) => ({
      transform: value, transformOrigin: "top left", opacity: opacity[index], borderRadius: borderRadius[index],
      ...(clipPath && { clipPath: clipPath[index] }),
    }));
    return morphHandle(target, target.animate(frames, {
      duration, easing: `cubic-bezier(${ease.join(", ")})`, fill: "forwards",
    }));
  }
  const origin = target.style.transformOrigin;
  const clip = target.style.clipPath;
  target.style.transformOrigin = "top left";
  const animation = animateElement(target, {
    transform, opacity, borderRadius, ...(clipPath && { clipPath }),
  }, { duration: duration / 1000, ease });
  return morphHandle(target, animation, () => {
    target.style.transformOrigin = origin;
    if (clipPath) target.style.clipPath = clip;
  });
}
