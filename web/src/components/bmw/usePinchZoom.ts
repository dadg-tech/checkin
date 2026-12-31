import { useEffect, useRef, useState, type RefObject } from "react";

function measure(touches: TouchList, frame: DOMRect) {
  const a = touches.item(0)!;
  const b = touches.item(1)!;
  return {
    distance: Math.max(1, Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY)),
    x: (a.clientX + b.clientX) / 2 - frame.left - frame.width / 2,
    y: (a.clientY + b.clientY) / 2 - frame.top - frame.height / 2,
  };
}

export function usePinchZoom(ref: RefObject<HTMLDivElement | null>) {
  const pose = useRef({ scale: 1, x: 0, y: 0 });
  const [zoomed, setZoomed] = useState(false);
  const [scale, setScale] = useState(1);
  function resetZoom() {
    pose.current = { scale: 1, x: 0, y: 0 };
    ref.current?.style.removeProperty("transform");
    setZoomed(false);
    setScale(1);
  }

  function stepZoom(delta: number) {
    const from = pose.current;
    const next = Math.max(1, Math.min(3, from.scale + delta));
    if (next === from.scale || !ref.current) return;
    if (next === 1) return resetZoom();
    const factor = from.scale === 1 ? 0 : (next - 1) / (from.scale - 1);
    const x = from.x * factor;
    const y = from.y * factor;
    pose.current = { scale: next, x, y };
    ref.current.style.transform = `translate(${x}px,${y}px) scale(${next})`;
    setScale(next);
    setZoomed(true);
  }

  useEffect(() => {
    const el = ref.current;
    const frame = el?.parentElement;
    if (!el || !frame) return;
    let pinch: { bounds: DOMRect; start: ReturnType<typeof measure>; from: typeof pose.current } | null = null;
    function end() {
      if (pinch) setScale(pose.current.scale);
      pinch = null;
    }
    function start(event: TouchEvent) {
      if (event.touches.length !== 2 || (window.visualViewport?.scale ?? 1) > 1) {
        end();
        return;
      }
      if (event.cancelable) event.preventDefault();
      const bounds = frame!.getBoundingClientRect();
      pinch = { bounds, start: measure(event.touches, bounds), from: pose.current };
    }
    function move(event: TouchEvent) {
      if (!pinch || event.touches.length !== 2) {
        end();
        return;
      }
      if (event.cancelable) event.preventDefault();
      const { bounds, start, from } = pinch;
      const point = measure(event.touches, bounds);
      const scale = Math.max(1, Math.min(3, from.scale * point.distance / start.distance));
      // Keep the point under the midpoint fixed while both fingers move.
      function offset(axis: "x" | "y", size: number) {
        const limit = size * (scale - 1) / 2;
        return Math.max(-limit, Math.min(limit, point[axis] - (start[axis] - from[axis]) * scale / from.scale));
      }
      const x = offset("x", bounds.width);
      const y = offset("y", bounds.height);
      pose.current = { scale, x, y };
      el!.style.transform = scale === 1 ? "" : "translate(" + x + "px," + y + "px) scale(" + scale + ")";
      setZoomed(scale > 1);
    }
    el.addEventListener("touchstart", start, { passive: false });
    el.addEventListener("touchmove", move, { passive: false });
    el.addEventListener("touchend", end);
    el.addEventListener("touchcancel", end);
    return () => {
      end();
      el.removeEventListener("touchstart", start);
      el.removeEventListener("touchmove", move);
      el.removeEventListener("touchend", end);
      el.removeEventListener("touchcancel", end);
    };
  }, [ref]);
  return { zoomed, resetZoom, stepZoom, scale };
}
