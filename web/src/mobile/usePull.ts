import { useEffect, useRef, type RefObject } from "react";
import { prefersReducedMotion } from "../lib/motion.ts";
import { useMobile } from "./context.ts";

const pullThreshold = 64;

export function usePull(ref: RefObject<HTMLElement | null>, enabled: boolean, onPull: () => void, kind: "events" | "refresh") {
  const { scrollRef, sheets, platform } = useMobile();
  const suppressClick = useRef(false);
  useEffect(() => {
    const indicator = ref.current;
    const scroller = scrollRef.current;
    if (platform !== "mobile" || !indicator || !scroller || !enabled || sheets.anySheetOpen) return;
    let drag: { x: number; y: number; id: number; touch: boolean; active: boolean } | null = null;
    const canPull = () => scroller.scrollTop <= 1 && !scroller.closest("[inert]") && (window.visualViewport?.scale ?? 1) <= 1;
    function reset() {
      drag = null;
      indicator?.removeAttribute("data-pulling");
      indicator?.removeAttribute("data-armed");
      indicator?.style.removeProperty("--pull-distance");
    }
    function move(x: number, y: number, cancelable = true) {
      if (!drag) return false;
      const dx = x - drag.x;
      const dy = y - drag.y;
      if (!drag.active) {
        if (Math.max(Math.abs(dx), Math.abs(dy)) < 6) return false;
        if (!drag.touch) suppressClick.current = true;
        if (!cancelable || !canPull() || dy <= Math.abs(dx) * 1.25) { reset(); return false; }
        drag.active = true;
        indicator?.setAttribute("data-pulling", "");
      }
      indicator?.toggleAttribute("data-armed", dy >= pullThreshold);
      if (!prefersReducedMotion()) {
        indicator?.style.setProperty("--pull-distance", Math.min(80, Math.max(0, dy * .8)) + "px");
      }
      return true;
    }
    function finish(x: number, y: number) {
      const pulled = drag?.active && y - drag.y >= pullThreshold && y - drag.y > Math.abs(x - drag.x) * 1.25 && canPull();
      reset();
      if (pulled) {
        if (kind === "events") indicator?.focus({ preventScroll: true });
        onPull();
      }
    }
    function down(event: PointerEvent) {
      if (!event.isPrimary || event.button !== 0) return;
      suppressClick.current = false;
      if (event.pointerType === "touch" || !canPull()) return;
      drag = { x: event.clientX, y: event.clientY, id: event.pointerId, touch: false, active: false };
      indicator?.setPointerCapture(event.pointerId);
    }
    function pointerMove(event: PointerEvent) { if (drag && !drag.touch && drag.id === event.pointerId) move(event.clientX, event.clientY); }
    function pointerUp(event: PointerEvent) { if (drag && !drag.touch && drag.id === event.pointerId) finish(event.clientX, event.clientY); }
    function touchStart(event: TouchEvent) {
      if (event.touches.length !== 1) { reset(); return; }
      const touch = event.touches[0];
      const target = event.target;
      if (!(target instanceof Element) || (kind === "refresh" && target.closest("[data-events-trigger]")) ||
          target.closest("input, textarea, select, [contenteditable], [role=slider]") ||
          !touch || !canPull() || touch.clientX < 24 || touch.clientX > window.innerWidth - 24) {
        reset();
        return;
      }
      drag = { x: touch.clientX, y: touch.clientY, id: touch.identifier, touch: true, active: false };
    }
    function touchMove(event: TouchEvent) {
      if (!drag?.touch) return;
      const touch = event.touches[0];
      if (!touch || event.touches.length !== 1 || touch.identifier !== drag.id) { reset(); return; }
      if (move(touch.clientX, touch.clientY, event.cancelable)) event.preventDefault();
    }
    function touchEnd(event: TouchEvent) {
      if (!drag?.touch) return;
      const touch = Array.from(event.changedTouches).find(item => item.identifier === drag?.id);
      if (!touch) {
        if (!Array.from(event.touches).some(item => item.identifier === drag?.id)) reset();
        return;
      }
      if (drag.active && event.cancelable) event.preventDefault();
      finish(touch.clientX, touch.clientY);
    }
    const surface = kind === "events" ? indicator : scroller;
    const listeners = new AbortController();
    const { signal } = listeners;
    if (kind === "events") {
      indicator.addEventListener("pointerdown", down, { signal });
      indicator.addEventListener("pointermove", pointerMove, { signal });
      indicator.addEventListener("pointerup", pointerUp, { signal });
      indicator.addEventListener("lostpointercapture", () => { if (!drag?.touch) reset(); }, { signal });
    }
    surface.addEventListener("touchstart", touchStart, { passive: true, signal });
    surface.addEventListener("touchmove", touchMove, { passive: false, signal });
    surface.addEventListener("touchend", touchEnd, { passive: false, signal });
    surface.addEventListener("touchcancel", reset, { signal });
    return () => {
      reset();
      listeners.abort();
    };
  }, [ref, enabled, kind, onPull, platform, scrollRef, sheets.anySheetOpen]);
  return suppressClick;
}
