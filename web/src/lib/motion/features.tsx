import type { ReactNode } from "react";
import { domMax, LazyMotion, MotionConfig } from "motion/react";
import { spring } from "./presets.ts";

export { AnimatePresence } from "motion/react";
export { span, div, path } from "motion/react-m";
export { animate, spring as generateSpring } from "motion";

export function Layer({ children }: { children: ReactNode }) {
  return <LazyMotion features={domMax} strict>
    <MotionConfig reducedMotion="user" transition={spring.gentle}>{children}</MotionConfig>
  </LazyMotion>;
}
