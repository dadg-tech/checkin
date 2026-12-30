import { useDrag, type Handler } from "@use-gesture/react";
import { useEffect, useRef, type RefObject } from "react";
import { prefersReducedMotion } from "../lib/motion.ts";
import { useMobile } from "./context.ts";

const pullThreshold = 64;

export function usePull(ref: RefObject<HTMLElement | null>, enabled: boolean, onPull: () => void, kind: "events" | "refresh") {
  const { scrollRef, sheets, platform } = useMobile();
  const suppressClick = useRef(false);
  const available = enabled && platform === "mobile" && !sheets.anySheetOpen;
  // The empty drawer occupies only the safe area. The row directly below it
  // shares its pull gesture, while the rest of the page still refreshes.
  const surface = scrollRef;
  const phase = useRef<"idle" | "pending" | "pulling">("idle");

  function reset(indicator: HTMLElement | null) {
    phase.current = "idle";
    indicator?.removeAttribute("data-pulling");
    indicator?.removeAttribute("data-armed");
    indicator?.style.removeProperty("--pull-distance");
  }

  useEffect(() => {
    const indicator = ref.current;
    if (!available) return;
    const stop = () => reset(indicator);
    const node = surface.current;
    const checkTouches = (event: TouchEvent) => { if (event.touches.length !== 1) stop(); };
    node?.addEventListener("touchstart", checkTouches, { passive: true });
    return () => {
      node?.removeEventListener("touchstart", checkTouches);
      stop();
    };
  }, [ref, surface, available]);

  const drag: Handler<"drag", TouchEvent | PointerEvent> = ({ first, last, event, initial: [x], movement: [dx, dy] }) => {
    const indicator = ref.current;
    const scroller = scrollRef.current;
    const touch = "touches" in event;
    if (!available || !indicator || !scroller || (!touch && (!event.isPrimary || event.pointerType === "touch"))) return;
    const preview = kind === "events" && indicator.closest("[data-preview]");
    const canPull = (scroller.scrollTop <= 1 || preview) && !scroller.closest("[inert]") && (window.visualViewport?.scale ?? 1) <= 1;
    if (first) {
      suppressClick.current = false;
      const target = event.target;
      if (!canPull || !(target instanceof Element) ||
          Boolean(target.closest("[data-events-trigger], .event-drawer[data-empty] + .auto-head .auto-id-row")) !== (kind === "events") ||
          target.closest("input, textarea, select, [contenteditable], [role=slider]") ||
          (touch && (event.touches.length !== 1 || x < 24 || x > window.innerWidth - 24))) return reset(indicator);
      phase.current = "pending";
      return;
    }
    if (phase.current === "idle") return;
    if (!canPull || event.type.endsWith("cancel") || (touch && !last && event.touches.length !== 1)) return reset(indicator);
    if (phase.current === "pending") {
      if (last) return reset(indicator);
      if (Math.max(Math.abs(dx), Math.abs(dy)) < 6) return;
      if (!touch) suppressClick.current = true;
      if ((touch && !event.cancelable) || dy <= Math.abs(dx) * 1.25) return reset(indicator);
      phase.current = "pulling";
      indicator.setAttribute("data-pulling", "");
    }
    if (touch && event.cancelable) event.preventDefault();
    if (last) {
      reset(indicator);
      if (dy >= pullThreshold && dy > Math.abs(dx) * 1.25) {
        if (kind === "events") indicator.focus({ preventScroll: true });
        onPull();
      }
      return;
    }
    indicator.toggleAttribute("data-armed", dy >= pullThreshold);
    if (!prefersReducedMotion()) indicator.style.setProperty("--pull-distance", Math.min(80, Math.max(0, dy * .8)) + "px");
  };

  useDrag(drag, {
    target: surface, enabled: available && typeof window !== "undefined" && "ontouchstart" in window,
    pointer: { touch: true, keys: false }, eventOptions: { passive: false },
  });
  useDrag(drag, {
    target: ref, enabled: available && kind === "events",
    pointer: { capture: false, keys: false },
  });
  return suppressClick;
}
