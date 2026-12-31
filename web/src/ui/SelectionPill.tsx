import { useMotion } from "../lib/motion/MotionProvider.tsx";
import { spring } from "../lib/motion/presets.ts";
import { glassSurface } from "./GlassSurface.tsx";

export function SelectionPill({ id, className: custom }: { id: string; className?: string }) {
  const m = useMotion();
  const className = custom ?? glassSurface({ variant: "pill", className: "selection-pill" });
  return m ? <m.Layer layout><m.span aria-hidden="true" className={className}
    layoutId={id} transition={spring.snappy} /></m.Layer> : <span aria-hidden="true" className={className} />;
}
