import { useDrag } from "@use-gesture/react";
import { useEffect, useRef, type MouseEvent, type PointerEvent as ReactPointerEvent } from "react";
import { resistance, shouldCommit, trackMotion } from "../lib/gesture.ts";
import { prefersReducedMotion } from "../lib/motion.ts";
import { useMotion } from "../lib/motion/MotionProvider.tsx";
import { spring } from "../lib/motion/presets.ts";

const dragScale = .55;
const dragLimit = 58;

function clearShift(node: HTMLElement) {
  node.removeAttribute("data-dragging");
  node.style.removeProperty("--swipe-shift");
}

export function useHorizontalSwipe(enabled: boolean, select: (step: number) => void | false, touchOnly = false, mode: "page" | "back" | "row" = "page") {
  const motion = useMotion();
  const returning = useRef<(() => void) | null>(null);
  useEffect(() => () => returning.current?.(), []);
  const backGesture = mode === "back";
  const start = useRef<{ node: HTMLElement; motion: ReturnType<typeof trackMotion>; locked: boolean; shift: number } | null>(null);
  const suppressClick = useRef(false);

  function release(velocity = 0) {
    const drag = start.current;
    if (!drag) return;
    start.current = null;
    const { node } = drag;
    if (!drag.shift || !motion || prefersReducedMotion()) {
      clearShift(node);
      return;
    }
    // Convert pointer velocity to the resisted displacement shown on screen.
    const gain = backGesture || mode === "row" ? 1 : dragScale * (1 - Math.abs(drag.shift) / dragLimit) ** 2;
    const animation = motion.animate(drag.shift, 0, {
      ...spring.sheet,
      velocity: velocity * gain * 1000,
      onUpdate: value => node.style.setProperty("--swipe-shift", value + "px"),
      onComplete: () => {
        clearShift(node);
        returning.current = null;
      },
    });
    returning.current = () => {
      animation.stop();
      clearShift(node);
      returning.current = null;
    };
  }

  const bind = useDrag<PointerEvent>(({ first, last, event, movement: [dx, dy] }) => {
    const drag = start.current;
    if (!drag || first) return;
    if (last) {
      const threshold = backGesture ? Math.min(110, window.innerWidth * .25) : 56;
      const velocity = drag.motion.release(event.timeStamp);
      const commit = event.type === "pointerup" && enabled && drag.locked
        && shouldCommit(backGesture ? dx : Math.abs(dx), velocity * Math.sign(dx), threshold)
        && Math.abs(dx) > Math.abs(dy) * 1.5;
      if (commit && select(dx < 0 ? 1 : -1) !== false) {
        start.current = null;
        clearShift(drag.node);
      } else release(velocity);
      return;
    }
    drag.motion.move(event.clientX, event.timeStamp);
    if (!drag.locked) {
      if (Math.hypot(dx, dy) < 8) return;
      suppressClick.current = true;
      if ((backGesture && dx < 0) || Math.abs(dx) < Math.abs(dy) * 1.5) { release(); return; }
      drag.locked = true;
      if (event.isTrusted) drag.node.setPointerCapture(event.pointerId);
      drag.node.setAttribute("data-dragging", "");
    }
    drag.shift = backGesture ? Math.max(0, dx) : mode === "row" ? dx : resistance(dx * dragScale, dragLimit);
    drag.node.style.setProperty("--swipe-shift", drag.shift + "px");
  }, { pointer: { capture: false, keys: false } });
  const events = bind();

  return {
    "data-swipe": enabled && !backGesture || undefined,
    "data-back-gesture": enabled && backGesture || undefined,
    onPointerDown(event: ReactPointerEvent<HTMLElement>) {
      returning.current?.();
      if (!event.isPrimary) {
        start.current = null;
        clearShift(event.currentTarget);
        return;
      }
      suppressClick.current = false;
      if (!enabled || (touchOnly && event.pointerType !== "touch")) return;
      const target = event.target;
      if (!(target instanceof Element) || (!backGesture && target.closest("[data-swipe]") !== event.currentTarget) ||
        target.closest("input, textarea, select:not([data-swipeable]), [contenteditable], [role=slider], .ask-form")) return;
      if (!backGesture && event.clientX <= 42 && target.closest("[data-back-gesture]")) return;
      if (event.button !== 0 || (window.visualViewport?.scale ?? 1) > 1 || (backGesture ? event.clientX > 42 : event.clientX < 24) || event.clientX > window.innerWidth - 24) return;
      start.current = { node: event.currentTarget, motion: trackMotion(event.clientX, event.timeStamp), locked: false, shift: 0 };
      events.onPointerDown?.(event);
    },
    onPointerLeave() {
      if (start.current && !start.current.locked) release();
    },
    onLostPointerCapture(event: ReactPointerEvent<HTMLElement>) {
      if (event.target === event.currentTarget) release();
    },
    onClickCapture(event: MouseEvent<HTMLElement>) {
      if (!suppressClick.current || !event.detail) return;
      event.preventDefault();
      event.stopPropagation();
    },
  };
}
