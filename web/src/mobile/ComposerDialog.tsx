import "./overlay-sheet.css";
import "../styles/alert-dialog.css";
import { useContext, useEffect, useId, useLayoutEffect, useRef } from "react";
import { SheetHost } from "../ui/SheetHost.ts";
import { syncTelegramBackButton } from "../lib/telegram.ts";

export function useComposerDialog(onClose: () => void, priority: number) {
  const dialog = useRef<HTMLDialogElement>(null);
  const close = useRef(onClose);
  close.current = onClose;
  const register = useContext(SheetHost)?.registerOpenSheet;
  useLayoutEffect(() => {
    const element = dialog.current;
    if (!element) return;
    const trigger = document.activeElement;
    element.showModal();
    const unregister = register?.();
    return () => {
      element.close();
      unregister?.();
      queueMicrotask(() => {
        if (trigger instanceof HTMLElement && trigger.isConnected && document.activeElement === document.body) {
          trigger.focus({ preventScroll: true });
        }
      });
    };
  }, [register]);
  useEffect(() => syncTelegramBackButton(true, () => close.current(), priority), [priority]);
  return dialog;
}

export function ComposerDecision({ title, keep, discard, onKeep, onDiscard }: {
  title: string;
  keep: string;
  discard: string;
  onKeep: () => void;
  onDiscard: () => void;
}) {
  const heading = useId();
  const dialog = useComposerDialog(onKeep, 4);
  return <dialog ref={dialog} className="record-discard" aria-labelledby={heading} onCancel={(event) => {
    event.preventDefault();
    event.stopPropagation();
    onKeep();
  }}>
    <h2 id={heading}>{title}</h2>
    <button type="button" autoFocus onClick={onKeep}>{keep}</button>
    <button type="button" data-discard onClick={onDiscard}>{discard}</button>
  </dialog>;
}
