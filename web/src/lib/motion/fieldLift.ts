import { prefersReducedMotion } from "../motion.ts";
import { t } from "../i18n.ts";
import { captureAnchor, consumeAnchor, type RectSnapshot, type SharedElementHandle } from "./sharedElement.ts";

export interface LiftItem {
  from: RectSnapshot;
  to: HTMLElement;
  label: string;
  delayMs?: number;
}

export interface LiftOptions {
  durationMs?: number;
}

export interface ReceiptLiftRequest {
  formId: string;
  applied: readonly string[];
  targetIds: Record<string, string>;
}

const RECEIPT_LIFT_LABELS: Record<string, string> = {
  amount: t("ExpenseSheet.amount"),
  date: t("ExpenseSheet.expenseDate"),
  liters: t("ExpenseSheet.volume"),
};

export interface ReceiptLiftHandle {
  cancel(): void;
}

export function scheduleReceiptLift(
  request: ReceiptLiftRequest,
  isActive: () => boolean,
  onHandle: (handle: SharedElementHandle) => void,
): ReceiptLiftHandle {
  let cancelled = false;
  let frame: number | null = null;
  let lift: SharedElementHandle | null = null;
  const source = document.getElementById(request.formId)?.querySelector<HTMLElement>("[data-receipt-source]");
  if (source) {
    const anchor = captureAnchor("expense-receipt-lift", source);
    frame = requestAnimationFrame(() => {
      frame = null;
      if (cancelled || !isActive()) return;
      const from = consumeAnchor("expense-receipt-lift") ?? anchor;
      const items: LiftItem[] = [];
      request.applied.forEach((field, index) => {
        const target = document.getElementById(request.targetIds[field] ?? "");
        if (target) items.push({ from, to: target, label: RECEIPT_LIFT_LABELS[field] ?? "", delayMs: index * 45 });
      });
      if (!items.length) return;
      lift = flyTokensToTargets(items, { durationMs: 300 });
      if (cancelled) {
        lift.cancel();
        return;
      }
      onHandle(lift);
    });
  }
  return {
    cancel() {
      cancelled = true;
      if (frame !== null) cancelAnimationFrame(frame);
      lift?.cancel();
      lift = null;
    },
  };
}

type RectGeometry = Pick<RectSnapshot, "left" | "top" | "width" | "height">;

const EASING = "cubic-bezier(0.22, 1, 0.36, 1)";
const LIFT_ATTR = "data-field-lifted";
const LIFT_CLEAR_MS = 700;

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
