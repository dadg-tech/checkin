import { type RefObject, useLayoutEffect, useRef } from "react";
import { prefersReducedMotion } from "../motion.ts";

type Grid = RefObject<(HTMLButtonElement | null)[]>;

export function useGridPill(index: number, grid: Grid) {
  const pill = useRef<HTMLSpanElement>(null);
  const previous = useRef(index);
  const active = useRef<{ animation: Animation; x: number; y: number; scale: number } | null>(null);
  useLayoutEffect(() => {
    const from = previous.current;
    previous.current = index;
    const running = active.current;
    const progress = running?.animation.effect?.getComputedTiming().progress ?? 1;
    running?.animation.cancel();
    active.current = null;
    if (!pill.current || from < 0 || index < 0 || from === index || prefersReducedMotion()) return;
    const remaining = 1 - progress;
    const start = grid.current[from]?.getBoundingClientRect();
    const end = grid.current[index]?.getBoundingClientRect();
    if (!start?.width || !end?.width) return;
    // Continue from the visible position even when a responsive grid changes rows.
    const x = start.left - end.left + (start.width - end.width) / 2 + (running?.x ?? 0) * remaining;
    const y = start.top - end.top + (start.height - end.height) / 2 + (running?.y ?? 0) * remaining;
    const scale = start.width / end.width * (1 + ((running?.scale ?? 1) - 1) * remaining);
    const animation = pill.current.animate([
      { transform: `translate(${x}px, ${y}px) scaleX(${scale})` },
      { transform: "none" },
    ], { duration: 310, easing: "cubic-bezier(.22,.86,.26,1.04)" });
    active.current = { animation, x, y, scale };
  }, [index, grid]);
  return pill;
}
