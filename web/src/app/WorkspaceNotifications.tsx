import { lazy, Suspense, useEffect, useId, useState, useSyncExternalStore, type ReactNode } from "react";
import type { ToastState } from "../ui/Toast.tsx";
import { Icon } from "../ui/Icon.tsx";
import { t } from "../lib/i18n.ts";
import { SheetNotice } from "../ui/Sheet.tsx";
import type { ExpenseFeedbackStore } from "../components/ExpenseFeedback.ts";
import { currentMonthIso } from "../lib/date.ts";
import { monthlyComparison } from "../lib/monthly-norm.ts";
import { usePushOffer } from "./usePushOffer.ts";
import { useSummaryQuery } from "../lib/queries.ts";

// A first sheet can open offline before the notification chunk has been cached.
const Toast = lazy(async () => {
  try {
    return await import("../ui/Toast.tsx");
  } catch {
    return { default: OfflineToast };
  }
});

function OfflineToast({ notice }: { id: string; notice: ToastState | null }) {
  if (!notice) return null;
  const dismiss = notice.onDismiss ?? notice.onSwipe;
  return <div className="toast-pill" role="status">
    <span className="toast-message">{notice.message}</span>
    {notice.actionLabel && notice.onAction &&
      <button type="button" className="toast-action-btn min-h-tap shrink-0" onClick={notice.onAction}>{notice.actionLabel}</button>}
    {dismiss && <button type="button" className="toast-dismiss grid place-items-center shrink-0"
      aria-label={t("ToastPill.dismissNotification")} onClick={dismiss}>
      <Icon name="close" size={18} />
    </button>}
  </div>;
}

interface NotificationProps {
  feedback: ExpenseFeedbackStore;
  sheetOpen: boolean;
}

export function useFeedbackVisible(feedback: ExpenseFeedbackStore) {
  return useSyncExternalStore(feedback.subscribe, () => !!feedback.getSnapshot());
}

export function WorkspaceSheetNotice({ feedback, sheetOpen, children }: NotificationProps & { children: ReactNode }) {
  const notice = useSyncExternalStore(feedback.subscribe, () => {
    const toast = feedback.getSnapshot();
    return sheetOpen && !toast?.onAction && !toast?.success ? toast?.message : undefined;
  });
  return <SheetNotice.Provider value={notice}>{children}</SheetNotice.Provider>;
}

export function WorkspaceToast({ feedback, sheetOpen, userId, canOfferPush, installed }: NotificationProps & {
  userId: number;
  canOfferPush: boolean;
  installed: boolean;
}) {
  const pushOffer = usePushOffer(userId, canOfferPush, installed);
  const feedbackToast = useSyncExternalStore(feedback.subscribe, feedback.getSnapshot);
  const toast = feedbackToast ?? pushOffer;
  const id = useId();
  // Warm the save notification after the first sheet paint, outside the opener's flushSync.
  const [prepared, setPrepared] = useState(false);
  useEffect(() => {
    if (!sheetOpen || prepared) return;
    let frame = requestAnimationFrame(() => {
      frame = requestAnimationFrame(() => setPrepared(true));
    });
    return () => cancelAnimationFrame(frame);
  }, [sheetOpen, prepared]);
  // Reuse the overview's refresh without restarting the success message timer.
  const month = currentMonthIso();
  const compare = feedbackToast?.saved?.date.slice(0, 7) === month;
  const summary = useSummaryQuery(month, compare);
  const comparison = compare && summary.data &&
    (!summary.isStale || summary.data.recentExpenses?.some(row => row.id === feedbackToast?.saved?.id))
    ? monthlyComparison(summary.data) : null;
  const visible = toast && comparison ? { ...toast, message: `${toast.message} · ${comparison}` } : toast;
  if (sheetOpen ? !prepared : !visible) return null;
  return <Suspense fallback={null}>
    <Toast id={id} notice={sheetOpen ? null : visible} />
  </Suspense>;
}
