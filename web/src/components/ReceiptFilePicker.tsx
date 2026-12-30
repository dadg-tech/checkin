import { t } from "../lib/i18n.ts";
import { lazy, Suspense, useCallback, useEffect, useId, useRef, useState } from "react";
import type { ReceiptAIResult, ReceiptDraft } from "@shared/types";
import { ApiError, getErrorMessage } from "../lib/api.ts";
import { useCarScope } from "../lib/car-scope.ts";
import { useAssistantStatusQuery } from "../lib/queries.ts";
import { isValidIsoDate } from "../lib/date.ts";
import { openTelegramQrScanner } from "../lib/telegram.ts";
import { Icon } from "../ui/Icon.tsx";
import { MobileExpenseReceiptActions } from "../features/expenses/sheet/MobileExpenseReceiptActions.tsx";

const QrScannerPanel = lazy(() => import("../features/expenses/sheet/QrScannerPanel.tsx").then(m => ({ default: m.QrScannerPanel })));
const MAX_ATTACHMENT_BYTES = 10 * 1024 * 1024;
const allowedTypes = ["image/jpeg", "image/png", "image/webp", "application/pdf"];

type RecognitionSource = "photo" | "qr";
type ApplyReceipt = (fields: RecognizedReceiptFields, signal: AbortSignal) => void | Promise<void>;
const statementMessage = t("ReceiptFilePicker.thisIsABankStatementUploadItUnder");

export interface RecognizedReceiptFields extends Omit<ReceiptDraft, "source"> {
  source: RecognitionSource;
  ai?: ReceiptAIResult;
}

export function needsReceiptSplit(fields: RecognizedReceiptFields) {
  return Boolean(fields.items?.length || fields.needsReview);
}

export type ReceiptStatus =
  | { kind: "idle" }
  | { kind: "unverified"; localFile: File; confirm: () => void }
  | { kind: "reading"; mode: RecognitionSource; localFile?: File; previous?: RecognizedReceiptFields }
  | { kind: "review"; fields: RecognizedReceiptFields }
  | { kind: "failed"; message: string };

function normalizeRecognizedFields(
  draft: ReceiptDraft,
  fallbackSource: RecognitionSource,
): RecognizedReceiptFields {
  return {
    amountKopecks:
      draft.amountKopecks !== null && Number.isSafeInteger(draft.amountKopecks) && draft.amountKopecks > 0
        ? draft.amountKopecks
        : null,
    date: draft.date !== null && isValidIsoDate(draft.date) ? draft.date : null,
    source: draft.source === "qr" ? "qr" : fallbackSource,
    ofdFiscalKey: draft.ofdFiscalKey,
    items: draft.items,
    needsReview: draft.needsReview,
    ocrText: draft.ocrText,
  };
}

