import { useFocusScopeBranch } from "@radix-ui/react-focus-scope";
import { Dialog as Base } from "@base-ui/react/dialog";
import { useState, type ComponentProps } from "react";

export function Dialog({ onDismiss, ...props }: ComponentProps<typeof Base.Popup> & { onDismiss: () => void }) {
  const [portal, setPortal] = useState<HTMLDivElement | null>(null);
  useFocusScopeBranch(portal);
  return <Base.Root open onOpenChange={open => { if (!open) onDismiss(); }}>
    <Base.Portal ref={setPortal}>
      <Base.Popup {...props} data-sheet-child="" />
    </Base.Portal>
  </Base.Root>;
}
