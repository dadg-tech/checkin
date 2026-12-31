import { t } from "../../lib/i18n.ts";
import { useCallback, useState, type ChangeEvent } from "react";
import { AttachmentPreview } from "../../components/AttachmentPreview.tsx";
import type { Attachment } from "@shared/types";
import { useGarageAccess } from "../../lib/garage-access.tsx";
import { formatDateRu } from "../../lib/date.ts";
import { getErrorMessage } from "../../lib/api.ts";
import {
  useAttachmentsQuery,
  useCarQuery,
  useDeleteAttachmentMutation,
  useUploadAttachmentMutation,
} from "../../lib/queries.ts";
import { formatFileSizeRu } from "../../lib/file-size.ts";
import { MobileExpenseReceiptActions } from "./sheet/MobileExpenseReceiptActions.tsx";
import { BeforeAfterSlider } from "../../components/BeforeAfterSlider.tsx";
import { Icon } from "../../ui/Icon.tsx";
import "../../components/AttachmentSection.css";

const MAX_ATTACHMENT_BYTES = 10 * 1024 * 1024;
const ALLOWED_TYPES = new Set(["image/jpeg", "image/png", "image/webp", "application/pdf"]);

interface AttachmentSectionProps {
  target: { expenseId: number } | { serviceLogId: number };
  label?: string;
  mobileRecord?: boolean;
  comparison?: { title: string; date: string };
  onNotify?: (message: string) => void;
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
          <div className="att-list flex flex-col">
            {items.map((att) => {
              const isImage = att.contentType.startsWith("image/");
              return (
                <div key={att.id} className="att-item flex items-center flex-wrap gap-2 relative">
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
                      <Icon name="document" size={20} />
                      <span>PDF</span>
                    </a>
                  )}
                  <div className="att-info flex flex-col">
                    {isImage ? (
                      <button
                        type="button"
                        className="att-name-btn min-h-tap whitespace-nowrap"
                        onClick={() => setPreview(att)}
                      >
                        {att.originalName}
                      </button>
                    ) : (
                      <a
                        href={att.fileUrl}
                        download
                        className="att-name-btn min-h-tap whitespace-nowrap"
                      >
                        {att.originalName}
                      </a>
                    )}
                    <span className="att-meta tnum">{formatFileSizeRu(att.sizeBytes)}</span>
                  </div>
                  {!canEdit ? null : confirmDeleteId === att.id ? (
                    <div className="att-confirm-actions flex-wrap inline-flex items-center gap-2">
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
            <button type="button" className="sheet-retry-btn min-h-tap shrink-0" disabled={query.isFetching}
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
          <div className="car-photo-actions flex items-center justify-between gap-2">
            <label className="upload-label-btn btn-control">
              <Icon name="clip" size={15} />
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
