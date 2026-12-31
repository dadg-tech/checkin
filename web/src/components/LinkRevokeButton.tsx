import { useState } from "react";
import { t } from "../lib/i18n.ts";
import { AlertDialog } from "../ui/AlertDialog.tsx";

export function LinkRevokeButton({ disabled, label, prompt, onConfirm }: {
  disabled: boolean;
  label: string;
  prompt: string;
  onConfirm: () => void;
}) {
  const [confirming, setConfirming] = useState(false);
  return <>
    <button type="button" className="inline-danger-btn" disabled={disabled} aria-haspopup="dialog"
      onClick={event => {
        event.currentTarget.focus({ preventScroll: true });
        setConfirming(true);
      }}>{label}</button>
    {confirming && <AlertDialog title={prompt} cancelLabel={t("TokenControls.cancel")} confirmLabel={label}
      onCancel={() => setConfirming(false)}
      onConfirm={() => { setConfirming(false); if (!disabled) onConfirm(); }} />}
  </>;
}
