import { useRef, type MouseEvent, type PointerEvent } from "react";
import { resistance, shouldCommit, trackMotion } from "../lib/gesture.ts";

export function useHorizontalSwipe(enabled: boolean, select: (step: number) => void, touchOnly = false, mode: "page" | "back" | "row" = "page") {
  const backGesture = mode === "back";
  const start = useRef<{ id: number; x: number; y: number; motion: ReturnType<typeof trackMotion>; locked: boolean } | null>(null);
  const suppressClick = useRef(false);

  function reset(event: PointerEvent<HTMLElement>) {
    start.current = null;
    event.currentTarget.removeAttribute("data-dragging");
    event.currentTarget.style.removeProperty("--swipe-shift");
  }

  return {
    "data-swipe": enabled && !backGesture || undefined,
    "data-back-gesture": enabled && backGesture || undefined,
    onPointerDown(event: PointerEvent<HTMLElement>) {
      if (!event.isPrimary) { reset(event); return; }
      suppressClick.current = false;
      if (!enabled || (touchOnly && event.pointerType !== "touch")) return;
      const target = event.target;
      if (!(target instanceof Element) || (!backGesture && target.closest("[data-swipe]") !== event.currentTarget) ||
        target.closest("input, textarea, select:not([data-swipeable]), [contenteditable], [role=slider], .chart-plot, .ask-form")) return;
      if (!backGesture && event.clientX <= 42 && target.closest("[data-back-gesture]")) return;
      if (event.button !== 0 || (window.visualViewport?.scale ?? 1) > 1 || (backGesture ? event.clientX > 42 : event.clientX < 24) || event.clientX > window.innerWidth - 24) return;
      start.current = { id: event.pointerId, x: event.clientX, y: event.clientY, motion: trackMotion(event.clientX, event.timeStamp), locked: false };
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
        if ((backGesture && dx < 0) || Math.abs(dx) < Math.abs(dy) * 1.5) { reset(event); return; }
        drag.locked = true;
        event.currentTarget.setPointerCapture(drag.id);
        event.currentTarget.setAttribute("data-dragging", "");
      }
      event.currentTarget.style.setProperty("--swipe-shift", (backGesture ? Math.max(0, dx) : mode === "row" ? dx : resistance(dx * .55, 58)) + "px");
    },
    onPointerUp(event: PointerEvent<HTMLElement>) {
      const drag = start.current;
      if (!drag || drag.id !== event.pointerId) return;
      reset(event);
      const dx = event.clientX - drag.x;
      const threshold = backGesture ? Math.min(110, window.innerWidth * .25) : 56;
      const speed = drag.motion.release(event.timeStamp) * Math.sign(dx);
      if (enabled && drag.locked && shouldCommit(backGesture ? dx : Math.abs(dx), speed, threshold)
          && Math.abs(dx) > Math.abs(event.clientY - drag.y) * 1.5) {
        select(dx < 0 ? 1 : -1);
      }
    },
    onPointerLeave(event: PointerEvent<HTMLElement>) {
      if (start.current && !start.current.locked) reset(event);
    },
    onPointerCancel: reset,
    onLostPointerCapture(event: PointerEvent<HTMLElement>) {
      if (event.target === event.currentTarget) reset(event);
    },
    onClickCapture(event: MouseEvent<HTMLElement>) {
      if (!suppressClick.current || !event.detail) return;
      event.preventDefault();
      event.stopPropagation();
    },
  };
}