export function useReceiptFile(enableAI = false, recognizeAmount = true) {
  const { api } = useCarScope();
  const [file, setFile] = useState<File | null>(null);
  const [status, setStatus] = useState<ReceiptStatus>({ kind: "idle" });
  const canRefine = enableAI && status.kind === "review" && status.fields.source === "photo" && !!status.fields.ocrText;
  const aiStatus = useAssistantStatusQuery(canRefine);
  const aiAvailable = enableAI && aiStatus.data?.receiptAIAvailable === true;
  const [selectionError, setSelectionError] = useState("");
  const [qrFallback, setQrFallback] = useState<{ apply: ApplyReceipt; controller: AbortController } | null>(null);
  // The code only belongs to this open form. ReceiptStatus can survive dismissal.
  const [failedQr, setFailedQr] = useState<{ text: string; apply: ApplyReceipt } | null>(null);
  const scan = useRef<AbortController | null>(null);

  const cancel = useCallback(() => {
    scan.current?.abort();
    scan.current = null;
  }, []);

  const clear = useCallback(() => {
    cancel();
    setQrFallback(null);
    setFailedQr(null);
    setFile(null);
    setStatus({ kind: "idle" });
    setSelectionError("");
  }, [cancel]);

  useEffect(() => cancel, [cancel]);

  async function recognize(
    mode: RecognitionSource,
    { signal }: AbortController,
    request: (signal: AbortSignal) => Promise<ReceiptDraft>,
    apply: ApplyReceipt,
    qrText?: string,
  ) {
    if (signal.aborted) {
      return;
    }
    setStatus({ kind: "reading", mode });
    try {
      const recognized = await request(signal);
      if (signal.aborted) {
        return;
      }
      const fields = normalizeRecognizedFields(recognized, mode);
      await apply(fields, signal);
      if (signal.aborted) return;
      setStatus({ kind: "review", fields });
    } catch (error) {
      if (!signal.aborted) {
        if (error instanceof ApiError && error.code === "bank_statement") {
          setFile(null);
          setStatus({ kind: "failed", message: statementMessage });
          return;
        }
        const fallback = mode === "qr"
          ? t("ReceiptFilePicker.uploadAReceiptPhotoOrEnterTheAmount")
          : t("ReceiptFilePicker.enterTheAmountAndDateManually");
        if (qrText) setFailedQr({ text: qrText, apply });
        setStatus({ kind: "failed", message: `${getErrorMessage(error)} ${fallback}` });
      }
    } finally {
      if (scan.current?.signal === signal) {
        scan.current = null;
      }
    }
  }

  async function select(next: File, apply: ApplyReceipt) {
    const error = attachmentError(next);
    setSelectionError(error);
    if (error) {
      return;
    }

    cancel();
    setFailedQr(null);
    setFile(null);
    setStatus({ kind: "reading", mode: "photo", localFile: next });
    const controller = new AbortController();
    scan.current = controller;
    const upload = () => {
      if (controller.signal.aborted) return;
      scan.current = controller;
      setFile(next);
      if (!recognizeAmount) {
        scan.current = null;
        setStatus({ kind: "idle" });
        return;
      }
      return recognize("photo", controller, (signal) => api.recognizeReceipt(next, signal, enableAI), apply);
    };

    try {
      const kind = await inspectDocument(next);
      if (controller.signal.aborted) return;
      if (kind === "statement") {
        if (scan.current === controller) scan.current = null;
        setStatus({ kind: "failed", message: statementMessage });
        return;
      }
      if (kind === "unreadable") {
        if (scan.current === controller) scan.current = null;
        setStatus({ kind: "unverified", localFile: next, confirm: upload });
        return;
      }
    } catch {
      if (scan.current === controller) scan.current = null;
      if (!controller.signal.aborted) setStatus({ kind: "failed", message: t("ReceiptFilePicker.couldNotCheckTheFileChooseItAgain") });
      return;
    }
    return upload();
  }

  function scanQr(apply: ApplyReceipt) {
    cancel();
    setFailedQr(null);
    setQrFallback(null);
    const controller = new AbortController();
    scan.current = controller;
    setSelectionError("");
    setStatus((current) => current.kind === "failed" ? { kind: "idle" } : current);

    const opened = openTelegramQrScanner((text) => {
      void recognize("qr", controller, (signal) => api.parseReceiptQR(text, signal), apply, text);
    });
    if (!opened) {
      // Browser and desktop fallback: lazy-loaded BarcodeDetector camera with a manual QR text input.
      setQrFallback({ apply, controller });
    }
  }

  function submitQrFallback(text: string) {
    const pending = qrFallback;
    if (!pending) return;
    setQrFallback(null);
    if (!pending.controller.signal.aborted) {
      void recognize("qr", pending.controller, (signal) => api.parseReceiptQR(text, signal), pending.apply, text);
    }
  }

  function retryQr() {
    if (!failedQr || scan.current) return;
    const { text, apply } = failedQr;
    const controller = new AbortController();
    scan.current = controller;
    setFailedQr(null);
    void recognize("qr", controller, signal => api.parseReceiptQR(text, signal), apply, text);
  }

  function cancelQrFallback() {
    setQrFallback(null);
    cancel();
  }

  async function refine(text: string, apply: ApplyReceipt) {
    if (!aiAvailable || status.kind !== "review" || !status.fields.ocrText || scan.current) return;
    const previous = status;
    const controller = new AbortController();
    scan.current = controller;
    setSelectionError("");
    setStatus({ kind: "reading", mode: "photo", previous: previous.fields });
    try {
      const draft = await api.recognizeReceiptAI({ consent: true, text: text.trim() }, controller.signal);
      if (controller.signal.aborted) return;
      const fields = { ...normalizeRecognizedFields(draft, "photo"), ai: draft };
      await apply(fields, controller.signal);
      if (!controller.signal.aborted) setStatus({ kind: "review", fields });
    } catch (error) {
      if (!controller.signal.aborted) {
        setStatus(previous);
        setSelectionError(error instanceof ApiError ? error.message : getErrorMessage(error));
      }
    } finally {
      if (scan.current === controller) scan.current = null;
    }
  }

  function restore(previous: { file: File | null; status: ReceiptStatus }) {
    cancel();
    setFailedQr(null);
    setQrFallback(null);
    setFile(previous.file);
    setStatus(previous.status.kind === "reading" ? { kind: "idle" } : previous.status);
    setSelectionError("");
  }

  return { file, status, selectionError, clear, select, scanQr, qrFallback, submitQrFallback, cancelQrFallback,
    retryQr: failedQr ? retryQr : undefined, restore, refine, aiAvailable, aiProvider: aiStatus.data?.provider };
}

