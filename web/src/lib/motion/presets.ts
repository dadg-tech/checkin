import type { Transition } from "motion/react";

export const spring = {
  snappy: { type: "spring", stiffness: 520, damping: 40, mass: .8 },
  sheet: { type: "spring", stiffness: 380, damping: 38 },
  gentle: { type: "spring", stiffness: 220, damping: 28 },
  bouncy: { type: "spring", stiffness: 600, damping: 22 },
} satisfies Record<string, Transition>;
