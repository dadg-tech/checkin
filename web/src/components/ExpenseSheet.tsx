import { ledgerLabel } from "../lib/money.ts";
import { exchangeLabel } from "../lib/exchange.ts";
import { ReadingInput } from "./ReadingInput.tsx";
import { fromMetric, regional } from "../lib/regional.ts";
import { ExchangeAmount } from "./ExchangeAmount.tsx";
import { t } from "../lib/i18n.ts";
import { useEffect, useId, useLayoutEffect, useRef, useState, type FormEvent, type KeyboardEvent, type MouseEvent, type RefObject } from "react";
import { flushSync } from "react-dom";
import type { BankEntry, Expense, ExpenseCategory, ExpenseTemplate, FuelCompletion, FuelStats, RetentionDraftEvent } from "@shared/types";
import { ApiError, getErrorMessage, isConnectionError, isRetryableWriteError } from "../lib/api.ts";
import { useCarScope } from "../lib/car-scope.ts";
import { useGarageAccess } from "../lib/garage-access.tsx";
import { CATEGORIES, getCategoryMeta } from "../lib/categories.ts";
import { formatDateRu, formatFullDateRu, formatMonthRu, todayIso, yesterdayIso } from "../lib/date.ts";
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
  volumeUnit,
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
    !current.exchange && !needsReceiptSplit(recognized) && !current.fuelPriceInput && current.amountInput === baselineAmount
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

export type ExpensePreset = "fuel" | "wash" | "full";

