import { useLayoutEffect, useRef } from "react";
import { prefersReducedMotion } from "../motion.ts";

// Equal grid tracks let the compositor resolve the distance without a layout read.
export function useGridPill(index: number, columns: number, gap = 0) {
  const pill = useRef<HTMLSpanElement>(null);
  const previous = useRef(index);
  useLayoutEffect(() => {
    const from = previous.current;
    previous.current = index;
    if (!pill.current || from < 0 || index < 0 || from === index || prefersReducedMotion()) return;
    const x = from % columns - index % columns;
    const y = Math.floor(from / columns) - Math.floor(index / columns);
    const shift = (n: number) => `calc(${n * 100}% + ${n * gap}px)`;
    const animation = pill.current.animate([
      { transform: `translate(${shift(x)}, ${shift(y)})` },
      { transform: "none" },
    ], { duration: 260, easing: "cubic-bezier(.22,1,.36,1)" });
    return () => animation.cancel();
  }, [index, columns, gap]);
  return pill;
}
