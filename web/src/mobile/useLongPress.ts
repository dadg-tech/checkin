import { useEffect, useRef, type MouseEvent, type PointerEvent } from "react";
import { selectionHaptic } from "../lib/telegram.ts";

const holdMs = 400;

type PressTarget = { dataset: DOMStringMap; style?: CSSStyleDeclaration };

export function markPressing(target: PressTarget, pressing: boolean) {
  if (pressing) {
    target.style?.setProperty("--hold-duration", holdMs + "ms");
    target.dataset.pressing = "";
  } else {
    target.style?.removeProperty("--hold-duration");
    delete target.dataset.pressing;
  }
}

export function createPressFeedback() {
  let pressed: PressTarget | null = null;
  return {
    press(target: PressTarget) {
      if (pressed) markPressing(pressed, false);
      pressed = target;
      markPressing(target, true);
    },
    clear() {
      if (!pressed) return;
      markPressing(pressed, false);
      pressed = null;
    },
  };
}

export function useLongPress(open: (target: HTMLElement) => void) {
  const press = useRef<{ id: number; x: number; y: number; timer: number } | null>(null);
  const pressed = useRef(createPressFeedback());
  const held = useRef(false);
  const moved = useRef(false);
  const release = useRef<AbortController | null>(null);
  function cancel() {
    if (!press.current) return;
    window.clearTimeout(press.current.timer);
    press.current = null;
    pressed.current.clear();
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
      pressed.current.press(target);
      const touch = event.pointerType === "touch";
      press.current = {
        id: event.pointerId, x: event.clientX, y: event.clientY,
        timer: window.setTimeout(() => {
          cancel();
          selectionHaptic();
          held.current = true;
          if (touch) {
            // The sheet makes the opener inert. Some webviews retarget the release click to the sheet.
            const controller = new AbortController();
            release.current = controller;
            const options = { capture: true, passive: false, signal: controller.signal };
            const reset = () => controller.abort();
            window.addEventListener("touchend", end => {
              if (end.cancelable) end.preventDefault();
            }, { ...options, once: true });
            window.addEventListener("click", click => {
              reset();
              if (!click.detail) return;
              click.preventDefault();
              click.stopPropagation();
            }, options);
            window.addEventListener("pointerdown", reset, options);
            window.addEventListener("touchcancel", reset, options);
          }
          open(target);
        }, holdMs),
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
