import { useDrag } from "@use-gesture/react";
import { useEffect, useRef, type MouseEvent, type PointerEvent as ReactPointerEvent } from "react";
import { resistance, shouldCommit } from "../lib/gesture.ts";
import { prefersReducedMotion } from "../lib/motion.ts";
import { useMotion } from "../lib/motion/MotionProvider.tsx";
import { spring } from "../lib/motion/presets.ts";

const dragScale = .55;
const dragLimit = 58;

type Drag = {
  node: HTMLElement;
  style: CSSStyleDeclaration | null;
  property: "translate" | "--swipe-shift";
  locked: boolean;
  origin: number;
  shift: number;
};

function setShift(drag: Drag, value: number) {
  drag.style?.setProperty(drag.property, value + "px");
}

function clearShift(drag: Drag) {
  drag.node.removeAttribute("data-dragging");
  drag.style?.removeProperty(drag.property);
}

export function useHorizontalSwipe(enabled: boolean, select: (step: number) => void | false, touchOnly = false, mode: "page" | "back" | "row" = "page") {
  const motion = useMotion();
  const returning = useRef<(() => void) | null>(null);
  const backGesture = mode === "back";
  const start = useRef<Drag | null>(null);
  const suppressClick = useRef(false);
  useEffect(() => () => {
    returning.current?.();
    if (start.current) clearShift(start.current);
    start.current = null;
  }, [enabled, mode]);

  function release(velocity = 0) {
    const drag = start.current;
    if (!drag) return;
    start.current = null;
    if (!drag.shift || !motion || prefersReducedMotion()) {
      clearShift(drag);
      return;
    }
    // Convert pointer velocity to the resisted displacement shown on screen.
    const gain = backGesture || mode === "row" ? 1 : dragScale * (1 - Math.abs(drag.shift) / dragLimit) ** 2;
    const animation = motion.animate(drag.shift, 0, {
      ...spring.sheet,
      velocity: velocity * gain * 1000,
      onUpdate: value => setShift(drag, value),
      onComplete: () => {
        clearShift(drag);
        returning.current = null;
      },
    });
    returning.current = () => {
      animation.stop();
      clearShift(drag);
      returning.current = null;
    };
  }

  const bind = useDrag<PointerEvent>(({ first, last, event, movement: [dx, dy], velocity: [speed], direction: [direction] }) => {
    const drag = start.current;
    if (!drag || first) return;
    if (last) {
      const threshold = backGesture ? Math.min(110, window.innerWidth * .25) : 56;
      const velocity = event.type === "pointerup" ? speed * direction : 0;
      const commit = event.type === "pointerup" && enabled && drag.locked
        && (!backGesture || dx > 0)
        && shouldCommit(backGesture ? drag.origin + dx : Math.abs(dx), velocity * Math.sign(dx), threshold)
        && Math.abs(dx) > Math.abs(dy) * 1.5;
      if (commit && select(dx < 0 ? 1 : -1) !== false) {
        start.current = null;
        clearShift(drag);
      } else release(velocity);
      return;
    }
    if (!drag.locked) {
      if (Math.hypot(dx, dy) < 8) return;
      suppressClick.current = true;
      if ((backGesture && !drag.origin && dx < 0) || Math.abs(dx) < Math.abs(dy) * 1.5) { release(); return; }
      drag.locked = true;
      if (event.isTrusted) drag.node.setPointerCapture(event.pointerId);
      drag.node.setAttribute("data-dragging", "");
    }
    drag.shift = backGesture ? Math.max(0, drag.origin + dx) : mode === "row" ? dx : resistance(dx * dragScale, dragLimit);
    setShift(drag, drag.shift);
  }, { pointer: { capture: false, keys: false } });
  const events = bind();

  return {
    "data-swipe": enabled && !backGesture || undefined,
    "data-back-gesture": enabled && backGesture || undefined,
    onPointerDown(event: ReactPointerEvent<HTMLElement>) {
      if (!event.isPrimary) {
        release();
        return;
      }
      suppressClick.current = false;
      if (!enabled || (touchOnly && event.pointerType !== "touch")) return;
      const target = event.target;
      if (!(target instanceof Element) || (!backGesture && target.closest("[data-swipe]") !== event.currentTarget) ||
        target.closest("input, textarea, select:not([data-swipeable]), [contenteditable], [role=slider], .ask-form, .chart-plot, .deadline-rings, .home-quick-carousel")) return;
      if (!backGesture && event.clientX <= 42 && target.closest("[data-back-gesture]")) return;
      if (event.button !== 0 || (window.visualViewport?.scale ?? 1) > 1 || (backGesture ? event.clientX > 42 : event.clientX < 24) || event.clientX > window.innerWidth - 24) return;
      const node = event.currentTarget;
      const panel = backGesture ? node.querySelector<HTMLElement>(":scope > #mobile-view") : null;
      if (backGesture && !panel) return;
      const style = panel && prefersReducedMotion() ? null : (panel ?? node).style;
      // Read the visible offset before stopping either the spring or its CSS fallback.
      const origin = panel && style ? parseFloat(getComputedStyle(panel).translate) || 0 : 0;
      returning.current?.();
      const drag: Drag = { node, style, property: panel ? "translate" : "--swipe-shift", locked: false, origin, shift: origin };
      start.current = drag;
      if (origin) {
        node.setAttribute("data-dragging", "");
        setShift(drag, origin);
      }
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
