import { t } from "../lib/i18n.ts";
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ChangeEvent } from "react";
import { createPortal } from "react-dom";
import type { Attachment } from "@shared/types";
import { useGarageAccess } from "../lib/garage-access.tsx";
import { formatDateRu } from "../lib/date.ts";
import { getErrorMessage } from "../lib/api.ts";
import {
  useAttachmentsQuery,
  useCarQuery,
  useDeleteAttachmentMutation,
  useUploadAttachmentMutation,
} from "../lib/queries.ts";
import { formatFileSizeRu } from "../lib/file-size.ts";
import { syncTelegramBackButton } from "../lib/telegram.ts";
import { MobileExpenseReceiptActions } from "../features/expenses/sheet/MobileExpenseReceiptActions.tsx";
import { BeforeAfterSlider } from "./BeforeAfterSlider.tsx";
import { DocumentIcon, PaperclipIcon } from "./Icons.tsx";
import "./AttachmentSection.css";

const MAX_ATTACHMENT_BYTES = 10 * 1024 * 1024;
const ALLOWED_TYPES = new Set(["image/jpeg", "image/png", "image/webp", "application/pdf"]);
const PREVIEW_HISTORY_KEY = "__checkinAttachmentPreview";
let previewHistorySequence = 0;

interface AttachmentSectionProps {
  target: { expenseId: number } | { serviceLogId: number };
  label?: string;
  mobileRecord?: boolean;
  comparison?: { title: string; date: string };
  onNotify?: (message: string) => void;
}

export function AttachmentPreview({ attachment, onClose }: { attachment: Attachment; onClose: () => void }) {
  const [failedUrl, setFailedUrl] = useState<string | null>(null);
  const failed = failedUrl === attachment.fileUrl;
  const closeButton = useRef<HTMLButtonElement>(null);
  const downloadLink = useRef<HTMLAnchorElement>(null);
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

  useLayoutEffect(() => {
    const opener = document.activeElement;
    const close = closeButton.current;
    const download = downloadLink.current;
    close?.focus({ preventScroll: true });
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        dismiss();
      } else if (event.key === "Tab") {
        event.preventDefault();
        event.stopPropagation();
        (document.activeElement === close ? download : close)?.focus({ preventScroll: true });
      }
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => {
      window.removeEventListener("keydown", onKeyDown, true);
      if (opener instanceof HTMLElement && opener.isConnected) opener.focus({ preventScroll: true });
    };
  }, [dismiss]);

  if (typeof document === "undefined") return null;
  return createPortal(
    <div className="att-lightbox" role="dialog" aria-modal="true" aria-label={attachment.originalName} onClick={dismiss}>
      <div className="att-lightbox-bar" onClick={(event) => event.stopPropagation()}>
        <span className="att-lightbox-title">{attachment.originalName}</span>
        <a ref={downloadLink} href={attachment.fileUrl + "?download=1"} className="att-lightbox-action" download>
          {t("AttachmentSection.downloadOriginal")}
        </a>
        <button type="button" ref={closeButton} className="att-lightbox-action" onClick={dismiss}>{t("AttachmentSection.close")}</button>
      </div>
      {failed ? (
        <p className="att-lightbox-status" role="status">{t("AttachmentSection.previewUnavailable")}</p>
      ) : (
        <img src={attachment.fileUrl} alt={attachment.originalName} className="att-lightbox-img"
          onClick={(event) => event.stopPropagation()} onError={() => setFailedUrl(attachment.fileUrl)} />
      )}
    </div>,
    document.body,
  );
}

