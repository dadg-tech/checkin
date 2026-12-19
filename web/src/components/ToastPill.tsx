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
  return (
    <div
      className="toast-pill"
      data-show={toast !== null}
      role="status"
      aria-live="polite"
      aria-hidden={toast === null}
    >
      {toast?.success && <span className="saved-check"><Icon name="check" size={16} /></span>}
      <span className="toast-message">{toast?.message ?? ""}</span>
      {toast?.actionLabel && toast.onAction ? (
        <button type="button" className="toast-action-btn" onClick={toast.onAction}>
          {toast.actionLabel}
        </button>
      ) : null}
      {toast?.onDismiss && (
        <button type="button" className="toast-dismiss" aria-label={t("ToastPill.dismissNotification")} onClick={toast.onDismiss}>
          <Icon name="close" size={18} />
        </button>
      )}
    </div>
  );
}
