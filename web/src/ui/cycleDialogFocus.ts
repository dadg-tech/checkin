import { tabbable } from "tabbable";

export function cycleDialogFocus(event: Pick<KeyboardEvent, "preventDefault" | "shiftKey">, dialog: HTMLElement) {
  const controls = tabbable(dialog);
  const index = controls.findIndex(control => control === document.activeElement);
  if (index !== -1 && (event.shiftKey ? index > 0 : index < controls.length - 1)) return;
  event.preventDefault();
  const target = event.shiftKey ? controls.at(-1) : controls[0];
  if (target) target.focus();
  else dialog.focus({ preventScroll: true });
}
