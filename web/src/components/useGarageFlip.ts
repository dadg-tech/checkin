import { useLayoutEffect, type RefObject } from "react";
import { prefersReducedMotion } from "./bmw/garage-transition.ts";

export function useGarageFlip(ref: RefObject<HTMLDivElement | null>, enabled: boolean) {
  useLayoutEffect(() => {
    const grid = ref.current;
    const vehicle = grid?.firstElementChild;
    if (!enabled || !grid || !vehicle) return;
    const desktop = matchMedia("(min-width: 768px)");
    const moving = new Map<HTMLElement, Animation>();
    const cancel = () => {
      moving.forEach(animation => animation.cancel());
      moving.clear();
    };
    let previous: { width: number; viewport: string; positions: Map<HTMLElement, number> } | undefined;

    const observer = new ResizeObserver(() => {
      const bounds = grid.getBoundingClientRect();
      const easing = getComputedStyle(grid).getPropertyValue("--ease-out").trim() || "ease-out";
      const viewport = `${innerWidth}x${innerHeight}`;
      const items = Array.from(grid.children).slice(1) as HTMLElement[];
      // ResizeObserver runs after layout and before paint. Read the new layout
      // and the current animated offset of every sibling before replacing any.
      const positions = new Map<HTMLElement, number>();
      const displacements = items.map(element => {
        const transform = moving.has(element) ? getComputedStyle(element).transform : "none";
        const offset = transform === "none" ? 0 : new DOMMatrixReadOnly(transform).m42;
        const y = element.getBoundingClientRect().top - bounds.top - offset;
        positions.set(element, y);
        return { element, delta: (previous?.positions.get(element) ?? y) - y + offset };
      });
      const canAnimate = desktop.matches && !prefersReducedMotion() &&
        previous?.width === bounds.width && previous.viewport === viewport;
      previous = { width: bounds.width, viewport, positions };
      cancel();
      if (!canAnimate) return;
      for (const { element, delta } of displacements) {
        if (Math.abs(delta) < 0.5) continue;
        const animation = element.animate([
          { transform: `translate3d(0, ${delta}px, 0)` },
          { transform: "translate3d(0, 0, 0)" },
        ], { duration: 280, easing });
        moving.set(element, animation);
        void animation.finished.then(() => {
          if (moving.get(element) === animation) moving.delete(element);
        }, () => {});
      }
    });
    observer.observe(vehicle);
    const preference = matchMedia("(prefers-reduced-motion: reduce)");
    preference.addEventListener("change", cancel);
    return () => {
      observer.disconnect();
      preference.removeEventListener("change", cancel);
      cancel();
    };
  }, [enabled, ref]);
}