async function inspectDocument(file: File, onPages?: (count: number) => void) {
  if (file.type !== "application/pdf" && !/\.pdf$/i.test(file.name) && await file.slice(0, 5).text() !== "%PDF-") return "other";
  const { inspectReceiptPdf } = await import("../lib/bank-pdf.ts");
  return inspectReceiptPdf(new Uint8Array(await file.arrayBuffer()), onPages);
}

export async function orderFileError(file: File, onPages?: (count: number) => void) {
  const invalid = attachmentError(file);
  if (invalid) return invalid;
  try {
    return await inspectDocument(file, onPages) === "statement" ? statementMessage : "";
  } catch {
    return t("ReceiptFilePicker.couldNotCheckTheFileChooseItAgain");
  }
}

function attachmentError(file: File) {
  if (/выписк|vypisk|statement|история.?операц|реестр.?операц/i.test(file.name)) {
    return statementMessage;
  }
  if (file.type && !allowedTypes.includes(file.type)) {
    return t("ReceiptFilePicker.unsupportedFormatChooseAPhotoOrPDF");
  }
  if (file.size > MAX_ATTACHMENT_BYTES) {
    return t("ReceiptFilePicker.fileExceeds10MBChooseASmallerFile");
  }
  return file.size === 0 ? t("ReceiptFilePicker.emptyFileChooseAnotherFileOrTakeA") : "";
}

function receiptStatusText(status: ReceiptStatus, reviewCategory: boolean) {
  switch (status.kind) {
    case "idle":
      return "";
    case "unverified":
      return t("ReceiptFilePicker.couldNotReadThePDFOnThisDevice");
    case "reading":
      return status.mode === "qr" ? t("ReceiptFilePicker.checkingReceiptQRCode") : t("ReceiptFilePicker.readingReceipt");
    case "failed":
      return status.message;
    case "review": {
      const { amountKopecks, date } = status.fields;
      if (needsReceiptSplit(status.fields)) {
        return reviewCategory
          ? t("ReceiptFilePicker.selectVehiclePurchasesOrEnterTheirTotalManually")
          : t("ReceiptFilePicker.theReceiptListsPurchasesSeparatelyEnterOnlyThe");
      }
      const category = reviewCategory ? t("ReceiptFilePicker.andCategory") : "";
      if (amountKopecks !== null && date !== null) {
        return reviewCategory ? t("ReceiptFilePicker.checkTheAmountDateAndCategory") : t("ReceiptFilePicker.checkTheAmountAndDate");
      }
      if (amountKopecks !== null) {
        return t("ReceiptFilePicker.amountRecognizedCheckTheDateCategory", { category: category });
      }
      if (date !== null) {
        return t("ReceiptFilePicker.dateRecognizedEnterTheAmountCategory", { category: category });
      }
      return t("ReceiptFilePicker.couldNotRecognizeTheAmountOrDateEnter");
    }
  }
}

