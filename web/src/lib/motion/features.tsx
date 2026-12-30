import type { ReactNode } from "react";
import { domAnimation, domMax, LazyMotion, MotionConfig } from "motion/react";
import { spring } from "./presets.ts";

export { AnimatePresence } from "motion/react";
export { span, div, path } from "motion/react-m";
export { animate, spring as generateSpring } from "motion";

export function Layer({ children, layout = false }: { children: ReactNode; layout?: boolean }) {
  return <LazyMotion features={layout ? domMax : domAnimation} strict>
    <MotionConfig reducedMotion="user" transition={spring.gentle}>{children}</MotionConfig>
  </LazyMotion>;
}
