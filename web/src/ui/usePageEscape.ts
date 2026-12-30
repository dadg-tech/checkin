import { useEffect } from "react";
import { useEventCallback } from "usehooks-ts";

export function usePageEscape(onBack?: () => void) {
  const back = useEventCallback(onBack);
  const active = !!onBack;
  useEffect(() => {
    if (!active) return;
    function handleEscape(event: KeyboardEvent) {
      if (event.key !== "Escape" || event.defaultPrevented || event.isComposing || event.repeat) return;
      if (document.querySelector('dialog[open], [role="menu"], [role="alertdialog"], [role="dialog"]:not(dialog):not([hidden])')) return;
      if (event.target instanceof HTMLInputElement && event.target.type === "search" && event.target.value) return;
      event.preventDefault();
      back?.();
    }
    window.addEventListener("keydown", handleEscape);
    return () => window.removeEventListener("keydown", handleEscape);
  }, [active, back]);
}
