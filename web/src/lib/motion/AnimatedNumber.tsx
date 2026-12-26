import { useLayoutEffect, useRef } from "react";
import { useMotion } from "./MotionProvider.tsx";
import { spring } from "./presets.ts";

export function AnimatedNumber({ value, format }: { value: number; format: (value: number) => string }) {
  const motion = useMotion();
  const node = useRef<HTMLSpanElement>(null);
  const current = useRef(value);
  const label = format(value);
  useLayoutEffect(() => {
    const el = node.current;
    if (!el || !motion || current.current === value) {
      current.current = value;
      return;
    }
    el.textContent = format(current.current);
    const animation = motion.animate(current.current, value, {
      ...spring.gentle,
      onUpdate: next => {
        current.current = Math.round(next);
        el.textContent = format(current.current);
      },
      onComplete: () => { current.current = value; el.textContent = label; },
    });
    return () => { animation.stop(); el.textContent = label; };
  }, [value, label, motion]);
  return <span className="tnum"><span aria-hidden="true" ref={node}>{label}</span><span className="sr-only">{label}</span></span>;
}