export type ExpenseSheetState =
  | {
      mode: "add";
      category: ExpenseCategory;
      preset?: ExpensePreset;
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
  const [fullForm, setFullForm] = useState(false);
  const preset = sheetState?.mode === "add" ? sheetState.preset ?? "full" : "full";
  const compactFuel = sheetState?.mode === "add" && !fullForm && preset === "fuel" && draft.category === "fuel";
  const compactWash = sheetState?.mode === "add" && !fullForm && preset === "wash" && draft.category === "wash";
  const compact = compactFuel || compactWash;
  const { api: carApi, carId, currency } = useCarScope();
  const symbol = currency === "RUB" ? "₽" : currency;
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
        preset: fullForm ? "full" : sheetState.preset,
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
      mode: "add", category: entry.fields.category, preset: "full", expandDetails: true,
      idempotencyKey: entry.idempotencyKey,
      resume: {
        draft: restoreFields(entry), stored: entry, file: null, status: { kind: "idle" },
        retryError: entry.status === "retry" ? t("ExpenseSheet.noServerConfirmationRetryWithoutCreatingADuplicate") : undefined,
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
    setFullForm(false);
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
      const compactStart = (sheetState.preset === "fuel" || sheetState.preset === "wash") && !sheetState.template;
      setShowDetails(
        compactStart
          ? Boolean(sheetState.resume && sheetState.expandDetails)
          : sheetState.template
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
  const volume = draft.gallons?.unit ?? (draft.fuelPriceInput ? "l" : regional.volume);
  const gallons = volume === "l" ? undefined : draft.gallons ?? { unit: volume };
  const priceDriven = draft.category === "fuel" && Boolean(draft.fuelPriceInput);
  const amountInput = priceDriven
    ? parsedAmount === null ? "" : kopecksToInputString(parsedAmount)
    : draft.amountInput;
  const inferredPrice = draft.category === "fuel" && showDetails && draft.fuelPriceInput === null && parsedAmount !== null
    ? computePricePerLiterKopecks(parsedAmount, draft.litersInput, gallons)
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
  const validation = validateExpenseDraft(draft, currency);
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
          ? ledgerLabel(t("ExpenseSheet.enter001To100000000With"))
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
        const opensMore = compact && (
          validation.field === "date" ||
          validation.field === "comment" ||
          validation.field === "fuelPrice" ||
          (compactWash && validation.field === "odometer")
        );
        if (opensMore || (!compact && validation.field !== "amount" && validation.field !== "date")) {
          setShowDetails(true);
        }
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
          setErrorText(t("ExpenseSheet.receiptProcessingQRCodesAndSplitsNeedInternet"));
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
        if (sheetState.expense.exchange && !draft.exchange) updatePayload.exchange = null;
        if (sheetState.expense.category === "fuel" && sheetState.expense.tankStatus === "unknown" &&
          updatePayload.isFullTank === false) {
          updatePayload.tankStatus = "unknown";
        }
        const { liters, odometerKm, isFullTank, missedPrevious, comment } = updatePayload;
        const updated = await updateMutation.mutateAsync({
          id: sheetState.expense.id,
          body: completion && sheetState.fuelMonth ? {
            liters, odometerKm, isFullTank, missedPrevious, ledgerCurrency: currency,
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
              ? t("ExpenseSheet.offlineRetryWhenConnectedThisWillNotCreate")
              : t("ExpenseSheet.serverUnavailableRetryWithoutCreatingADuplicate")
            : offlineNow
              ? t("ExpenseSheet.offlineSaveAgainWhenConnected")
              : t("ExpenseSheet.serverUnavailableCheckTheConnectionAndRetry")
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
      onNotify?.(`${t("ExpenseSheet.template")} «${created.name}» ${t("ExpenseSheet.saved")}`);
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
          onNotify?.(t("ExpenseSheet.couldNotMatchReceiptToExpensesCheckFor"));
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

  const title = lockedRecord ? t("ExpenseSheet.viewExpense") : isEdit ? t("ExpenseSheet.editRecord") : t("ExpenseSheet.newExpense");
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

  const morePanelId = `${formId}-more`;
  const odometerNext = compact ? (showDetails ? "comment" : undefined) : "comment";
  const odometerField = (
    <div className="form-cell">
      <label htmlFor={fieldIds.odometer}>{regional.distance === "mi" ? t("ExpenseSheet.mileageMi") : t("ExpenseSheet.mileageKm")}</label>
      <ReadingInput unit={regional.distance}
        {...fieldProps("odometer", odometerNext)}
        type="text"
        inputMode="numeric"
        enterKeyHint={odometerNext ? "next" : "done"}
        autoComplete="off"
        placeholder={completion ? (completion.missing === "liters" ? t("ExpenseSheet.optional") : t("ExpenseSheet.enterMileage"))
          : carOdometerKm > 0 ? fromMetric(String(carOdometerKm), regional.distance) : t("ExpenseSheet.optional")}
        value={draft.odometerInput}
        onReading={(reading) => {
          setDraft((prev) => ({ ...prev, odometerInput: reading }));
          setErrorText(null);
          setCanRetry(false);
        }}
      />
      {fieldError("odometer")}
    </div>
  );

  const litersNext: DraftField = compact ? "odometer" : completion ? "odometer" : "fuelPrice";
  const litersField = (
    <div className="form-cell">
      <label htmlFor={fieldIds.liters}>{volume === "l" ? t("ExpenseSheet.liters") : volume === "us" ? t("ExpenseSheet.usGallons") : t("ExpenseSheet.imperialGallons")}</label>
      <ReadingInput unit={volume}
        {...fieldProps("liters", litersNext)}
        type="text"
        inputMode="decimal"
        enterKeyHint="next"
        autoComplete="off"
        placeholder={completion && completion.missing !== "odometer" ? t("ExpenseSheet.enterVolume") : t("ExpenseSheet.optional")}
        value={draft.litersInput}
        originalQuantity={draft.gallons?.quantity}
        onReading={(reading, normalized) => {
          const quantity = Number(normalized);
          setDraft((prev) => ({ ...prev, litersInput: reading,
            gallons: volume === "l" ? undefined : { unit: volume, quantity: Number.isFinite(quantity) ? quantity : undefined },
          }));
          setErrorText(null);
          setCanRetry(false);
        }}
      />
      {fieldError("liters")}
    </div>
  );

  const fuelPriceField = (
    <div className="form-cell">
      <label htmlFor={fieldIds.fuelPrice}>{t("ExpenseSheet.price").replace("₽", symbol)}/{volumeUnit(volume)}</label>
      <input
        {...fieldProps("fuelPrice", completion ? undefined : "odometer")}
        tabIndex={completion ? -1 : undefined}
        readOnly={lockedRecord || !!completion || !!draft.exchange}
        type="text"
        inputMode="decimal"
        enterKeyHint="next"
        autoComplete="off"
        placeholder={completion ? "—" : t("ExpenseSheet.optional")}
        value={priceInput}
        onChange={(e) => {
          const fuelPriceInput = e.target.value;
          setDraft((prev) => ({ ...prev, gallons, fuelPriceInput, amountInput: amountInput || prev.amountInput }));
          setErrorText(null);
          setCanRetry(false);
        }}
      />
      {fieldError("fuelPrice")}
    </div>
  );

  const dateField = !completion ? (
    <div className="form-cell date-cell">
      <label htmlFor={fieldIds.date}>{t("ExpenseSheet.date")}</label>
      <div className="date-cell-controls">
        <div className="date-quick-chips" role="group" aria-label={t("ExpenseSheet.quickDateSelection")}>
          {([[today, t("ExpenseSheet.today")], [yesterday, t("ExpenseSheet.yesterday")]] as const).map(([date, label]) => (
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
          aria-label={t("ExpenseSheet.expenseDate")}
          onChange={(e) => {
            setDraft((prev) => ({ ...prev, date: e.target.value }));
            setErrorText(null);
            setCanRetry(false);
          }}
        />
      </div>
      {fieldError("date")}
    </div>
  ) : null;

  const fullTankToggle = (
    <label className="form-cell fuel-flag">
      <span>{t("ExpenseSheet.fullTank")}</span>
      <input
        type="checkbox"
        disabled={lockedRecord}
        checked={draft.isFullTank}
        onChange={(e) => setDraft((prev) => ({ ...prev, isFullTank: e.target.checked }))}
      />
    </label>
  );

  const missedPreviousToggle = (
    <label className="form-cell fuel-flag">
      <span>{t("ExpenseSheet.missedPreviousFillUp")}</span>
      <input
        type="checkbox"
        disabled={lockedRecord}
        checked={draft.missedPrevious}
        onChange={(e) => setDraft((prev) => ({ ...prev, missedPrevious: e.target.checked }))}
      />
    </label>
  );

  const exchangeField = sheetState && !completion && !lockedRecord ? (
    <ExchangeAmount key={sheetState.mode === "add" ? sheetState.idempotencyKey : sheetState.expense.id}
      ledgerCurrency={currency} value={draft.exchange} apply={(amountInput, exchange) => {
      setDraft(prev => ({ ...prev, amountInput, exchange, fuelPriceInput: null }));
      setErrorText(null);
      setCanRetry(false);
    }} />
  ) : null;

  const commentField = (
    <div className="form-cell">
      <label htmlFor={fieldIds.comment}>{t("ExpenseSheet.note")}</label>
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
  );

  const templateAction = !readOnly && !completion && (templateKey ? (
    <div className="form-group template-save-panel">
      <div className="template-save-head">
        <label htmlFor="expense-template-name" className="template-save-label">
          {t("ExpenseSheet.saveAsTemplate")}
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
          {t("ExpenseSheet.cancel")}
        </button>
      </div>
      <div className="odo-inline-row">
        <input
          ref={templateNameRef}
          id="expense-template-name"
          type="text"
          maxLength={60}
          placeholder={`${t("ExpenseSheet.nameEG")} ${selectedCategory.templateNamePlaceholder}`}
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
          {createTemplateMutation.isPending ? "…" : t("ExpenseSheet.saveTemplate")}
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
        <Icon name="bookmark" size={16} /> {t("ExpenseSheet.saveAsTemplate")}
      </button>
    </div>
  ));

  const capturePanel = isAdd ? (
    <div className="expense-capture" data-expanded={captureExpanded || undefined}>
      {currency === "RUB" && <ReceiptFilePicker
        label={t("ExpenseSheet.receiptOrEstimate")}
        receipt={receipt}
        disabled={isBusy}
        reviewCategory
        onSelect={selectReceipt}
        onRefine={(text) => void receipt.refine(text, startReceiptApply(draft))}
        onSplit={() => setSplitReceipt(true)}
        onScanQr={canScanQr ? scanReceiptQr : undefined}
      />}
      {templateAction}
    </div>
  ) : null;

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
          {lockedRecord ? t("ExpenseSheet.close") : t("ExpenseSheet.cancel")}
        </button>
      }
      bottomAction={!lockedRecord && (
        <>
          {carLabel && <div className="expense-car-label" id={carLabelId}>{carLabel}</div>}
          {completion?.reconciled && (
            <div className="expense-car-label" id={warningId}>
              {t("ExpenseSheet.savingRemovesTheReconciliationMarkFor")} {formatMonthRu(completion.date.slice(0, 7)).toLowerCase()}.
            </div>
          )}
          <button
            type="submit"
            form={formId}
            className="sheet-primary-btn expense-save"
            disabled={!canSubmit}
            aria-label={t("ExpenseSheet.save")}
            aria-describedby={saveDescription}
            aria-busy={saving}
          >
            {saving ? t("ExpenseSheet.saving") : (
              <>
                {t("ExpenseSheet.save")}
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
                {t("ExpenseSheet.retry")}
              </button>
            )}
          </div>
        )}
        <fieldset
          className="expense-body"
          data-add={isAdd || undefined}
          disabled={isBusy || (canRetry && !isEdit)}
        >
          {isAdd && !compact && capturePanel}

          {activeTemplate ? (
            <div className="template-preview-banner" role="status">
              {t("ExpenseSheet.template2")}{activeTemplate.name}»
            </div>
          ) : null}

          {completion ? (
            <div className="form-group">
              <div className="form-cell fuel-payment">
                <span>{t("ExpenseSheet.fillUp")} <time dateTime={completion.date}>{formatFullDateRu(completion.date)}</time></span>
                <strong className="tnum">{formatKopecks(completion.amountKopecks)}</strong>
              </div>
            </div>
          ) : (
            <div className="amount-field">
              <label className="amount-hero" htmlFor={fieldIds.amount}>
                <span>{t("ExpenseSheet.amount")}</span>
                <span className="amount-hero-value">
                  {isAdd && <span className="amount-hero-sizing" aria-hidden="true">{amountInput || "0"}</span>}
                  {amountRecognized && (
                    <span className="recognized-check" role="img" aria-label={t("ExpenseSheet.receiptTotal")}>
                      <Icon name="check" size={16} />
                    </span>
                  )}
                  <input
                    ref={amountInputRef}
                    {...fieldProps("amount")}
                    required
                    aria-label={`${currency === "RUB" ? t("ExpenseSheet.amountInRubles") : t("ExpenseSheet.amount") + " " + currency} (${selectedCategory.label})`}
                    className="amount-hero-input"
                    data-size={amountInput.length >= 10 ? "long" : amountInput.length >= 8 ? "medium" : undefined}
                    type="text"
                    inputMode="decimal"
                    enterKeyHint="done"
                    autoComplete="off"
                    placeholder="0"
                    readOnly={lockedRecord || !!draft.exchange}
                    value={amountInput}
                    onChange={(e) => {
                      setDraft((prev) => ({ ...prev, amountInput: e.target.value, fuelPriceInput: null }));
                      setErrorText(null);
                      setCanRetry(false);
                    }}
                  />
                  <span className="amount-rub" aria-hidden="true">{symbol}</span>
                </span>
              </label>
              {fieldError("amount")}
              {draft.exchange && <div className="sheet-section-note">
                {exchangeLabel(draft.exchange, currency)}
                {!lockedRecord && !completion && <button type="button" className="disclosure-btn" onClick={() => setDraft(prev => ({ ...prev, exchange: undefined }))}>
                  {t("ExpenseSheet.removeConversion")}
                </button>}
              </div>}
            </div>
          )}

          {fresh && local.offers.length > 0 && (
            <ExpenseDraftOffer key={sheetState.idempotencyKey} offers={local.offers}
              cachedKey={paused?.idempotencyKey} dirty={dirty} onResume={resumeStored}
              onDelete={(entry) => {
                if (removeExpenseDraft(entry)) {
                  carApi.recordRetentionEvent({ event: "expense_cancelled", draftId: entry.idempotencyKey });
                } else {
                  setErrorText(t("ExpenseSheet.couldNotRemoveDraftFromThisDevice"));
                }
              }} />
          )}
          {sheetState?.mode === "add" && local.failed && (
            <div className="sheet-section-note" role="status">{t("ExpenseSheet.couldNotSaveDraftOnThisDevice")}</div>
          )}

          {compact && (
            <div className="compact-preset-head">
              <span className="compact-category-pill">
                <CategoryIcon category={draft.category} size={18} />
                {selectedCategory.label}
              </span>
              {!showDetails && draft.date !== today && (
                <span className="compact-preset-date tnum">{formatDateRu(draft.date)}</span>
              )}
              <button
                type="button"
                className="compact-change-btn"
                onClick={() => {
                  setFullForm(true);
                  setErrorText(null);
                  setCanRetry(false);
                }}
              >
                {t("ExpenseSheet.change")}
              </button>
            </div>
          )}

          {compactFuel && (
            <div className="form-group expense-details expense-readings expense-readings--compact">
              {litersField}
              {odometerField}
              {fullTankToggle}
            </div>
          )}

          {!compact && showDetails && draft.category === "fuel" && (
            <div className="form-group expense-details expense-readings">
              {litersField}
              {completion && odometerField}
              {fuelPriceField}
              {!completion && odometerField}
            </div>
          )}

          {showFuelInsight && fuelInsight && (
            <div className="expense-fuel-insight" role="status">
              {fuelInsight.estimatedRangeKm !== null ? (
                <p className="expense-fuel-insight__range">
                  {t("ExpenseSheet.range")} {formatOdometerKm(fuelInsight.estimatedRangeKm)}
                </p>
              ) : fuelInsight.filledRangeKm !== null && parsedDraftLiters !== null ? (
                <p className="expense-fuel-insight__range">
                  {t("ExpenseSheet.with")} {String(parsedDraftLiters).replace(".", ",")} {t("ExpenseSheet.l")} {formatOdometerKm(fuelInsight.filledRangeKm)}
                </p>
              ) : null}
              {fuelInsight.anomalyPercent !== null && (
                <p className="expense-fuel-insight__anomaly">
                  {t("ExpenseSheet.consumptionUp")}{fuelInsight.anomalyPercent}{t("ExpenseSheet.vs90DayAverage")}
                </p>
              )}
            </div>
          )}

          {completion?.afterKm !== undefined && (
            <div className="maintenance-note">{t("ExpenseSheet.previousFullTank")} {formatOdometerKm(completion.afterKm)}</div>
          )}
          {completion?.beforeKm !== undefined && (
            <div className="maintenance-note">{t("ExpenseSheet.nextFullTank")} {formatOdometerKm(completion.beforeKm)}</div>
          )}
          {!completion && !compact && (
            <div className="cat-pills" role="group" aria-label={t("ExpenseSheet.expenseCategory")}>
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
                <span>{t("ExpenseSheet.restoreDraft")} {getCategoryMeta(paused.category).label}</span>
              </button>
              <button type="button" aria-label={t("ExpenseSheet.deleteDraft")} onClick={() => setPaused(null)}>
                <Icon name="close" size={18} />
              </button>
            </div>
          )}

          {compact && (
            <button
              type="button"
              className="disclosure-btn compact-more-toggle"
              aria-expanded={showDetails}
              aria-controls={morePanelId}
              onClick={() => setShowDetails((open) => !open)}
            >
              <span><Icon name="sliders" size={18} />{t("ExpenseSheet.more")}</span>
              <span className="chevron"><ChevronRightIcon /></span>
            </button>
          )}

          {compact ? (
            <div className="form-group expense-details compact-more-panel" id={morePanelId} hidden={!showDetails}>
              {capturePanel}
              {dateField}
              {compactFuel && missedPreviousToggle}
              {compactFuel && fuelPriceField}
              {compactWash && odometerField}
              {exchangeField}
              {commentField}
            </div>
          ) : (
            <div className="form-group expense-details">
              {dateField}
              {showDetails ? (
                <>
                  {draft.category === "fuel" ? (
                    <>
                      {fullTankToggle}
                      {missedPreviousToggle}
                    </>
                  ) : odometerField}
                  {exchangeField}
                  {commentField}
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
                  <span><Icon name="gauge" size={18} />{draft.category === "fuel" ? volume === "l" ? t("ExpenseSheet.litersMileageAndNote") : t("ExpenseSheet.gallonsMileageAndNote") : t("ExpenseSheet.mileageAndNote")}</span>
                  <span className="chevron">
                    <ChevronRightIcon />
                  </span>
                </button>
              )}
            </div>
          )}

          {sheetState?.mode === "edit" && !readOnly && !completion && (
            <button type="button" className="repeat-expense" disabled={isBusy} onClick={() => {
              const expense = sheetState.expense;
              flushSync(() => onOpen({
                mode: "add", category: expense.category, preset: "full", repeat: expense,
                expandDetails: expense.liters !== null || Boolean(expense.comment),
                idempotencyKey: generateIdempotencyKey(),
              }));
            }}>
              <Icon name="repeat" size={18} /> {t("ExpenseSheet.repeatExpense")}
            </button>
          )}

          {sheetState?.mode === "edit" && sheetState.expense.category === "service" && (
            matchesExpense(draft, sheetState.expense)
              ? <button type="button" className="disclosure-btn" onClick={() => onVisit(sheetState.expense)}>
                <span><Icon name="checklist" size={18} />{t("ExpenseSheet.workOrderAndService")}</span>
                <span className="chevron"><ChevronRightIcon /></span>
              </button>
              : <p className="maintenance-note">{t("ExpenseSheet.saveChangesToOpenTheWorkOrder")}</p>
          )}

          {sheetState?.mode === "edit" && ((sheetState.expense.lineItems?.length ?? 0) > 0 || sheetState.expense.isRefund) ? (
            <div className="form-group expense-details">
              {sheetState.expense.isRefund && (
                <div className="form-cell">
                  <span>{t("ExpenseSheet.refund")}{sheetState.expense.refundOfExpenseId ? ` к расходу №${sheetState.expense.refundOfExpenseId}` : ""}</span>
                  <strong>{sheetState.expense.refundReason || t("ExpenseSheet.noReasonProvided")}</strong>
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
              label={t("ExpenseSheet.receiptsAndWorkOrders")}
              comparison={{ title: sheetState.expense.comment || t("ExpenseSheet.expense"), date: sheetState.expense.date }}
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
                {t("ExpenseSheet.confirmAndSave")}
              </button>
              <button
                type="button"
                className="expense-anomaly-fix"
                disabled={isBusy}
                onClick={dismissAnomaly}
              >
                {t("ExpenseSheet.correct")}
              </button>
            </div>
          </div>
        )}

        {isEdit && !lockedRecord && !completion && (confirmDelete ? (
          <div className="form-group maintenance-confirm">
            <p>{t("ExpenseSheet.deleteRecordWarrantiesAndFilesCannotBeRestored")}
              {sheetState?.mode === "edit" && sheetState.expense.category === "service" && t("ExpenseSheet.thisAlsoDeletesTheWorkOrderMatch")}</p>
            <div className="maintenance-actions">
              <button type="button" className="maintenance-action" disabled={isBusy} onClick={() => setConfirmDelete(false)}>{t("ExpenseSheet.cancel")}</button>
              <button type="button" className="maintenance-action danger" disabled={isBusy} onClick={() => void handleDelete()}>
                {deleteMutation.isPending ? t("ExpenseSheet.deleting") : t("ExpenseSheet.yesDelete")}
              </button>
            </div>
          </div>
        ) : (
          <button type="button" className="destructive-cell" disabled={isBusy} onClick={() => setConfirmDelete(true)}>
            {t("ExpenseSheet.deleteRecord")}
          </button>
        ))}

      </form>
    </DraggableSheet>
  );
}
