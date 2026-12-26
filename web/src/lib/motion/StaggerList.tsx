import { useLayoutEffect, useRef, type ReactNode } from "react";
import { prefersReducedMotion } from "../motion.ts";

export function StaggerList({ className, children }: { className: string; children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (!ref.current || prefersReducedMotion()) return;
    const animations = Array.from(ref.current.children).slice(0, 8).map((row, index) =>
      row.animate([{ opacity: 0, transform: "translateY(8px)" }, { opacity: 1, transform: "none" }],
        { duration: 220, delay: index * 35, fill: "backwards", easing: "cubic-bezier(.22,1,.36,1)" }));
    return () => animations.forEach(animation => animation.cancel());
  }, []);
  return <div className={className} ref={ref}>{children}</div>;
}
