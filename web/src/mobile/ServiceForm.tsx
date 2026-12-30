import { useEffect, useId, useState, type SubmitEvent, type ReactNode } from "react";
import { t } from "../lib/i18n.ts";
import { syncTelegramBackButton } from "../lib/telegram.ts";
import { AlertDialog } from "../ui/AlertDialog.tsx";
import { MobileSheet } from "./ui.tsx";

export const serviceField = "mobile-service-field grid min-w-0 gap-1 text-caption text-secondary font-[number:var(--weight-semibold)]";
export const serviceHint = "mobile-service-hint text-secondary text-caption leading-[1.4] wrap-anywhere";

export function ServiceForm({ title, sub, onClose, onSubmit, submitLabel, busy, disabled, dirty, children }: {
  title: string;
  sub?: string;
  onClose: () => void;
  onSubmit: (event: SubmitEvent<HTMLFormElement>) => void;
  submitLabel: string;
  busy: boolean;
  disabled: boolean;
  dirty: boolean;
  children: ReactNode;
}) {
  const formId = useId();
  const [confirming, setConfirming] = useState(false);
  useEffect(() => {
    if (confirming) return syncTelegramBackButton(true, () => setConfirming(false), 2);
  }, [confirming]);

  function requestClose() {
    if (busy) return;
    if (!dirty) onClose();
    else setConfirming(true);
  }

  return <MobileSheet title={title} sub={sub} onClose={requestClose} busy={busy} className="mobile-service-sheet"
    submitAction={<button className="btn-primary" type="submit" form={formId} disabled={busy || disabled}>
      {busy ? t("ServiceForm.saving") : submitLabel}
    </button>}>
    <form className="mobile-service-form grid grid-cols-1 gap-2.5" id={formId} autoComplete="off" aria-busy={busy} onSubmit={onSubmit}>{children}</form>
    {confirming && <AlertDialog title={t("ServiceForm.closeWithoutSaving")} cancelLabel={t("ServiceForm.keepEditing")}
      confirmLabel={t("ServiceForm.discard")} onCancel={() => setConfirming(false)} onConfirm={onClose} />}
  </MobileSheet>;
}
