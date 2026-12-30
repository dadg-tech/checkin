import { Popover as Base } from "@base-ui/react/popover";
import type { ComponentProps } from "react";

export function Popover({ anchor, container, above, layerClassName, onDismiss, ...props }: ComponentProps<typeof Base.Popup> & {
  anchor: () => HTMLElement | null;
  container: HTMLElement;
  above: boolean;
  layerClassName: string;
  onDismiss: () => void;
}) {
  return <Base.Root open modal="trap-focus" onOpenChange={open => { if (!open) onDismiss(); }}>
    <Base.Portal container={container} className={"overlay " + layerClassName}>
      <Base.Backdrop className="overlay-backdrop" />
      <Base.Positioner anchor={anchor} side={above ? "top" : "bottom"} align="end" sideOffset={8}
        collisionBoundary={container} collisionPadding={8} collisionAvoidance={{ side: above ? "none" : "flip", align: "shift" }}>
        <Base.Popup {...props} />
      </Base.Positioner>
    </Base.Portal>
  </Base.Root>;
}
