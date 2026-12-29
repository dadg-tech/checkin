import { useEffect, useSyncExternalStore, type ReactNode } from "react";
import { SheetNotice } from "../components/DraggableSheet.tsx";
import type { ExpenseFeedbackStore } from "../components/ExpenseFeedback.ts";
import { ToastPill } from "../components/ToastPill.tsx";
import { currentMonthIso } from "../lib/date.ts";
import { monthlyComparison } from "../lib/monthly-norm.ts";
import { usePushOffer } from "./usePushOffer.ts";
import { useSummaryQuery } from "../lib/queries.ts";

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
  useEffect(() => {
    const onDismiss = !sheetOpen ? toast?.onDismiss : undefined;
    if (!onDismiss) return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing || event.key !== "Escape") return;
      if (document.querySelector('dialog[open], [role="menu"], [role="dialog"][data-open="true"], :popover-open')) return;
      const active = document.activeElement;
      if (!(active instanceof Element) || !active.closest(".toast-pill")) return;
      event.preventDefault();
      onDismiss();
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [sheetOpen, toast?.onDismiss]);
  // Reuse the overview's refresh without restarting the success message timer.
  const month = currentMonthIso();
  const compare = feedbackToast?.saved?.date.slice(0, 7) === month;
  const summary = useSummaryQuery(month, compare);
  const comparison = compare && summary.data &&
    (!summary.isStale || summary.data.recentExpenses?.some(row => row.id === feedbackToast?.saved?.id))
    ? monthlyComparison(summary.data) : null;
  const visible = toast && comparison ? { ...toast, message: `${toast.message} · ${comparison}` } : toast;
  return <ToastPill toast={sheetOpen ? null : visible} />;
}
