import { useMotion } from "../lib/motion/MotionProvider.tsx";
import { spring } from "../lib/motion/presets.ts";
import { t } from "../lib/i18n.ts";
import { Icon } from "./Icons.tsx";

export interface ToastState {
  message: string;
  actionLabel?: string;
  onAction?: () => void;
  success?: boolean;
  onDismiss?: () => void;
}

interface ToastPillProps {
  toast: ToastState | null;
}

export function ToastPill({ toast }: ToastPillProps) {
  const m = useMotion();
  const content = toast && <>
    {toast.success && <span className="saved-check">
      {m ? <svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true">
        <m.path d="M3 8l3 3 7-7" stroke="currentColor" strokeWidth="2" strokeLinecap="round"
          initial={{ pathLength: 0 }} animate={{ pathLength: 1 }} transition={{ duration: .22 }} />
      </svg> : <Icon name="check" size={16} />}
    </span>}
    <span className="toast-message">{toast.message}</span>
    {toast.actionLabel && toast.onAction && (
      <button type="button" className="toast-action-btn" onClick={toast.onAction}>{toast.actionLabel}</button>
    )}
    {toast.onDismiss && (
      <button type="button" className="toast-dismiss" aria-label={t("ToastPill.dismissNotification")} onClick={toast.onDismiss}>
        <Icon name="close" size={18} />
      </button>
    )}
  </>;
  return (
    <div role="status" aria-live="polite" aria-atomic="true" inert={!toast}>
      {m ? <m.Layer>
        <m.AnimatePresence initial={false}>
          {toast && <m.div className="toast-pill"
            initial={{ opacity: 0, y: 24, scale: .96 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: 12, transition: { duration: .15 } }}
            transition={spring.snappy}>{content}</m.div>}
        </m.AnimatePresence>
      </m.Layer> : toast && <div className="toast-pill">{content}</div>}
    </div>
  );
}
