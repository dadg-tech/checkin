import type { ReactNode } from "react";
import { domAnimation, LazyMotion, MotionConfig } from "motion/react";
import { spring } from "./presets.ts";

export { animate as animateElement } from "motion/mini";
export { AnimatePresence } from "motion/react";
export { span, div, path } from "motion/react-m";
export { animate, spring as generateSpring } from "motion";

const loadLayout = () => import("./layout.ts").then(module => module.default);

export function Layer({ children, layout = false }: { children: ReactNode; layout?: boolean }) {
  return <LazyMotion features={layout ? loadLayout : domAnimation} strict>
    <MotionConfig reducedMotion="user" transition={spring.gentle}>{children}</MotionConfig>
  </LazyMotion>;
}
