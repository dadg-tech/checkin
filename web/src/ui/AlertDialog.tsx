import "../styles/alert-dialog.css";
import { useFocusScopeBranch } from "@radix-ui/react-focus-scope";
import { AlertDialog as Base } from "@base-ui/react/alert-dialog";
import { useContext, useRef, useState } from "react";
import { SheetHost } from "./SheetHost.ts";

export function AlertDialog({ title, cancelLabel, confirmLabel, onCancel, onConfirm }: {
  title: string;
  cancelLabel: string;
  confirmLabel: string;
  onCancel: () => void;
  onConfirm: () => void;
}) {
  const viewport = useContext(SheetHost)?.viewport;
  const cancel = useRef<HTMLButtonElement>(null);
  const [portal, setPortal] = useState<HTMLDivElement | null>(null);
  useFocusScopeBranch(portal);
  return <Base.Root open onOpenChange={open => { if (!open) onCancel(); }}>
    <Base.Portal ref={setPortal} container={viewport} data-platform={viewport ? undefined : "standalone"}>
      <Base.Backdrop className="discard-backdrop" />
      <Base.Viewport className="discard-viewport">
        <Base.Popup className="record-discard" data-sheet-child="" initialFocus={cancel}>
          <Base.Title>{title}</Base.Title>
          <Base.Close ref={cancel}>{cancelLabel}</Base.Close>
          <button type="button" data-discard onClick={onConfirm}>{confirmLabel}</button>
        </Base.Popup>
      </Base.Viewport>
    </Base.Portal>
  </Base.Root>;
}
