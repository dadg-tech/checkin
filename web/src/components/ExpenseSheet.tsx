import { ExchangeAmount } from "./ExchangeAmount.tsx";
import { t } from "../lib/i18n.ts";
import { useEffect, useId, useLayoutEffect, useRef, useState, type FormEvent, type KeyboardEvent, type MouseEvent, type RefObject } from "react";
import { flushSync } from "react-dom";
import type { BankEntry, Expense, ExpenseCategory, ExpenseTemplate, FuelCompletion, FuelStats, RetentionDraftEvent } from "@shared/types";
import { ApiError, getErrorMessage, isConnectionError, isRetryableWriteError } from "../lib/api.ts";
import { useCarScope } from "../lib/car-scope.ts";
import { useGarageAccess } from "../lib/garage-access.tsx";
import { CATEGORIES, getCategoryMeta } from "../lib/categories.ts";
import { formatFullDateRu, formatMonthRu, todayIso, yesterdayIso } from "../lib/date.ts";
import {
  createEmptyDraft,
  draftFromExpense,
  draftFromTemplate,
  expenseAmountKopecks,
  generateIdempotencyKey,
  repeatExpense,
  validateExpenseDraft,
  type ExpenseDraft,
} from "../lib/draft.ts";
import { hasDraftInput, removeExpenseDraft, restoreFields, type StoredExpenseDraft } from "../lib/expense-drafts.ts";
import { computeFuelRefuelInsight, detectExpenseAnomalies, type ExpenseAnomalyWarning } from "../lib/expense-anomaly-guard.ts";
import type { OfflineOperation } from "../lib/offline-queue-model.ts";
import { useOfflineQueue } from "../lib/offline-queue-context.tsx";
import {
  computePricePerLiterKopecks,
  formatKopecks,
  formatOdometerKm,
  parseLiters,
  parseOdometerKm,
  kopecksToInputString,
} from "../lib/money.ts";
import {
  useCreateExpenseMutation,
  useCreateTemplateMutation,
  useDeleteExpenseMutation,
  useUpdateExpenseMutation,
} from "../lib/queries.ts";
import { isTelegramQrScannerSupported, telegramHaptic } from "../lib/telegram.ts";
import { validateTemplateDraft } from "../lib/templates.ts";
import { AttachmentSection } from "./AttachmentSection.tsx";
import { DraggableSheet } from "./DraggableSheet.tsx";
import { ExpenseDraftOffer } from "./ExpenseDraftOffer.tsx";
import { useExpenseDrafts } from "./useExpenseDrafts.ts";
import { CategoryIcon, ChevronRightIcon, Icon } from "./Icons.tsx";
import { ReceiptBankMatch } from "./ReceiptBankMatch.tsx";
import type { ReceiptUpload } from "./ExpenseFeedback.ts";
import { ReceiptExpensesSheet, type SplitDraft } from "./ReceiptExpensesSheet.tsx";
import { needsReceiptSplit, ReceiptFilePicker, useReceiptFile, type RecognizedReceiptFields, type ReceiptStatus } from "./ReceiptFilePicker.tsx";
import { Warranties } from "./Warranties.tsx";

function applyRecognizedDraft(
  current: ExpenseDraft,
  baselineAmount: string,
  baselineDate: string,
  recognized: RecognizedReceiptFields,
): ExpenseDraft {
  if (current.source === "qr" && recognized.source !== "qr") {
    return current;
  }
  const amount =
    !needsReceiptSplit(recognized) && !current.fuelPriceInput && current.amountInput === baselineAmount
      ? recognized.amountKopecks
      : null;
  const date = current.date === baselineDate ? recognized.date : null;
  if (amount === null && date === null) {
    return current;
  }
  return {
    ...current,
    amountInput: amount === null ? current.amountInput : kopecksToInputString(amount),
    date: date ?? current.date,
    source: recognized.source === "qr" ? "qr" : current.source,
  };
}

export type ExpenseSheetState =
  | {
      mode: "add";
      category: ExpenseCategory;
      expandDetails: boolean;
      idempotencyKey: string;
      template?: ExpenseTemplate;
      initialReceiptFile?: File;
      repeat?: Expense;
      resume?: {
        draft: ExpenseDraft;
        file: File | null;
        status: ReceiptStatus;
        split?: SplitDraft;
        retryError?: string;
        stored?: StoredExpenseDraft;
      };
    }
  | {
      mode: "edit";
      expense: Expense;
      fuelMonth?: never;
    }
  | {
      mode: "edit";
      expense: FuelCompletion;
      fuelMonth: string;
    };

export type PausedExpense = Extract<ExpenseSheetState, { mode: "add" }> | null;

type DraftField = Extract<ReturnType<typeof validateExpenseDraft>, { ok: false }>["field"];

const fieldIds = {
  amount: "expense-amount",
  date: "expense-date",
  liters: "expense-liters",
  fuelPrice: "expense-fuel-price",
  odometer: "expense-odometer",
  comment: "expense-comment",
} satisfies Record<DraftField, string>;

function matchesExpense(draft: ExpenseDraft, expense: Expense) {
  const original = draftFromExpense(expense);
  return (Object.keys(original) as (keyof ExpenseDraft)[]).every(key => draft[key] === original[key]);
}

function anomalySignature(
  category: ExpenseCategory,
  amountKopecks: number,
  date: string,
  liters: number | null,
) {
  return `${category}|${amountKopecks}|${date}|${liters ?? ""}`;
}

interface ExpenseSheetProps {
  sheetState: ExpenseSheetState | null;
  paused: PausedExpense;
  setPaused: (expense: PausedExpense) => void;
  back: RefObject<(() => void) | null>;
  onOpen: (sheet: ExpenseSheetState) => void;
  carOdometerKm: number;
  carName: string;
  carLabel?: string;
  fuelStats?: FuelStats;
  tankVolumeLiters?: number | null;
  recentExpenses?: readonly Expense[];
  onClose: () => void;
  onEdit: (expense: Expense) => void;
  onVisit: (expense: Expense) => void;
  onSaved: (expense: Expense, isNew: boolean, message?: string, receipt?: ReceiptUpload) => void;
  onQueued?: (operation: OfflineOperation) => void;
  onDeleted: (deleted: Expense) => void;
  onNotify?: (message: string) => void;
}

