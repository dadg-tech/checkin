import { useLayoutEffect, useRef } from "react";
import { prefersReducedMotion } from "../motion.ts";

// Track distances in grid cells so a new selection can replace the pill element.
export function useGridPill(index: number, columns: number, gap = 0) {
  const pill = useRef<HTMLSpanElement>(null);
  const previous = useRef(index);
  const active = useRef<{ animation: Animation; x: number; y: number } | null>(null);
  useLayoutEffect(() => {
    const from = previous.current;
    previous.current = index;
    const running = active.current;
    const progress = running?.animation.effect?.getComputedTiming().progress ?? 1;
    running?.animation.cancel();
    active.current = null;
    if (!pill.current || from < 0 || index < 0 || from === index || prefersReducedMotion()) return;
    const x = from % columns - index % columns + (running?.x ?? 0) * (1 - progress);
    const y = Math.floor(from / columns) - Math.floor(index / columns) + (running?.y ?? 0) * (1 - progress);
    const shift = (n: number) => `calc(${n * 100}% + ${n * gap}px)`;
    const animation = pill.current.animate([
      { transform: `translate(${shift(x)}, ${shift(y)})` },
      { transform: "none" },
    ], { duration: 310, easing: "cubic-bezier(.22,.86,.26,1.04)" });
    active.current = { animation, x, y };
  }, [index, columns, gap]);
  return pill;
}