export function ReceiptFilePicker({
  label,
  receipt,
  disabled,
  reviewCategory = false,
  mobileRecord = false,
  onSelect,
  onScanQr,
  onSplit,
  onRefine,
}: {
  label: string;
  receipt: ReturnType<typeof useReceiptFile>;
  disabled: boolean;
  reviewCategory?: boolean;
  mobileRecord?: boolean;
  onSelect: (file: File) => void;
  onScanQr?: () => void;
  onSplit?: () => void;
  onRefine?: (text: string) => void;
}) {
  const statusId = useId();
  const scanButton = useRef<HTMLButtonElement>(null);
  const statusMessage = useRef<HTMLDivElement>(null);
  const qrError = receipt.status.kind === "failed" && !!receipt.retryQr;
  useEffect(() => {
    const message = statusMessage.current;
    if (!qrError || !message?.getClientRects().length) return;
    message.focus({ preventScroll: true });
    message.scrollIntoView({ block: "center" });
  }, [qrError, receipt.status]);
  const reviewed = receipt.status.kind === "review" ? receipt.status.fields :
    receipt.status.kind === "reading" ? receipt.status.previous : undefined;
  const ocrText = reviewed?.source === "photo" ? reviewed.ocrText : undefined;
  const reading = receipt.status.kind === "reading";
  const localCandidate = receipt.status.kind === "unverified" || receipt.status.kind === "reading"
    ? receipt.status.localFile : undefined;
  const previewFile = receipt.file?.type.startsWith("image/")
    ? receipt.file
    : localCandidate?.type.startsWith("image/") ? localCandidate : undefined;
  return (
    <div
      className={mobileRecord ? "field record-receipt" : "form-group expense-photo-entry"}
      data-receipt-source={previewFile ? undefined : ""}
      data-reading={reading ? "true" : undefined}
    >
      {mobileRecord ? <>
        <div className="field-label">{t("ReceiptFilePicker.receiptOrFile")}</div>
        <MobileExpenseReceiptActions disabled={disabled} onSelect={onSelect} onScanQr={onScanQr} scanButton={scanButton}
          replace={!!receipt.file || receipt.status.kind === "unverified"}
          scanDisabled={receipt.status.kind === "reading"} />
        <div className="record-receipt-selection flex items-center justify-between gap-2.5 scroll-my-3">
          <span id="rec-receipt-name" className="min-w-0 wrap-anywhere text-caption text-secondary" role="status">{receipt.file?.name ?? (receipt.status.kind === "unverified" ? receipt.status.localFile.name : "")}</span>
          <button type="button" id="rec-receipt-remove" hidden={!receipt.file && receipt.status.kind !== "unverified"}
            disabled={disabled} onClick={receipt.clear}>{t("ReceiptFilePicker.remove")}</button>
        </div>
      </> : <div className="car-photo-actions flex items-center justify-between gap-2">
        {onScanQr ? (
          <button
            type="button"
            className="upload-label-btn qr-scan-btn btn-control"
            ref={scanButton}
            aria-describedby={statusId}
            disabled={disabled || receipt.status.kind === "reading"}
            onClick={onScanQr}
          >
            <Icon name="qr" size={18} /> {t("ReceiptFilePicker.scanReceiptQRCode")}
          </button>
        ) : null}
        <label className="upload-label-btn btn-control">
          <Icon name="clip" size={15} />
          <span>{receipt.file ? t("ReceiptFilePicker.replaceFile") : label}</span>
          <input
            type="file"
            aria-describedby={statusId}
            accept={allowedTypes.join(",")}
            className="sr-only"
            disabled={disabled}
            onChange={(event) => {
              const file = event.currentTarget.files?.[0];
              event.currentTarget.value = "";
              if (file) {
                onSelect(file);
              }
            }}
          />
        </label>
        {receipt.file ? (
          <button type="button" className="inline-danger-btn" disabled={disabled} onClick={receipt.clear}>
            {t("ReceiptFilePicker.removeFile")}
          </button>
        ) : null}
      </div>}
      {!mobileRecord && receipt.file ? <div className="expense-photo-file">{receipt.file.name}</div> : null}
      {previewFile ? <ReceiptPreviewThumb file={previewFile} reading={reading} /> : null}
      {receipt.selectionError ? <div className="expense-photo-status" role="alert">{receipt.selectionError}</div> : null}
      <div ref={statusMessage} id={statusId} className="expense-photo-status" role={qrError ? "alert" : "status"} tabIndex={qrError ? -1 : undefined}>
        {receiptStatusText(receipt.status, reviewCategory)}
      </div>
      {qrError && <button type="button" className="disclosure-btn" disabled={disabled} onClick={receipt.retryQr}>
        {t("ReceiptFilePicker.retryQr")}
      </button>}
      {receipt.status.kind === "unverified" && (
        <div className="car-photo-actions flex items-center justify-between gap-2">
          <button type="button" className="upload-label-btn btn-control" disabled={disabled} onClick={receipt.status.confirm}>
            {t("ReceiptFilePicker.sendReceipt")}
          </button>
          <button type="button" className="inline-danger-btn" onClick={receipt.clear}>{t("ReceiptFilePicker.cancel")}</button>
        </div>
      )}
      {onRefine && receipt.aiAvailable && ocrText && (
        <ReceiptAIConsent key={ocrText} text={ocrText} provider={receipt.aiProvider} disabled={disabled || receipt.status.kind === "reading"} onSend={onRefine} />
      )}
      {reviewed?.ai?.warnings.map((warning, index) => (
        <p key={index} className="expense-photo-status">{warning}</p>
      ))}
      {onSplit && receipt.status.kind !== "reading" && (receipt.file || receipt.status.kind === "review") ? (
        <button type="button" className="disclosure-btn" disabled={disabled} onClick={onSplit}>
          {t("ReceiptFilePicker.splitReceipt")}
        </button>
      ) : null}
      {receipt.qrFallback && (
        <Suspense fallback={null}>
          <QrScannerPanel onDetected={receipt.submitQrFallback} onCancel={() => {
            receipt.cancelQrFallback();
            requestAnimationFrame(() => scanButton.current?.focus());
          }} />
        </Suspense>
      )}
    </div>
  );
}

