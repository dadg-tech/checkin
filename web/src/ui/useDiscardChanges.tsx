import { useContext, useEffect, useState } from "react";
import { useEventCallback } from "usehooks-ts";
import { SheetPresence } from "../components/SheetHost.ts";
import { t } from "../lib/i18n.ts";
import { syncTelegramBackButton } from "../lib/telegram.ts";
import { AlertDialog } from "./AlertDialog.tsx";

export function useSheetTelegramBack(onBack: () => void, active = true) {
  const visible = useContext(SheetPresence)?.open ?? true;
  const back = useEventCallback(onBack);
  useEffect(() => {
    if (visible && active) return syncTelegramBackButton(true, back, 1);
  }, [active, visible, back]);
}

export function useDiscardChanges({ dirty, onClose, open = true, busy = false, telegram = false, onKeepEditing }: {
  dirty: boolean;
  onClose: () => void;
  onKeepEditing?: () => void;
  open?: boolean;
  busy?: boolean;
  /** Raw sheets only. MobileSheet registers its own Back handler. */
  telegram?: boolean;
}) {
  const active = (useContext(SheetPresence)?.open ?? true) && open;
  const [pending, setPending] = useState<{ action: () => void }>();
  const requestLeave = useEventCallback((action: () => void) => {
    if (!active || busy) return;
    if (!dirty) action();
    else setPending({ action });
  });
  const requestClose = useEventCallback(() => requestLeave(onClose));
  const keepEditing = useEventCallback(() => {
    setPending(undefined);
    if (onKeepEditing) requestAnimationFrame(onKeepEditing);
  });
  useSheetTelegramBack(requestClose, active && telegram);
  useEffect(() => {
    if (!active || !dirty) setPending(undefined);
    else if (pending) return syncTelegramBackButton(true, keepEditing, 2);
  }, [active, dirty, pending, keepEditing]);
  const discardDialog = active && dirty && pending && <AlertDialog
    title={t("ServiceForm.closeWithoutSaving")} cancelLabel={t("ServiceForm.keepEditing")}
    confirmLabel={t("ServiceForm.discard")} onCancel={keepEditing}
    onConfirm={() => { setPending(undefined); if (!busy) pending.action(); }} />;
  return { requestClose, requestLeave, discardDialog };
}
