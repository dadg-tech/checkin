import { useEffect, useRef, type MouseEvent, type PointerEvent } from "react";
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
  const start = useRef<{ id: number; x: number; y: number; motion: ReturnType<typeof trackMotion>; locked: boolean; shift: number } | null>(null);
  const suppressClick = useRef(false);

  function release(event: PointerEvent<HTMLElement>, velocity = 0) {
    const drag = start.current;
    if (!drag || drag.id !== event.pointerId) return;
    start.current = null;
    const node = event.currentTarget;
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

  return {
    "data-swipe": enabled && !backGesture || undefined,
    "data-back-gesture": enabled && backGesture || undefined,
    onPointerDown(event: PointerEvent<HTMLElement>) {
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
      start.current = { id: event.pointerId, x: event.clientX, y: event.clientY, motion: trackMotion(event.clientX, event.timeStamp), locked: false, shift: 0 };
    },
    onPointerMove(event: PointerEvent<HTMLElement>) {
      const drag = start.current;
      if (!drag || drag.id !== event.pointerId) return;
      const dx = event.clientX - drag.x;
      const dy = event.clientY - drag.y;
      drag.motion.move(event.clientX, event.timeStamp);
      if (!drag.locked) {
        if (Math.hypot(dx, dy) < 8) return;
        suppressClick.current = true;
        if ((backGesture && dx < 0) || Math.abs(dx) < Math.abs(dy) * 1.5) { release(event); return; }
        drag.locked = true;
        event.currentTarget.setPointerCapture(drag.id);
        event.currentTarget.setAttribute("data-dragging", "");
      }
      drag.shift = backGesture ? Math.max(0, dx) : mode === "row" ? dx : resistance(dx * dragScale, dragLimit);
      event.currentTarget.style.setProperty("--swipe-shift", drag.shift + "px");
    },
    onPointerUp(event: PointerEvent<HTMLElement>) {
      const drag = start.current;
      if (!drag || drag.id !== event.pointerId) return;
      const dx = event.clientX - drag.x;
      const threshold = backGesture ? Math.min(110, window.innerWidth * .25) : 56;
      const velocity = drag.motion.release(event.timeStamp);
      const speed = velocity * Math.sign(dx);
      const commit = enabled && drag.locked && shouldCommit(backGesture ? dx : Math.abs(dx), speed, threshold)
        && Math.abs(dx) > Math.abs(event.clientY - drag.y) * 1.5;
      if (commit && select(dx < 0 ? 1 : -1) !== false) {
        start.current = null;
        clearShift(event.currentTarget);
      } else release(event, velocity);
    },
    onPointerLeave(event: PointerEvent<HTMLElement>) {
      if (start.current && !start.current.locked) release(event);
    },
    onPointerCancel: release,
    onLostPointerCapture(event: PointerEvent<HTMLElement>) {
      if (event.target === event.currentTarget) release(event);
    },
    onClickCapture(event: MouseEvent<HTMLElement>) {
      if (!suppressClick.current || !event.detail) return;
      event.preventDefault();
      event.stopPropagation();
    },
  };
}
