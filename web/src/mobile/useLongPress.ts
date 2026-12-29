import { useEffect, useRef, type MouseEvent, type PointerEvent } from "react";

export function useLongPress(open: (target: HTMLElement) => void) {
  const press = useRef<{ id: number; x: number; y: number; timer: number } | null>(null);
  const held = useRef(false);
  const moved = useRef(false);
  const release = useRef<AbortController | null>(null);
  function cancel() {
    if (press.current) window.clearTimeout(press.current.timer);
    press.current = null;
  }
  useEffect(() => () => {
    cancel();
    release.current?.abort();
  }, []);

  return {
    onPointerDown(event: PointerEvent<HTMLElement>) {
      cancel();
      release.current?.abort();
      held.current = false;
      moved.current = !event.isPrimary;
      if ((event.target instanceof Node && !event.currentTarget.contains(event.target)) || !event.isPrimary || event.button !== 0 || (window.visualViewport?.scale ?? 1) > 1) return;
      const target = event.currentTarget;
      const touch = event.pointerType === "touch";
      press.current = {
        id: event.pointerId, x: event.clientX, y: event.clientY,
        timer: window.setTimeout(() => {
          press.current = null;
          held.current = true;
          if (touch) {
            // Opening a sheet makes the pressed button inert. Don't tap the new backdrop on release.
            const controller = new AbortController();
            release.current = controller;
            const options = { capture: true, passive: false, signal: controller.signal };
            window.addEventListener("touchend", end => {
              if (end.cancelable) end.preventDefault();
              controller.abort();
            }, options);
            window.addEventListener("touchcancel", () => controller.abort(), options);
          }
          open(target);
        }, 400),
      };
    },
    onPointerMove(event: PointerEvent<HTMLElement>) {
      const start = press.current;
      if (start && (event.pointerId !== start.id || Math.hypot(event.clientX - start.x, event.clientY - start.y) >= 8)) {
        moved.current = true;
        cancel();
      }
    },
    onPointerUp: cancel,
    onPointerLeave: cancel,
    onPointerCancel() { moved.current = true; cancel(); },
    onLostPointerCapture: cancel,
    onContextMenu(event: MouseEvent<HTMLElement>) {
      if (event.target instanceof Node && !event.currentTarget.contains(event.target)) return;
      event.preventDefault();
      if (!held.current && !press.current && !moved.current) open(event.currentTarget);
    },
    onClickCapture(event: MouseEvent<HTMLElement>) {
      if ((!held.current && !moved.current) || !event.detail || (event.target instanceof Node && !event.currentTarget.contains(event.target))) return;
      event.preventDefault();
      event.stopPropagation();
    },
  };
}
