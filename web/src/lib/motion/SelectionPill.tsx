import { useMotion } from "./MotionProvider.tsx";
import { spring } from "./presets.ts";

export function SelectionPill({ id }: { id: string }) {
  const m = useMotion();
  return m ? <m.Layer layout><m.span aria-hidden="true" className="selection-pill"
    layoutId={id} transition={spring.snappy} /></m.Layer> : <span aria-hidden="true" className="selection-pill" />;
}