export function ExpenseSheet({
  sheetState,
  paused,
  setPaused,
  back,
  onOpen,
  carOdometerKm,
  carName,
  carLabel,
  fuelStats,
  tankVolumeLiters,
  recentExpenses,
  onClose,
  onEdit,
  onVisit,
  onSaved,
  onQueued,
  onDeleted,
  onNotify,
}: ExpenseSheetProps) {
  const open = sheetState !== null;
  const formId = useId();
  const isAdd = sheetState?.mode === "add";
  const isEdit = sheetState?.mode === "edit";
  const completion = sheetState?.mode === "edit" && sheetState.fuelMonth ? sheetState.expense : null;
  const { canChangeRecord, readOnly } = useGarageAccess();
  const lockedRecord = readOnly || (sheetState?.mode === "edit" && !canChangeRecord(sheetState.expense.createdBy));
  const carLabelId = carLabel && !lockedRecord ? `${formId}-car` : undefined;
  const warningId = completion?.reconciled ? `${formId}-warning` : undefined;
  const activeTemplate = sheetState?.mode === "add" ? sheetState.template : undefined;

  const [draft, setDraft] = useState<ExpenseDraft>(() => createEmptyDraft("fuel"));
  const [readyDraftId, setReadyDraftId] = useState<string | null>(null);
  const local = useExpenseDrafts(sheetState, draft, paused, setPaused);
  const [showDetails, setShowDetails] = useState(false);
  const { api: carApi, carId } = useCarScope();
  const queue = useOfflineQueue();
  const receipt = useReceiptFile(isAdd);
  const [bankMatches, setBankMatches] = useState<BankEntry[]>([]);
  const [splitReceipt, setSplitReceipt] = useState(false);
  const [splitDraft, setSplitDraft] = useState<SplitDraft>();
  const { file: pendingFile, clear: clearReceipt } = receipt;
  const receiptSelectRef = useRef(receipt.select);
  receiptSelectRef.current = receipt.select;
  const readingReceipt = receipt.status.kind === "reading";
  const [errorText, setErrorText] = useState<string | null>(null);
  const [checkedField, setCheckedField] = useState<DraftField | null>(null);
  const saveErrorRef = useRef<HTMLDivElement>(null);
  const [canRetry, setCanRetry] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [anomalyWarnings, setAnomalyWarnings] = useState<ExpenseAnomalyWarning[] | null>(null);
  const anomalyConfirmedRef = useRef<string | null>(null);
  const anomalyBoxRef = useRef<HTMLDivElement>(null);

  const [templateKey, setTemplateKey] = useState<string | null>(null);
  const [templateName, setTemplateName] = useState("");
  const [templateError, setTemplateError] = useState<string | null>(null);

  const amountInputRef = useRef<HTMLInputElement | null>(null);
  const templateNameRef = useRef<HTMLInputElement | null>(null);
  const submitting = useRef(false);

  const createMutation = useCreateExpenseMutation();
  const updateMutation = useUpdateExpenseMutation();
  const deleteMutation = useDeleteExpenseMutation();
  const createTemplateMutation = useCreateTemplateMutation();

  const isBusy =
    createMutation.isPending ||
    updateMutation.isPending ||
    deleteMutation.isPending ||
    createTemplateMutation.isPending;

  function trackDraft(event: RetentionDraftEvent) {
    if (sheetState?.mode === "add") {
      carApi.recordRetentionEvent({ event, draftId: sheetState.idempotencyKey });
    }
  }

  function closeDraft(split?: SplitDraft) {
    if (isBusy || submitting.current) return;
    trackDraft("expense_dismissed");
    // Re-check unverified PDFs locally on resume. Never save an aborted upload callback.
    const status: ReceiptStatus = receipt.status.kind === "unverified"
      ? { kind: "reading", mode: "photo", localFile: receipt.status.localFile }
      : receipt.status;
    const stored = local.session.current?.flush();
    if (sheetState?.mode === "add" && (stored || split || pendingFile || (status.kind === "reading" && status.localFile) ||
      draft.comment || hasDraftInput(draft, createEmptyDraft(sheetState.category)))) {
      // A retry must keep its original key even when the form was dismissed.
      setPaused({
        mode: "add", category: draft.category, expandDetails: showDetails,
        template: sheetState.template, idempotencyKey: sheetState.idempotencyKey,
        resume: {
          draft, file: pendingFile, status, split, stored,
          retryError: canRetry ? errorText ?? undefined : undefined,
        },
      });
    }
    onClose();
  }

  function resumeStored(offer: StoredExpenseDraft) {
    const entry = local.find(offer);
    if (!entry || entry.updatedAt !== offer.updatedAt || entry.status !== offer.status) return;
    const cached = paused?.idempotencyKey === entry.idempotencyKey ? paused : null;
    if (entry.status === "check" && !cached) return;
    local.session.current?.discard();
    if (cached) {
      onOpen(cached);
      setPaused(null);
      return;
    }
    onOpen({
      mode: "add", category: entry.fields.category, expandDetails: true,
      idempotencyKey: entry.idempotencyKey,
      resume: {
        draft: restoreFields(entry), stored: entry, file: null, status: { kind: "idle" },
        retryError: entry.status === "retry" ? t("Нет подтверждения от сервера. Повторите отправку — дубль не создастся.", "No server confirmation. Retry without creating a duplicate.") : undefined,
      },
    });
  }

  useLayoutEffect(() => {
    if (!open || splitReceipt || bankMatches.length) return;
    back.current = () => closeDraft();
    return () => { back.current = null; };
  });

  useLayoutEffect(() => {
    clearReceipt();
    setBankMatches([]);
    setConfirmDelete(false);
    setSplitReceipt(false);
    setSplitDraft(sheetState?.mode === "add" ? sheetState.resume?.split : undefined);
    setReadyDraftId(sheetState?.mode === "add" ? sheetState.idempotencyKey : null);
    if (!sheetState) {
      // An old alert must not take focus when the next expense opens.
      setErrorText(null);
      return;
    }

    if (sheetState.mode === "add") {
      const nextDraft = sheetState.resume?.draft ?? (sheetState.repeat
        ? repeatExpense(sheetState.repeat)
        : sheetState.template
          ? draftFromTemplate(sheetState.template)
          : createEmptyDraft(sheetState.category));
      local.begin(nextDraft);
      setDraft(nextDraft);
      setShowDetails(
        sheetState.template
          ? sheetState.expandDetails ||
              sheetState.template.liters !== null ||
              sheetState.template.comment.trim() !== ""
          : sheetState.expandDetails,
      );
      const resumed = sheetState.resume;
      if (resumed) {
        receipt.restore(resumed);
        setSplitReceipt(Boolean(resumed.split));
      }
      const file = sheetState.initialReceiptFile ?? (resumed?.status.kind === "reading" &&
        resumed.status.mode === "photo" ? resumed.status.localFile ?? resumed.file : null);
      if (file) {
        void receiptSelectRef.current(
          file,
          startReceiptApply(nextDraft),
        );
      }
    } else {
      setDraft(draftFromExpense(sheetState.expense));
      setShowDetails(true);
    }
    const retryError = sheetState.mode === "add" ? sheetState.resume?.retryError : undefined;
    setErrorText(retryError ?? null);
    setCheckedField(null);
    setCanRetry(Boolean(retryError));
    setTemplateKey(null);
    setTemplateName("");
    setTemplateError(null);
    setAnomalyWarnings(null);
    anomalyConfirmedRef.current = null;
  }, [sheetState, clearReceipt]);

  // Focus after the draft and expanded inputs have committed, still inside
  // the opener's flushSync. Focusing the collapsed layout forces two layouts.
  useLayoutEffect(() => {
    if (!sheetState || (sheetState.mode === "add" && sheetState.idempotencyKey !== readyDraftId)) return;
    const retryError = sheetState.mode === "add" && sheetState.resume?.retryError;
    const input = amountInputRef.current;
    if (!retryError && !lockedRecord && !completion) input?.focus({ preventScroll: true });
    if (input && sheetState.mode === "add" && (sheetState.repeat || sheetState.template?.amountKopecks != null)) {
      // Select once the prefilled amount has been committed to the input.
      const frame = requestAnimationFrame(() => {
        if (document.activeElement === input) {
          input.select();
        }
      });
      return () => cancelAnimationFrame(frame);
    }
  }, [sheetState, readyDraftId]);

  useLayoutEffect(() => {
    if (!completion || !showDetails || draft.category !== "fuel" || lockedRecord) return;
    const field = completion.missing === "odometer" ? fieldIds.odometer : fieldIds.liters;
    document.getElementById(field)?.focus({ preventScroll: true });
  }, [completion, showDetails, draft.category, lockedRecord]);

  useLayoutEffect(() => {
    const box = saveErrorRef.current;
    if (!open || !errorText || isBusy || !box) return;
    (box.querySelector("button") ?? box).focus({ preventScroll: true });
    box.scrollIntoView({ block: "nearest" });
  }, [open, errorText, isBusy]);

  useEffect(() => {
    setAnomalyWarnings(null);
    anomalyConfirmedRef.current = null;
  }, [draft.amountInput, draft.fuelPriceInput, draft.litersInput, draft.category, draft.date]);

  useLayoutEffect(() => {
    if (!anomalyWarnings) return;
    anomalyBoxRef.current?.scrollIntoView({ block: "nearest" });
  }, [anomalyWarnings]);

  const parsedAmount = expenseAmountKopecks(draft);
  const priceDriven = draft.category === "fuel" && Boolean(draft.fuelPriceInput);
  const amountInput = priceDriven
    ? parsedAmount === null ? "" : kopecksToInputString(parsedAmount)
    : draft.amountInput;
  const inferredPrice = draft.category === "fuel" && showDetails && draft.fuelPriceInput === null && parsedAmount !== null
    ? computePricePerLiterKopecks(parsedAmount, draft.litersInput)
    : null;
  const priceInput = draft.fuelPriceInput ?? (inferredPrice === null ? "" : kopecksToInputString(inferredPrice));
  const parsedDraftLiters = draft.category === "fuel" ? parseLiters(draft.litersInput) : null;
  const parsedDraftOdometer = parseOdometerKm(draft.odometerInput);
  const editingExpenseId = sheetState?.mode === "edit" ? sheetState.expense.id : null;
  const fuelInsight = draft.category === "fuel"
    ? computeFuelRefuelInsight({
        liters: parsedDraftLiters,
        odometerKm: parsedDraftOdometer,
        isFullTank: draft.isFullTank,
        missedPrevious: draft.missedPrevious,
        date: draft.date,
        fuelStats,
        recentExpenses,
        editingExpenseId,
        tankVolumeLiters,
      })
    : null;
  const showFuelInsight = fuelInsight !== null
    && (fuelInsight.estimatedRangeKm !== null
      || fuelInsight.filledRangeKm !== null
      || fuelInsight.anomalyPercent !== null);
  const unchanged = completion && matchesExpense(draft, completion);
  const canSubmit = (amountInput.trim() !== "" || priceDriven) && !unchanged && !lockedRecord && !isBusy && !readingReceipt && !canRetry;
  const validation = validateExpenseDraft(draft);
  const draftId = !lockedRecord && sheetState?.mode === "add" ? sheetState.idempotencyKey : null;
  const draftShown = readyDraftId === draftId &&
    (splitReceipt || receipt.status.kind === "review" || validation.ok);
  useEffect(() => {
    if (draftId) carApi.recordRetentionEvent({ event: "expense_started", draftId });
  }, [carApi, draftId]);
  useEffect(() => {
    if (draftId && draftShown) carApi.recordRetentionEvent({ event: "expense_draft_shown", draftId });
  }, [carApi, draftId, draftShown]);
  const issue = !validation.ok && checkedField === validation.field ? validation : null;

  function fieldProps(field: DraftField, next?: DraftField) {
    const id = fieldIds[field];
    const invalid = issue?.field === field;
    return {
      id,
      readOnly: lockedRecord,
      "aria-invalid": invalid || undefined,
      "aria-describedby": invalid ? `${id}-error` : field === "amount" ? carLabelId : undefined,
      onKeyDown(event: KeyboardEvent<HTMLInputElement>) {
        if (!next || event.key !== "Enter" || event.nativeEvent.isComposing) return;
        event.preventDefault();
        document.getElementById(fieldIds[next])?.focus();
      },
      onBlur() {
        if (!validation.ok && validation.field === field && (field !== "amount" || amountInput)) {
          setCheckedField(field);
        }
      },
    };
  }

  function fieldError(field: DraftField) {
    if (issue?.field !== field) return null;
    return (
      <span id={`${fieldIds[field]}-error`} className="expense-field-error" role="alert">
        {field === "amount" && !priceDriven
          ? t("Сумма от 0,01 до 100 000 000 ₽. После запятой до двух знаков.", "Enter ₽0.01 to ₽100,000,000 with up to two decimal places.")
          : issue.error}
      </span>
    );
  }

  async function submitDraft() {
    if (!sheetState || unchanged || lockedRecord || isBusy || submitting.current || readingReceipt) {
      return;
    }

    if (!validation.ok) {
      trackDraft("expense_save_failed");
      telegramHaptic("error");
      // Mount the field description before moving focus, including on a second submit.
      flushSync(() => {
        setErrorText(null);
        setCanRetry(false);
        setCheckedField(validation.field);
        if (validation.field !== "amount" && validation.field !== "date") setShowDetails(true);
      });
      const field = document.getElementById(fieldIds[validation.field]);
      field?.focus({ preventScroll: true });
      field?.closest(".form-cell, .amount-field")?.scrollIntoView({ block: "nearest" });
      return;
    }

    const anomalyAmountKopecks = validation.payload.amountKopecks;
    const anomalyLiters = validation.payload.liters ?? null;
    const warnings = detectExpenseAnomalies({
      category: draft.category,
      amountKopecks: anomalyAmountKopecks,
      date: draft.date,
      liters: anomalyLiters,
      tankVolumeLiters,
      recentExpenses,
      editingExpenseId,
    });
    const signature = anomalySignature(draft.category, anomalyAmountKopecks, draft.date, anomalyLiters);
    if (warnings.length > 0 && anomalyConfirmedRef.current !== signature) {
      setAnomalyWarnings(warnings);
      return;
    }

    setAnomalyWarnings(null);
    setCheckedField(null);
    setErrorText(null);
    submitting.current = true;
    const session = local.session.current;
    const offlineNow = !queue.isOnline || (typeof navigator !== "undefined" && navigator.onLine === false);
    const queueableAdd = sheetState.mode === "add" &&
      !pendingFile && receipt.status.kind === "idle" && !splitReceipt && !splitDraft && !bankMatches.length;

    try {
      if (sheetState.mode === "add") {
        const source = pendingFile && draft.source !== "qr" ? "photo" : draft.source;
        const body = { ...validation.payload, templateId: session?.templateId ?? null, source };
        if (offlineNow && queueableAdd && onQueued) {
          const operation = await queue.enqueueExpense({
            id: sheetState.idempotencyKey,
            carId,
            carName,
            body,
          });
          local.session.current?.discard();
          setPaused(null);
          onQueued(operation);
          return;
        }
        if (offlineNow) {
          trackDraft("expense_save_failed");
          telegramHaptic("error");
          setCanRetry(false);
          setErrorText(t("Обработка чека, QR и разделение покупок требуют подключения к интернету. Файл остался в форме — отправьте, когда появится связь.", "Receipt processing, QR codes and splits need internet access. Your file is still here. Send it once you reconnect."));
          return;
        }
        session?.sending({ ...draft, source });
        const created = await createMutation.mutateAsync({
          body,
          idempotencyKey: sheetState.idempotencyKey,
        });
        session?.discard();
        onSaved(created, true, undefined, pendingFile && created.attachmentCount === 0
          ? { file: pendingFile, idempotencyKey: sheetState.idempotencyKey }
          : undefined);
      } else {
        const updatePayload = { ...validation.updatePayload };
        if (sheetState.expense.category === "fuel" && sheetState.expense.tankStatus === "unknown" &&
          updatePayload.isFullTank === false) {
          updatePayload.tankStatus = "unknown";
        }
        const { liters, odometerKm, isFullTank, missedPrevious, comment } = updatePayload;
        const updated = await updateMutation.mutateAsync({
          id: sheetState.expense.id,
          body: completion && sheetState.fuelMonth ? {
            liters, odometerKm, isFullTank, missedPrevious,
            ...(draft.comment !== completion.comment && { comment }),
            fuelCompletion: {
              month: sheetState.fuelMonth, updatedAt: completion.updatedAt, reconciled: completion.reconciled,
            },
          } : updatePayload,
        });
        onSaved(updated, false);
      }
    } catch (err) {
      trackDraft("expense_save_failed");
      telegramHaptic("error");
      const retryable = isRetryableWriteError(err);
      if (sheetState.mode === "add" && retryable && queueableAdd && onQueued) {
        const source = pendingFile && draft.source !== "qr" ? "photo" : draft.source;
        const body = { ...validation.payload, templateId: session?.templateId ?? null, source };
        try {
          const operation = await queue.enqueueExpense({
            id: sheetState.idempotencyKey,
            carId,
            carName,
            body,
            afterFailure: err,
          });
          local.session.current?.discard();
          setPaused(null);
          onQueued(operation);
          return;
        } catch (queueError) {
          setCanRetry(true);
          setErrorText(getErrorMessage(queueError));
          return;
        }
      }
      const connectionErr = sheetState.mode === "add"
        ? retryable
        : err instanceof ApiError
          ? err.status >= 500
          : isConnectionError(err);
      if (!connectionErr) session?.rejected(draft);
      setCanRetry(connectionErr);
      setErrorText(
        connectionErr
          ? sheetState.mode === "add"
            ? offlineNow
              ? t("Нет сети. Как только появится подключение, повторите отправку — дубль не создастся.", "Offline. Retry when connected. This will not create a duplicate.")
              : t("Нет связи с сервером. Повторите отправку — дубль не создастся.", "Server unavailable. Retry without creating a duplicate.")
            : offlineNow
              ? t("Нет сети. Как только появится подключение, повторите сохранение.", "Offline. Save again when connected.")
              : t("Нет связи с сервером. Проверьте подключение и повторите.", "Server unavailable. Check the connection and retry.")
          : getErrorMessage(err),
      );
    } finally {
      submitting.current = false;
    }
  }

  function confirmAnomalyAndSave() {
    if (!anomalyWarnings || !validation.ok) return;
    anomalyConfirmedRef.current = anomalySignature(
      draft.category,
      validation.payload.amountKopecks,
      draft.date,
      validation.payload.liters ?? null,
    );
    setAnomalyWarnings(null);
    void submitDraft();
  }

  function dismissAnomaly() {
    setAnomalyWarnings(null);
  }

  async function handleSaveAsTemplate() {
    if (!templateKey || isBusy) {
      return;
    }
    const validation = validateTemplateDraft({
      name: templateName,
      category: draft.category,
      amountInput,
      litersInput: draft.litersInput,
      comment: draft.comment,
    });
    if (!validation.ok) {
      setTemplateError(validation.error);
      return;
    }
    setTemplateError(null);
    try {
      const created = await createTemplateMutation.mutateAsync({
        body: validation.payload,
        idempotencyKey: templateKey,
      });
      setTemplateKey(null);
      setTemplateName("");
      onNotify?.(`${t("Шаблон", "Template")} «${created.name}» ${t("сохранён", "saved")}`);
    } catch (err) {
      setTemplateError(getErrorMessage(err));
    }
  }

  function startReceiptApply(baseline: ExpenseDraft) {
    return async (recognized: RecognizedReceiptFields, signal: AbortSignal) => {
      const { date, amountKopecks } = recognized;
      if (date && amountKopecks !== null) {
        try {
          const { entries } = await carApi.bankHistory(signal, { from: date, to: date });
          if (signal.aborted) return;
          // Chat expenses may have no bank link. A linked expense can appear twice.
          const matches = entries.filter((e) => e.date === date && e.amountKopecks === amountKopecks);
          setBankMatches([...new Map(matches.map((e) => [e.expenseId, e])).values()]);
        } catch {
          if (signal.aborted) return;
          onNotify?.(t("Не удалось сверить чек с расходами. Проверьте, нет ли дубля.", "Could not match receipt to expenses. Check for duplicates."));
        }
      }
      setDraft((current) => {
        const next = applyRecognizedDraft(current, baseline.amountInput, baseline.date, recognized);
        const ai = recognized.ai;
        if (!ai || current.source === "qr") return next;
        const category = current.category === baseline.category && !current.fuelPriceInput && !current.litersInput
          ? ai.category : current.category;
        return {
          ...next,
          category,
          litersInput: category === "fuel" && !current.litersInput && !current.fuelPriceInput && ai.litersMl
            ? String(ai.litersMl / 1000).replace(".", ",") : current.litersInput,
          odometerInput: !current.odometerInput && ai.odometerKm ? String(ai.odometerKm) : current.odometerInput,
          comment: current.comment || ai.comment || "",
        };
      });
      if (recognized.ai?.litersMl || recognized.ai?.odometerKm || recognized.ai?.comment) setShowDetails(true);
      setSplitReceipt(needsReceiptSplit(recognized));
    };
  }

  function selectReceipt(file: File) {
    setErrorText(null);
    setCanRetry(false);
    void receipt.select(file, startReceiptApply(draft));
  }

  function scanReceiptQr() {
    setErrorText(null);
    setCanRetry(false);
    receipt.scanQr(startReceiptApply(draft));
  }

  function keepAmountFocus(event: MouseEvent<HTMLButtonElement>) {
    // A quick choice shouldn't dismiss the numeric keyboard. Tab still moves focus normally.
    if (event.button === 0 && document.activeElement === amountInputRef.current) event.preventDefault();
  }

  function handleFormSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    void submitDraft();
  }

  async function handleDelete() {
    if (sheetState?.mode !== "edit" || isBusy || lockedRecord) {
      return;
    }
    clearReceipt();
    setErrorText(null);
    setCanRetry(false);
    try {
      await deleteMutation.mutateAsync(sheetState.expense.id);
      onDeleted(sheetState.expense);
    } catch (err) {
      setErrorText(getErrorMessage(err));
    }
  }

  const title = lockedRecord ? t("Просмотр расхода", "View expense") : isEdit ? t("Редактировать запись", "Edit record") : t("Новый расход", "New expense");
  const selectedCategory = getCategoryMeta(draft.category);
  const today = todayIso();
  const yesterday = yesterdayIso();

  const recognized = receipt.status.kind === "review" ? receipt.status.fields : null;
  const amountRecognized = recognized?.amountKopecks != null && parsedAmount === recognized.amountKopecks &&
    !needsReceiptSplit(recognized);
  const fresh = sheetState?.mode === "add" && !sheetState.resume && !sheetState.repeat && !activeTemplate;
  const dirty = sheetState?.mode === "add" && Boolean(pendingFile || receipt.status.kind !== "idle" ||
    draft.comment || hasDraftInput(draft, createEmptyDraft(sheetState.category)));
  const canResume = fresh && paused && !paused.resume?.stored && !dirty;

  const canScanQr = sheetState?.mode === "add" && isTelegramQrScannerSupported();
  const captureExpanded = Boolean(templateKey || pendingFile || receipt.selectionError || receipt.status.kind !== "idle");

  if (sheetState?.mode === "add" && bankMatches.length) {
    return <ReceiptBankMatch entries={bankMatches} file={pendingFile} back={back}
      onEdit={onEdit} onNew={() => setBankMatches([])} />;
  }

  if (splitReceipt && sheetState?.mode === "add") {
    return (
      <ReceiptExpensesSheet
        back={back}
        resume={splitDraft}
        draft={draft}
        fields={receipt.status.kind === "review" ? receipt.status.fields : undefined}
        file={pendingFile}
        idempotencyKey={sheetState.idempotencyKey}
        onBack={() => {
          setSplitDraft(undefined);
          setSplitReceipt(false);
        }}
        onClose={closeDraft}
        onSubmitting={() => local.session.current?.sending(draft, true)}
        onSaveFailed={() => trackDraft("expense_save_failed")}
        onSaved={(...args) => {
          local.session.current?.discard();
          onSaved(...args);
        }}
      />
    );
  }

  const saving = createMutation.isPending || updateMutation.isPending;
  const totalId = !completion && parsedAmount !== null && !saving ? `${formId}-total` : undefined;
  const saveDescription = [carLabelId, totalId, warningId].filter(Boolean).join(" ") || undefined;

  const odometer = showDetails && (
    <div className="form-cell">
      <label htmlFor={fieldIds.odometer}>{t("Пробег, км", "Mileage, km")}</label>
      <input
        {...fieldProps("odometer", "comment")}
        type="text"
        inputMode="numeric"
        enterKeyHint="next"
        autoComplete="off"
        placeholder={completion ? (completion.missing === "liters" ? t("необязательно", "optional") : t("Введите пробег", "Enter mileage"))
          : carOdometerKm > 0 ? String(carOdometerKm) : t("необязательно", "optional")}
        value={draft.odometerInput}
        onChange={(e) => {
          setDraft((prev) => ({ ...prev, odometerInput: e.target.value }));
          setErrorText(null);
          setCanRetry(false);
        }}
      />
      {fieldError("odometer")}
    </div>
  );

  const templateAction = !readOnly && !completion && (templateKey ? (
    <div className="form-group template-save-panel">
      <div className="template-save-head">
        <label htmlFor="expense-template-name" className="template-save-label">
          {t("Сохранить как шаблон", "Save as template")}
        </label>
        <button
          type="button"
          className="att-text-btn"
          disabled={createTemplateMutation.isPending}
          onClick={() => {
            setTemplateKey(null);
            setTemplateError(null);
          }}
        >
          {t("Отмена", "Cancel")}
        </button>
      </div>
      <div className="odo-inline-row">
        <input
          ref={templateNameRef}
          id="expense-template-name"
          type="text"
          maxLength={60}
          placeholder={`${t("Название, напр.", "Name, e.g.")} ${selectedCategory.templateNamePlaceholder}`}
          value={templateName}
          onChange={(e) => {
            setTemplateName(e.target.value);
            setTemplateError(null);
          }}
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              e.preventDefault();
              void handleSaveAsTemplate();
            }
          }}
        />
        <button
          type="button"
          className="odo-save-btn"
          disabled={createTemplateMutation.isPending || templateName.trim() === ""}
          onClick={() => void handleSaveAsTemplate()}
        >
          {createTemplateMutation.isPending ? "…" : t("Сохранить шаблон", "Save template")}
        </button>
      </div>
      {templateError ? (
        <div className="template-inline-error" role="alert">
          {templateError}
        </div>
      ) : null}
    </div>
  ) : (
    <div>
      <button
        type="button"
        className="template-save-toggle"
        disabled={isBusy}
        onClick={() => {
          flushSync(() => {
            setTemplateName(draft.comment.trim().slice(0, 60));
            setTemplateError(null);
            setTemplateKey(generateIdempotencyKey());
          });
          templateNameRef.current?.focus();
        }}
      >
        <Icon name="bookmark" size={16} /> {t("Сохранить как шаблон", "Save as template")}
      </button>
    </div>
  ));

  return (
    <DraggableSheet
      open={open}
      title={title}
      focusOnOpen={lockedRecord}
      formLayout
      swipeToDismiss={!isEdit}
      onClose={() => closeDraft()}
      dismissDisabled={isBusy}
      leftAction={
        <button
          type="button"
          className="sheet-nav-btn left"
          onClick={() => closeDraft()}
          disabled={isBusy}
        >
          {lockedRecord ? t("Закрыть", "Close") : t("Отмена", "Cancel")}
        </button>
      }
      bottomAction={!lockedRecord && (
        <>
          {carLabel && <div className="expense-car-label" id={carLabelId}>{carLabel}</div>}
          {completion?.reconciled && (
            <div className="expense-car-label" id={warningId}>
              {t("Сохранение снимет отметку о сверке за", "Saving removes the reconciliation mark for")} {formatMonthRu(completion.date.slice(0, 7)).toLowerCase()}.
            </div>
          )}
          <button
            type="submit"
            form={formId}
            className="sheet-primary-btn expense-save"
            disabled={!canSubmit}
            aria-label={t("Сохранить", "Save")}
            aria-describedby={saveDescription}
            aria-busy={saving}
          >
            {saving ? t("Сохраняем…", "Saving…") : (
              <>
                {t("Сохранить", "Save")}
                {!completion && parsedAmount !== null && <span id={totalId} className="tnum">{formatKopecks(parsedAmount)}</span>}
              </>
            )}
          </button>
        </>
      )}
    >
      <form id={formId} className="expense-sheet-form" onSubmit={handleFormSubmit} noValidate>
        {errorText && (
          <div ref={saveErrorRef} className="sheet-error-box" role="alert" tabIndex={-1}>
            <span>{errorText}</span>
            {canRetry && (
              <button type="button" className="sheet-retry-btn" disabled={isBusy} onClick={() => void submitDraft()}>
                {t("Повторить", "Retry")}
              </button>
            )}
          </div>
        )}
        <fieldset
          className="expense-body"
          data-add={isAdd || undefined}
          disabled={isBusy || (canRetry && !isEdit)}
        >
          {isAdd && (
            <div className="expense-capture" data-expanded={captureExpanded || undefined}>
              <ReceiptFilePicker
                label={t("Чек или смета", "Receipt or estimate")}
                receipt={receipt}
                disabled={isBusy}
                reviewCategory
                onSelect={selectReceipt}
                onRefine={(text) => void receipt.refine(text, startReceiptApply(draft))}
                onSplit={() => setSplitReceipt(true)}
                onScanQr={canScanQr ? scanReceiptQr : undefined}
              />
              {templateAction}
            </div>
          )}

          {activeTemplate ? (
            <div className="template-preview-banner" role="status">
              {t("Шаблон «", "Template «")}{activeTemplate.name}»
            </div>
          ) : null}

          {completion ? (
            <div className="form-group">
              <div className="form-cell fuel-payment">
                <span>{t("Заправка", "Fill up")} <time dateTime={completion.date}>{formatFullDateRu(completion.date)}</time></span>
                <strong className="tnum">{formatKopecks(completion.amountKopecks)}</strong>
              </div>
            </div>
          ) : (
            <div className="amount-field">
              <label className="amount-hero" htmlFor={fieldIds.amount}>
                <span>{t("Сумма", "Amount")}</span>
                <span className="amount-hero-value">
                  {isAdd && <span className="amount-hero-sizing" aria-hidden="true">{amountInput || "0"}</span>}
                  {amountRecognized && (
                    <span className="recognized-check" role="img" aria-label={t("Сумма из чека", "Receipt total")}>
                      <Icon name="check" size={16} />
                    </span>
                  )}
                  <input
                    ref={amountInputRef}
                    {...fieldProps("amount")}
                    required
                    aria-label={`${t("Сумма в рублях", "Amount in rubles")} (${selectedCategory.label})`}
                    className="amount-hero-input"
                    data-size={amountInput.length >= 10 ? "long" : amountInput.length >= 8 ? "medium" : undefined}
                    type="text"
                    inputMode="decimal"
                    enterKeyHint="done"
                    autoComplete="off"
                    placeholder="0"
                    value={amountInput}
                    onChange={(e) => {
                      setDraft((prev) => ({ ...prev, amountInput: e.target.value, fuelPriceInput: null }));
                      setErrorText(null);
                      setCanRetry(false);
                    }}
                  />
                  <span className="amount-rub" aria-hidden="true">₽</span>
                </span>
              </label>
              {fieldError("amount")}
            </div>
          )}

          {fresh && local.offers.length > 0 && (
            <ExpenseDraftOffer key={sheetState.idempotencyKey} offers={local.offers}
              cachedKey={paused?.idempotencyKey} dirty={dirty} onResume={resumeStored}
              onDelete={(entry) => {
                if (removeExpenseDraft(entry)) {
                  carApi.recordRetentionEvent({ event: "expense_cancelled", draftId: entry.idempotencyKey });
                } else {
                  setErrorText(t("Не удалось удалить черновик с устройства.", "Could not remove draft from this device."));
                }
              }} />
          )}
          {sheetState?.mode === "add" && local.failed && (
            <div className="sheet-section-note" role="status">{t("Не удалось сохранить черновик на устройстве.", "Could not save draft on this device.")}</div>
          )}

          {showDetails && draft.category === "fuel" && (
            <div className="form-group expense-details expense-readings">
              <div className="form-cell">
                <label htmlFor={fieldIds.liters}>{t("Литры", "Liters")}</label>
                <input
                  {...fieldProps("liters", completion ? "odometer" : "fuelPrice")}
                  type="text"
                  inputMode="decimal"
                  enterKeyHint="next"
                  autoComplete="off"
                  placeholder={completion && completion.missing !== "odometer" ? t("Введите объём", "Enter volume") : t("необязательно", "optional")}
                  value={draft.litersInput}
                  onChange={(e) => {
                    setDraft((prev) => ({ ...prev, litersInput: e.target.value }));
                    setErrorText(null);
                    setCanRetry(false);
                  }}
                />
                {fieldError("liters")}
              </div>
              {completion && odometer}
              <div className="form-cell">
                <label htmlFor={fieldIds.fuelPrice}>{t("Цена, ₽/л", "Price, ₽/L")}</label>
                <input
                  {...fieldProps("fuelPrice", completion ? undefined : "odometer")}
                  tabIndex={completion ? -1 : undefined}
                  readOnly={lockedRecord || !!completion}
                  type="text"
                  inputMode="decimal"
                  enterKeyHint="next"
                  autoComplete="off"
                  placeholder={completion ? "—" : t("необязательно", "optional")}
                  value={priceInput}
                  onChange={(e) => {
                    const fuelPriceInput = e.target.value;
                    setDraft((prev) => ({ ...prev, fuelPriceInput, amountInput: amountInput || prev.amountInput }));
                    setErrorText(null);
                    setCanRetry(false);
                  }}
                />
                {fieldError("fuelPrice")}
              </div>
              {!completion && odometer}
            </div>
          )}

          {showFuelInsight && fuelInsight && (
            <div className="expense-fuel-insight" role="status">
              {fuelInsight.estimatedRangeKm !== null ? (
                <p className="expense-fuel-insight__range">
                  {t("Запас хода ≈", "Range ≈")} {formatOdometerKm(fuelInsight.estimatedRangeKm)}
                </p>
              ) : fuelInsight.filledRangeKm !== null && parsedDraftLiters !== null ? (
                <p className="expense-fuel-insight__range">
                  {t("На этих", "With")} {String(parsedDraftLiters).replace(".", ",")} {t("л ≈", "L ≈")} {formatOdometerKm(fuelInsight.filledRangeKm)}
                </p>
              ) : null}
              {fuelInsight.anomalyPercent !== null && (
                <p className="expense-fuel-insight__anomaly">
                  {t("Расход вырос на +", "Consumption up +")}{fuelInsight.anomalyPercent}{t("% от нормы за 90 дн.", "% vs 90-day average")}
                </p>
              )}
            </div>
          )}

          {completion?.afterKm !== undefined && (
            <div className="maintenance-note">{t("Предыдущий полный бак ·", "Previous full tank ·")} {formatOdometerKm(completion.afterKm)}</div>
          )}
          {completion?.beforeKm !== undefined && (
            <div className="maintenance-note">{t("Следующий полный бак ·", "Next full tank ·")} {formatOdometerKm(completion.beforeKm)}</div>
          )}
          {!completion && (
            <div className="cat-pills" role="group" aria-label={t("Категория расхода", "Expense category")}>
              {CATEGORIES.map((category) => (
                <button
                  key={category.id}
                  type="button"
                  className="cat-pill"
                  disabled={lockedRecord}
                  onMouseDown={keepAmountFocus}
                  aria-pressed={draft.category === category.id}
                  onClick={() => {
                    if (draft.category !== category.id) telegramHaptic("selection");
                    setDraft((prev) => prev.category === category.id ? prev : ({
                      ...prev,
                      category: category.id,
                      amountInput: amountInput || prev.amountInput,
                      fuelPriceInput: null,
                    }));
                    setErrorText(null);
                    setCanRetry(false);
                  }}
                >
                  <CategoryIcon category={category.id} size={21} />{category.label}
                  {draft.category === category.id && (
                    <span className="category-check" aria-hidden="true"><Icon name="check" size={14} /></span>
                  )}
                </button>
              ))}
            </div>
          )}

          {canResume && paused && (
            <div className="draft-resume">
              <button type="button" disabled={isBusy} onClick={() => {
                onOpen(paused);
                setPaused(null);
              }}>
                <Icon name="history" size={18} />
                <span>{t("Вернуть черновик ·", "Restore draft ·")} {getCategoryMeta(paused.category).label}</span>
              </button>
              <button type="button" aria-label={t("Удалить черновик", "Delete draft")} onClick={() => setPaused(null)}>
                <Icon name="close" size={18} />
              </button>
            </div>
          )}

          <div className="form-group expense-details">
            {!completion && (
              <div className="form-cell date-cell">
                <label htmlFor={fieldIds.date}>{t("Дата", "Date")}</label>
                <div className="date-cell-controls">
                  <div className="date-quick-chips" role="group" aria-label={t("Быстрый выбор даты", "Quick date selection")}>
                    {([[today, t("Сегодня", "Today")], [yesterday, t("Вчера", "Yesterday")]] as const).map(([date, label]) => (
                      <button
                        key={label}
                        type="button"
                        className="date-chip"
                        disabled={lockedRecord}
                        aria-pressed={draft.date === date}
                        onMouseDown={keepAmountFocus}
                        onClick={() => {
                          setDraft((prev) => ({ ...prev, date }));
                          setErrorText(null);
                          setCanRetry(false);
                        }}
                      >
                        {label}
                      </button>
                    ))}
                  </div>
                  <input
                    {...fieldProps("date")}
                    required
                    type="date"
                    value={draft.date}
                    aria-label={t("Дата расхода", "Expense date")}
                    onChange={(e) => {
                      setDraft((prev) => ({ ...prev, date: e.target.value }));
                      setErrorText(null);
                      setCanRetry(false);
                    }}
                  />
                </div>
                {fieldError("date")}
              </div>
            )}

            {showDetails ? (
              <>
                {draft.category === "fuel" ? (
                  <>
                    <label className="form-cell fuel-flag">
                      <span>{t("Полный бак", "Full tank")}</span>
                      <input
                        type="checkbox"
                        disabled={lockedRecord}
                        checked={draft.isFullTank}
                        onChange={(e) => setDraft((prev) => ({ ...prev, isFullTank: e.target.checked }))}
                      />
                    </label>
                    <label className="form-cell fuel-flag">
                      <span>{t("Предыдущая заправка пропущена", "Missed previous fill-up")}</span>
                      <input
                        type="checkbox"
                        disabled={lockedRecord}
                        checked={draft.missedPrevious}
                        onChange={(e) => setDraft((prev) => ({ ...prev, missedPrevious: e.target.checked }))}
                      />
                    </label>
                  </>
                ) : odometer}

                {isAdd && !completion && (
                  <ExchangeAmount key={sheetState.idempotencyKey} comment={draft.comment} apply={(amountInput, comment) => {
                    setDraft(prev => ({ ...prev, amountInput, comment, fuelPriceInput: null }));
                    setErrorText(null);
                    setCanRetry(false);
                  }} />
                )}
                <div className="form-cell">
                  <label htmlFor={fieldIds.comment}>{t("Заметка", "Note")}</label>
                  <input
                    {...fieldProps("comment")}
                    type="text"
                    enterKeyHint="done"
                    maxLength={500}
                    placeholder={selectedCategory.commentPlaceholder}
                    value={draft.comment}
                    onChange={(e) => {
                      setDraft((prev) => ({ ...prev, comment: e.target.value }));
                      setErrorText(null);
                      setCanRetry(false);
                    }}
                  />
                  {fieldError("comment")}
                </div>
              </>
            ) : (
              <button
                type="button"
                className="disclosure-btn"
                onClick={() => {
                  flushSync(() => setShowDetails(true));
                  document.getElementById(draft.category === "fuel" ? fieldIds.liters : fieldIds.odometer)?.focus();
                }}
              >
                <span><Icon name="gauge" size={18} />{draft.category === "fuel" ? t("Литры, пробег и заметка", "Liters, mileage and note") : t("Пробег и заметка", "Mileage and note")}</span>
                <span className="chevron">
                  <ChevronRightIcon />
                </span>
              </button>
            )}
          </div>

          {sheetState?.mode === "edit" && !readOnly && !completion && (
            <button type="button" className="repeat-expense" disabled={isBusy} onClick={() => {
              const expense = sheetState.expense;
              flushSync(() => onOpen({
                mode: "add", category: expense.category, repeat: expense,
                expandDetails: expense.liters !== null || Boolean(expense.comment),
                idempotencyKey: generateIdempotencyKey(),
              }));
            }}>
              <Icon name="repeat" size={18} /> {t("Повторить расход", "Repeat expense")}
            </button>
          )}

          {sheetState?.mode === "edit" && sheetState.expense.category === "service" && (
            matchesExpense(draft, sheetState.expense)
              ? <button type="button" className="disclosure-btn" onClick={() => onVisit(sheetState.expense)}>
                <span><Icon name="checklist" size={18} />{t("Заказ-наряд и работы", "Work order and service")}</span>
                <span className="chevron"><ChevronRightIcon /></span>
              </button>
              : <p className="maintenance-note">{t("Сохраните изменения, чтобы перейти к заказ-наряду.", "Save changes to open the work order.")}</p>
          )}

          {sheetState?.mode === "edit" && ((sheetState.expense.lineItems?.length ?? 0) > 0 || sheetState.expense.isRefund) ? (
            <div className="form-group expense-details">
              {sheetState.expense.isRefund && (
                <div className="form-cell">
                  <span>{t("Возврат", "Refund")}{sheetState.expense.refundOfExpenseId ? ` к расходу №${sheetState.expense.refundOfExpenseId}` : ""}</span>
                  <strong>{sheetState.expense.refundReason || t("Причина не указана", "No reason provided")}</strong>
                </div>
              )}
              {(sheetState.expense.lineItems ?? []).map((item, index) => (
                <div className="form-cell" key={`${item.kind}-${item.name}-${index}`}>
                  <span>{item.name}{item.quantity !== 1 ? ` · ${item.quantity}${item.unit ? ` ${item.unit}` : ""}` : ""}</span>
                  <strong className="tnum">{formatKopecks(item.amountKopecks)}</strong>
                </div>
              ))}
            </div>
          ) : null}

          {sheetState?.mode === "edit" && !completion ? (
            <AttachmentSection
              target={{ expenseId: sheetState.expense.id }}
              label={t("Чеки и заказ-наряды", "Receipts and work orders")}
              comparison={{ title: sheetState.expense.comment || t("Расход", "Expense"), date: sheetState.expense.date }}
              onNotify={onNotify}
            />
          ) : null}

          {sheetState?.mode === "edit" && !completion && (
            <Warranties key={sheetState.expense.id} source={{
              target: { expenseId: sheetState.expense.id }, title: draft.comment, date: draft.date,
              km: parseOdometerKm(draft.odometerInput),
            }} onNotify={onNotify} />
          )}

          {!isAdd && templateAction}

        </fieldset>

        {anomalyWarnings && (
          <div ref={anomalyBoxRef} className="expense-anomaly-guard" role="alert">
            {anomalyWarnings.map((warning) => (
              <div key={warning.kind} className="expense-anomaly-item">
                <strong>{warning.title}</strong>
                <p>{warning.detail}</p>
              </div>
            ))}
            <div className="expense-anomaly-actions">
              <button
                type="button"
                className="expense-anomaly-confirm"
                disabled={isBusy}
                onClick={confirmAnomalyAndSave}
              >
                {t("Всё верно, сохранить", "Confirm and save")}
              </button>
              <button
                type="button"
                className="expense-anomaly-fix"
                disabled={isBusy}
                onClick={dismissAnomaly}
              >
                {t("Исправить", "Correct")}
              </button>
            </div>
          </div>
        )}

        {isEdit && !lockedRecord && !completion && (confirmDelete ? (
          <div className="form-group maintenance-confirm">
            <p>{t("Удалить запись? Её гарантии и файлы нельзя будет восстановить.", "Delete record? Warranties and files cannot be restored.")}
              {sheetState?.mode === "edit" && sheetState.expense.category === "service" && t("Сверка заказ-наряда тоже удалится.", "This also deletes the work order match.")}</p>
            <div className="maintenance-actions">
              <button type="button" className="maintenance-action" disabled={isBusy} onClick={() => setConfirmDelete(false)}>{t("Отмена", "Cancel")}</button>
              <button type="button" className="maintenance-action danger" disabled={isBusy} onClick={() => void handleDelete()}>
                {deleteMutation.isPending ? t("Удаляем…", "Deleting…") : t("Да, удалить", "Yes, delete")}
              </button>
            </div>
          </div>
        ) : (
          <button type="button" className="destructive-cell" disabled={isBusy} onClick={() => setConfirmDelete(true)}>
            {t("Удалить запись", "Delete record")}
          </button>
        ))}

      </form>
    </DraggableSheet>
  );
}
