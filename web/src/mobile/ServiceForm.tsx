import { useEffect, useId, useRef, useState, type SubmitEvent, type ReactNode } from "react";
import { t } from "../lib/i18n.ts";
import { syncTelegramBackButton } from "../lib/telegram.ts";
import { MobileSheet } from "./ui.tsx";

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
  const confirmId = useId();
  const confirmation = useRef<HTMLDialogElement>(null);
  const [confirming, setConfirming] = useState(false);
  useEffect(() => {
    if (confirming) return syncTelegramBackButton(true, () => confirmation.current?.close(), 2);
  }, [confirming]);

  function requestClose() {
    if (busy) return;
    if (!dirty) onClose();
    else if (!confirmation.current?.open) {
      confirmation.current?.showModal();
      setConfirming(true);
    }
  }

  return <MobileSheet title={title} sub={sub} onClose={requestClose} busy={busy} className="mobile-service-sheet"
    submitAction={<button className="btn-primary" type="submit" form={formId} disabled={busy || disabled}>
      {busy ? t("ServiceForm.saving") : submitLabel}
    </button>}>
    <form className="mobile-service-form" id={formId} autoComplete="off" aria-busy={busy} onSubmit={onSubmit}>{children}</form>
    <dialog ref={confirmation} className="record-discard" aria-labelledby={confirmId}
      onClose={() => setConfirming(false)}>
      <h2 id={confirmId}>{t("ServiceForm.closeWithoutSaving")}</h2>
      <button type="button" onClick={() => confirmation.current?.close()}>{t("ServiceForm.keepEditing")}</button>
      <button type="button" data-discard onClick={onClose}>{t("ServiceForm.discard")}</button>
    </dialog>
  </MobileSheet>;
}
