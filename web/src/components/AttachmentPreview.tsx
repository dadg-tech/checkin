import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import type { Attachment } from "@shared/types";
import { t } from "../lib/i18n.ts";
import { syncTelegramBackButton } from "../lib/telegram.ts";
import { Dialog } from "../ui/Dialog.tsx";
import "./AttachmentSection.css";

const PREVIEW_HISTORY_KEY = "__checkinAttachmentPreview";
let previewHistorySequence = 0;

export function AttachmentPreview({ attachment, onClose }: { attachment: Attachment; onClose: () => void }) {
  const [failedUrl, setFailedUrl] = useState<string | null>(null);
  const failed = failedUrl === attachment.fileUrl;
  const closeButton = useRef<HTMLButtonElement>(null);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  const historyToken = useRef<number | null>(null);
  const pendingCleanup = useRef<number | null>(null);
  const cleanupTimer = useRef<number | null>(null);
  const dismissRequested = useRef(false);
  const finished = useRef(false);

  const finish = useCallback(() => {
    if (finished.current) return;
    finished.current = true;
    onCloseRef.current();
  }, []);

  const dismiss = useCallback(() => {
    if (dismissRequested.current || finished.current) return;
    const token = historyToken.current;
    if (token !== null && window.history.state?.[PREVIEW_HISTORY_KEY] === token) {
      dismissRequested.current = true;
      window.history.back();
      return;
    }
    finish();
  }, [finish]);

  useLayoutEffect(() => {
    if (typeof window === "undefined") return;
    let token = pendingCleanup.current;
    if (token !== null && window.history.state?.[PREVIEW_HISTORY_KEY] === token) {
      if (cleanupTimer.current !== null) window.clearTimeout(cleanupTimer.current);
      cleanupTimer.current = null;
      pendingCleanup.current = null;
    } else {
      token = ++previewHistorySequence;
      const previous = window.history.state && typeof window.history.state === "object" ? window.history.state : {};
      try {
        window.history.pushState({ ...previous, [PREVIEW_HISTORY_KEY]: token }, "");
      } catch {
        token = null;
      }
    }
    historyToken.current = token;
    dismissRequested.current = false;
    finished.current = false;
    const onPopState = () => {
      if (window.history.state?.[PREVIEW_HISTORY_KEY] === token) return;
      finish();
    };
    window.addEventListener("popstate", onPopState);
    return () => {
      window.removeEventListener("popstate", onPopState);
      if (historyToken.current === token) historyToken.current = null;
      if (token === null || dismissRequested.current || finished.current) return;
      pendingCleanup.current = token;
      cleanupTimer.current = window.setTimeout(() => {
        cleanupTimer.current = null;
        if (pendingCleanup.current !== token) return;
        pendingCleanup.current = null;
        if (window.history.state?.[PREVIEW_HISTORY_KEY] === token) window.history.back();
      }, 0);
    };
  }, [finish]);

  useEffect(() => syncTelegramBackButton(true, dismiss, 1), [dismiss]);

  return (
    <Dialog className="att-lightbox flex flex-col items-center justify-center gap-3" aria-label={attachment.originalName} initialFocus={closeButton}
      onDismiss={dismiss} onClick={event => { if (event.target === event.currentTarget) dismiss(); }}>
      <div className="att-lightbox-bar flex items-center justify-between gap-3">
        <span className="att-lightbox-title min-w-0 whitespace-nowrap">{attachment.originalName}</span>
        <a href={attachment.fileUrl + "?download=1"} tabIndex={0} className="att-lightbox-action min-h-tap shrink-0" download>
          {t("AttachmentSection.downloadOriginal")}
        </a>
        <button type="button" ref={closeButton} className="att-lightbox-action min-h-tap shrink-0" onClick={dismiss}>{t("AttachmentSection.close")}</button>
      </div>
      {failed ? (
        <p className="att-lightbox-status" role="status">{t("AttachmentSection.previewUnavailable")}</p>
      ) : (
        <img src={attachment.fileUrl} alt={attachment.originalName} className="att-lightbox-img"
          onError={() => setFailedUrl(attachment.fileUrl)} />
      )}
    </Dialog>
  );
}