function ReceiptPreviewThumb({ file, reading }: { file: File; reading: boolean }) {
  const [src, setSrc] = useState("");
  useEffect(() => {
    if (typeof URL === "undefined" || typeof URL.createObjectURL !== "function") return;
    const next = URL.createObjectURL(file);
    setSrc(next);
    return () => URL.revokeObjectURL(next);
  }, [file]);
  return (
    <div className="receipt-preview-thumb relative flex-none self-start" data-receipt-source="" data-reading={reading ? "true" : undefined}>
      {src ? <img src={src} alt="" /> : null}
    </div>
  );
}

function ReceiptAIConsent({ text, provider, disabled, onSend }: {
  text: string;
  provider?: string;
  disabled: boolean;
  onSend: (text: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const [excerpt, setExcerpt] = useState(text);
  if (!open) return (
    <button type="button" className="disclosure-btn" disabled={disabled} onClick={() => setOpen(true)}>{t("ReceiptFilePicker.refineWithAI")}</button>
  );
  return <div className="form-group">
    <label>
      {t("ReceiptFilePicker.checkTheTextBeforeSendingItToAI")}{provider ? ` (${provider})` : ""}{t("ReceiptFilePicker.removeNamesAddressesAndPaymentDetails")}
      <textarea value={excerpt} onChange={(event) => setExcerpt(event.currentTarget.value)} rows={5} />
    </label>
    <div className="car-photo-actions flex items-center justify-between gap-2">
      <button type="button" className="upload-label-btn btn-control"
        disabled={disabled || !excerpt.trim() || Array.from(excerpt.trim()).length > 6000}
        onClick={() => onSend(excerpt)}>{t("ReceiptFilePicker.sendTextToAI")}</button>
      <button type="button" className="inline-danger-btn" onClick={() => setOpen(false)}>{t("ReceiptFilePicker.cancel")}</button>
    </div>
  </div>;
}
