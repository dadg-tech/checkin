import { createContext, useContext, useEffect, useLayoutEffect, useRef } from "react";
import { Toaster, toast } from "sonner";
import { t } from "../lib/i18n.ts";
import { GlassSurface } from "./GlassSurface.tsx";
import { Icon } from "./Icon.tsx";

export interface ToastState {
  message: string;
  actionLabel?: string;
  onAction?: () => void;
  success?: boolean;
  onDismiss?: () => void;
  onSwipe?: () => void;
}

// Keep car-specific messages and actions in the live workspace, out of Sonner's global history.
const Notice = createContext<ToastState | null>(null);

function Pill() {
  const notice = useContext(Notice);
  if (!notice) return null;
  const dismiss = notice.onDismiss ?? notice.onSwipe;
  return <GlassSurface variant="pill" className="toast-pill" role="status" aria-atomic="true"
    data-success={notice.success ? "" : undefined}
    onKeyDown={event => {
      if (event.key === "Escape" && !event.defaultPrevented && !event.nativeEvent.isComposing && dismiss) {
        event.preventDefault();
        dismiss();
      }
    }}>
    {notice.success && <span className="saved-check inline-grid shrink-0 place-items-center"><Icon name="check" size={16} /></span>}
    <span className="toast-message">{notice.message}</span>
    {notice.actionLabel && notice.onAction && (
      <button type="button" className="toast-action-btn min-h-tap shrink-0" onClick={notice.onAction}>{notice.actionLabel}</button>
    )}
    {notice.onDismiss && (
      <button type="button" className="toast-dismiss grid place-items-center shrink-0" aria-label={t("ToastPill.dismissNotification")} onClick={notice.onDismiss}>
        <Icon name="close" size={18} />
      </button>
    )}
  </GlassSurface>;
}

export default function Toast({ id, notice }: { id: string; notice: ToastState | null }) {
  const active = notice !== null;
  const dismiss = notice?.onDismiss ?? notice?.onSwipe;
  const dismissible = !!dismiss;
  const swipe = useRef(dismiss);
  useLayoutEffect(() => {
    swipe.current = dismiss;
    return () => { swipe.current = undefined; };
  }, [dismiss]);

  useEffect(() => {
    if (!active) return;
    // Workspace timers include time spent behind a sheet and survive summary refreshes.
    toast.custom(() => <Pill />, {
      id, toasterId: id, duration: Infinity, dismissible,
      onDismiss: event => { if (!event.delete) swipe.current?.(); },
    });
    return () => { toast.dismiss(id); };
  }, [id, active, dismissible]);

  if (!active) return null;
  return <Notice.Provider value={notice}>
    <Toaster id={id} className="workspace-toasts" position="bottom-center"
      customAriaLabel={t("ToastPill.notifications")} swipeDirections={["bottom", "left", "right"]} />
  </Notice.Provider>;
}