export function AttachmentSection({
  target,
  label = t("AttachmentSection.receiptsAndDocuments"),
  mobileRecord = false,
  comparison,
  onNotify,
}: AttachmentSectionProps) {
  const { manageCar: canEdit } = useGarageAccess();
  const [errorText, setErrorText] = useState<string | null>(null);
  const [compare, setCompare] = useState(false);
  const car = useCarQuery();
  const [preview, setPreview] = useState<Attachment | null>(null);
  const closePreview = useCallback(() => setPreview(null), []);
  const [confirmDeleteId, setConfirmDeleteId] = useState<number | null>(null);

  const query = useAttachmentsQuery(target, true);
  const upload = useUploadAttachmentMutation();
  const remove = useDeleteAttachmentMutation();

  function handleFileChange(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (file) void addAttachment(file);
  }

  async function addAttachment(file: File) {
    if (file.type && !ALLOWED_TYPES.has(file.type)) {
      setErrorText(t("AttachmentSection.onlyPhotosJPEGPNGWebPAndPDFsAre"));
      return;
    }
    if (file.size > MAX_ATTACHMENT_BYTES) {
      setErrorText(t("AttachmentSection.maximumFileSizeIs10MB"));
      return;
    }
    setErrorText(null);
    try {
      await upload.mutateAsync({ file, target });
      onNotify?.(t("AttachmentSection.fileAttached"));
    } catch (err) {
      setErrorText(getErrorMessage(err));
    }
  }

  async function handleDelete(id: number) {
    setErrorText(null);
    try {
      await remove.mutateAsync(id);
      setConfirmDeleteId(null);
      if (preview?.id === id) {
        setPreview(null);
      }
      onNotify?.(t("AttachmentSection.fileDeleted"));
    } catch (err) {
      setErrorText(getErrorMessage(err));
    }
  }

  const items = query.data?.items ?? [];
  const imageItems = items.filter(item => item.contentType.startsWith("image/"))
    .sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id - b.id);

  if (!canEdit && query.data && !items.length) return null;

  return (
    <div className={mobileRecord ? "field record-receipt" : undefined}>
      <div className={mobileRecord ? "field-label" : "form-group-label"}>{label}</div>
      {canEdit && mobileRecord && <MobileExpenseReceiptActions onSelect={(file) => void addAttachment(file)} disabled={upload.isPending} />}
      <div className="form-group">
        {items.length > 0 ? (
          <div className="att-list">
            {items.map((att) => {
              const isImage = att.contentType.startsWith("image/");
              return (
                <div key={att.id} className="att-item">
                  {isImage ? (
                    <button
                      type="button"
                      className="att-thumb-btn"
                      onClick={() => setPreview(att)}
                      aria-label={t("AttachmentSection.openOriginalName", { originalName: att.originalName })}
                    >
                      <img src={att.fileUrl} alt={att.originalName} className="att-thumb-img" loading="lazy" />
                    </button>
                  ) : (
                    <a
                      href={att.fileUrl}
                      download
                      className="att-thumb-btn att-doc-tile"
                      aria-label={t("AttachmentSection.downloadOriginalName", { originalName: att.originalName })}
                    >
                      <DocumentIcon size={20} />
                      <span>PDF</span>
                    </a>
                  )}
                  <div className="att-info">
                    {isImage ? (
                      <button
                        type="button"
                        className="att-name-btn"
                        onClick={() => setPreview(att)}
                      >
                        {att.originalName}
                      </button>
                    ) : (
                      <a
                        href={att.fileUrl}
                        download
                        className="att-name-btn"
                      >
                        {att.originalName}
                      </a>
                    )}
                    <span className="att-meta tnum">{formatFileSizeRu(att.sizeBytes)}</span>
                  </div>
                  {!canEdit ? null : confirmDeleteId === att.id ? (
                    <div className="att-confirm-actions">
                      <button
                        type="button"
                        className="att-text-btn"
                        disabled={remove.isPending}
                        onClick={() => setConfirmDeleteId(null)}
                      >
                        {t("AttachmentSection.cancel")}
                      </button>
                      <button
                        type="button"
                        className="inline-danger-btn"
                        disabled={remove.isPending}
                        onClick={() => void handleDelete(att.id)}
                      >
                        {t("AttachmentSection.delete")}
                      </button>
                    </div>
                  ) : (
                    <button
                      type="button"
                      className="inline-danger-btn"
                      disabled={remove.isPending}
                      onClick={() => setConfirmDeleteId(att.id)}
                    >
                      {t("AttachmentSection.delete")}
                    </button>
                  )}
                </div>
              );
            })}
          </div>
        ) : query.isLoading ? (
          <div className="att-empty" role="status">{t("AttachmentSection.loadingAttachments")}</div>
        ) : query.isError ? (
          <div className="sheet-error-box" role="alert">
            {t("AttachmentSection.couldNotLoadAttachments")}
            <button type="button" className="sheet-retry-btn" disabled={query.isFetching}
              onClick={() => void query.refetch()}>{t("AttachmentSection.retry")}</button>
          </div>
        ) : null}

        {imageItems.length >= 2 && <>
          <button type="button" className="before-after-toggle" aria-expanded={compare} onClick={() => setCompare(value => !value)}>
            {t("AttachmentSection.compareBeforeAndAfter")}
          </button>
          {compare && <BeforeAfterSlider key={"expenseId" in target ? `expense-${target.expenseId}` : `work-${target.serviceLogId}`} images={imageItems.map(item => ({
            id: item.id, label: item.originalName, url: item.fileUrl,
          }))} title={comparison?.title || label} carName={car.data?.name}
            dateLabel={comparison?.date ? formatDateRu(comparison.date, 0) : undefined} />}
        </>}
        {canEdit && !mobileRecord && <>
          <div className="car-photo-actions">
            <label className="upload-label-btn btn-control">
              <PaperclipIcon size={15} />
              <span>{upload.isPending ? t("AttachmentSection.uploading") : t("AttachmentSection.attachAReceiptOrPDF")}</span>
              <input
                type="file"
                accept="image/jpeg,image/png,image/webp,application/pdf"
                className="sr-only"
                disabled={upload.isPending}
                onChange={(e) => void handleFileChange(e)}
              />
            </label>
          </div>
          <p className="att-empty">
            {t("AttachmentSection.useThisForReceiptsEstimatesAndWorkOrders")}
          </p>
        </>}
      </div>

      {errorText ? (
        <div className="sheet-error-box" role="alert" style={{ marginTop: "8px" }}>
          <span>{errorText}</span>
        </div>
      ) : null}

      {preview && <AttachmentPreview key={preview.id} attachment={preview} onClose={closePreview} />}
    </div>
  );
}
