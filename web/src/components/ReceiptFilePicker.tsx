import { useCallback, useEffect, useId, useRef, useState } from "react";
import type { ReceiptAIResult, ReceiptDraft } from "@shared/types";
import { ApiError, getErrorMessage } from "../lib/api.ts";
import { useCarScope } from "../lib/car-scope.ts";
import { useAssistantStatusQuery } from "../lib/queries.ts";
import { isValidIsoDate } from "../lib/date.ts";
import { openTelegramQrScanner } from "../lib/telegram.ts";
import { Icon, PaperclipIcon } from "./Icons.tsx";

const MAX_ATTACHMENT_BYTES = 10 * 1024 * 1024;
const allowedTypes = ["image/jpeg", "image/png", "image/webp", "application/pdf"];

type RecognitionSource = "photo" | "qr";
type ApplyReceipt = (fields: RecognizedReceiptFields, signal: AbortSignal) => void | Promise<void>;
const statementMessage = "Это банковская выписка. Загрузите её в разделе «Расходы» → «Выписка из банка».";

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
    items: draft.items,
    needsReview: draft.needsReview,
    ocrText: draft.ocrText,
  };
}

export function useReceiptFile(enableAI = false) {
  const { api } = useCarScope();
  const aiStatus = useAssistantStatusQuery(enableAI);
  const aiAvailable = enableAI && aiStatus.data?.receiptAIAvailable === true;
  const [file, setFile] = useState<File | null>(null);
  const [status, setStatus] = useState<ReceiptStatus>({ kind: "idle" });
  const [selectionError, setSelectionError] = useState("");
  const scan = useRef<AbortController | null>(null);

  const cancel = useCallback(() => {
    scan.current?.abort();
    scan.current = null;
  }, []);

  const clear = useCallback(() => {
    cancel();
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
          ? "Загрузите фото чека или введите сумму и дату вручную."
          : "Введите сумму и дату вручную.";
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
    setFile(null);
    setStatus({ kind: "reading", mode: "photo", localFile: next });
    const controller = new AbortController();
    scan.current = controller;
    const upload = () => recognize("photo", controller, (signal) => {
      setFile(next);
      return api.recognizeReceipt(next, signal, enableAI);
    }, apply);

    try {
      const kind = await inspectDocument(next);
      if (controller.signal.aborted) return;
      if (kind === "statement") {
        setStatus({ kind: "failed", message: statementMessage });
        return;
      }
      if (kind === "unreadable") {
        setStatus({ kind: "unverified", localFile: next, confirm: upload });
        return;
      }
    } catch {
      if (!controller.signal.aborted) setStatus({ kind: "failed", message: "Не удалось проверить файл. Выберите его ещё раз." });
      return;
    }
    return upload();
  }

  function scanQr(apply: ApplyReceipt) {
    cancel();
    const controller = new AbortController();
    scan.current = controller;
    setSelectionError("");
    setStatus((current) => current.kind === "failed" ? { kind: "idle" } : current);

    const opened = openTelegramQrScanner((text) => {
      void recognize("qr", controller, (signal) => api.parseReceiptQr(text, signal), apply);
    });
    if (!opened) {
      cancel();
      setStatus({
        kind: "failed",
        message: "Сканер QR недоступен. Загрузите фото чека или введите сумму и дату вручную.",
      });
    }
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
    setFile(previous.file);
    setStatus(previous.status.kind === "reading" ? { kind: "idle" } : previous.status);
    setSelectionError("");
  }

  return { file, status, selectionError, clear, select, scanQr, restore, refine, aiAvailable, aiProvider: aiStatus.data?.provider };
}

async function inspectDocument(file: File) {
  if (file.type !== "application/pdf" && !/\.pdf$/i.test(file.name) && await file.slice(0, 5).text() !== "%PDF-") return "other";
  const { inspectReceiptPdf } = await import("../lib/bank-pdf.ts");
  return inspectReceiptPdf(new Uint8Array(await file.arrayBuffer()));
}

export async function orderFileError(file: File) {
  const invalid = attachmentError(file);
  if (invalid) return invalid;
  try {
    return await inspectDocument(file) === "statement" ? statementMessage : "";
  } catch {
    return "Не удалось проверить файл. Выберите его ещё раз.";
  }
}

function attachmentError(file: File) {
  if (/выписк|vypisk|statement|история.?операц|реестр.?операц/i.test(file.name)) {
    return statementMessage;
  }
  if (file.type && !allowedTypes.includes(file.type)) {
    return "Такой формат файла не подходит. Выберите фото или документ PDF.";
  }
  if (file.size > MAX_ATTACHMENT_BYTES) {
    return "Файл больше 10 МБ. Выберите файл меньшего размера.";
  }
  return file.size === 0 ? "Файл пустой. Выберите другой файл или сфотографируйте чек заново." : "";
}

function receiptStatusText(status: ReceiptStatus, reviewCategory: boolean) {
  switch (status.kind) {
    case "idle":
      return "";
    case "unverified":
      return "Не удалось прочитать PDF на устройстве. Для распознавания файл отправится на сервер. Убедитесь, что это чек.";
    case "reading":
      return status.mode === "qr" ? "Проверяем QR чека…" : "Распознаём чек…";
    case "failed":
      return status.message;
    case "review": {
      const { amountKopecks, date } = status.fields;
      if (needsReceiptSplit(status.fields)) {
        return reviewCategory
          ? "Выберите покупки для машины или укажите их сумму вручную."
          : "В чеке есть отдельные покупки. Укажите только стоимость работы.";
      }
      const category = reviewCategory ? " и категорию" : "";
      if (amountKopecks !== null && date !== null) {
        return reviewCategory ? "Проверьте сумму, дату и категорию." : "Проверьте сумму и дату.";
      }
      if (amountKopecks !== null) {
        return `Сумма распознана. Уточните дату${category}.`;
      }
      if (date !== null) {
        return `Дата распознана. Укажите сумму${category}.`;
      }
      return "Сумму и дату не удалось распознать. Введите их вручную.";
    }
  }
}

export function ReceiptFilePicker({
  label,
  receipt,
  disabled,
  reviewCategory = false,
  onSelect,
  onScanQr,
  onSplit,
  onRefine,
}: {
  label: string;
  receipt: ReturnType<typeof useReceiptFile>;
  disabled: boolean;
  reviewCategory?: boolean;
  onSelect: (file: File) => void;
  onScanQr?: () => void;
  onSplit?: () => void;
  onRefine?: (text: string) => void;
}) {
  const statusId = useId();
  const reviewed = receipt.status.kind === "review" ? receipt.status.fields :
    receipt.status.kind === "reading" ? receipt.status.previous : undefined;
  const ocrText = reviewed?.source === "photo" ? reviewed.ocrText : undefined;
  return (
    <div className="form-group expense-photo-entry">
      <div className="car-photo-actions">
        {onScanQr ? (
          <button
            type="button"
            className="upload-label-btn qr-scan-btn btn-control"
            aria-describedby={statusId}
            disabled={disabled || receipt.status.kind === "reading"}
            onClick={onScanQr}
          >
            <Icon name="qr" size={18} /> Сканировать QR чека
          </button>
        ) : null}
        <label className="upload-label-btn btn-control">
          <PaperclipIcon size={15} />
          <span>{receipt.file ? "Заменить файл" : label}</span>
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
            Убрать файл
          </button>
        ) : null}
      </div>
      {receipt.file ? <div className="expense-photo-file">{receipt.file.name}</div> : null}
      {receipt.selectionError ? <div className="expense-photo-status" role="alert">{receipt.selectionError}</div> : null}
      <div id={statusId} className="expense-photo-status" role="status">
        {receiptStatusText(receipt.status, reviewCategory)}
      </div>
      {receipt.status.kind === "unverified" && (
        <div className="car-photo-actions">
          <button type="button" className="upload-label-btn btn-control" disabled={disabled} onClick={receipt.status.confirm}>
            Отправить чек
          </button>
          <button type="button" className="inline-danger-btn" onClick={receipt.clear}>Отмена</button>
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
          Разделить чек
        </button>
      ) : null}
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
    <button type="button" className="disclosure-btn" disabled={disabled} onClick={() => setOpen(true)}>Уточнить через ИИ</button>
  );
  return <div className="form-group">
    <label>
      Проверьте текст перед отправкой в ИИ{provider ? ` (${provider})` : ""}. Удалите имена, адреса и платёжные данные.
      <textarea value={excerpt} onChange={(event) => setExcerpt(event.currentTarget.value)} rows={5} />
    </label>
    <div className="car-photo-actions">
      <button type="button" className="upload-label-btn btn-control"
        disabled={disabled || !excerpt.trim() || Array.from(excerpt.trim()).length > 6000}
        onClick={() => onSend(excerpt)}>Отправить текст в ИИ</button>
      <button type="button" className="inline-danger-btn" onClick={() => setOpen(false)}>Отмена</button>
    </div>
  </div>;
}
