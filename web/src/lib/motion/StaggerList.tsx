import { useLayoutEffect, useRef, type ComponentProps } from "react";
import { prefersReducedMotion } from "../motion.ts";

export function StaggerList({ children, ...props }: ComponentProps<"div">) {
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (!ref.current || prefersReducedMotion()) return;
    const animations = Array.from(ref.current.children).slice(0, 8).map((row, index) =>
      row.animate([{ opacity: 0, transform: "translateY(8px)" }, { opacity: 1, transform: "none" }],
        { duration: 220, delay: index * 35, fill: "backwards", easing: "cubic-bezier(.22,1,.36,1)" }));
    return () => animations.forEach(animation => animation.cancel());
  }, []);
  return <div {...props} ref={ref}>{children}</div>;
}
