import { useEffect, useLayoutEffect, useRef, useState, type FormEvent, type MouseEvent, type RefObject } from "react";
import { flushSync } from "react-dom";
import type { Expense, ExpenseCategory, FuelCompletion, FuelStats, RetentionDraftEvent } from "@shared/types";
import type { ReceiptUpload } from "../../../components/ExpenseFeedback.ts";
import { getErrorMessage } from "../../../lib/api.ts";
import type { useCarScope } from "../../../lib/car-scope.ts";
import { todayIso } from "../../../lib/date.ts";
import {
  createEmptyDraft, draftFromExpense, draftFromTemplate, expenseAmountKopecks,
  repeatExpense, validateExpenseDraft, type ExpenseDraft,
} from "../../../lib/draft.ts";
import { computeFuelRefuelInsight, type ExpenseAnomalyWarning } from "../../../lib/expense-anomaly-guard.ts";
import { hasDraftInput, restoreFields, type StoredExpenseDraft } from "../../../lib/expense-drafts.ts";
import { locale, t } from "../../../lib/i18n.ts";
import { computePricePerLiterKopecks, kopecksToInputString, parseLiters, parseOdometerKm } from "../../../lib/money.ts";
import { captureAnchor } from "../../../lib/motion/sharedElement.ts";
import { useOfflineQueue } from "../../../lib/offline-queue-context.tsx";
import type { OfflineOperation } from "../../../lib/offline-queue-model.ts";
import { rejectedExpense } from "../../../lib/offline-queue.ts";
import { useDeleteExpenseMutation } from "../../../lib/queries.ts";
import { readingFormat, regional, toMetric } from "../../../lib/regional.ts";
import { telegramHaptic } from "../../../lib/telegram.ts";
import type { useExpenseTrips } from "../../../lib/useExpenseTrips.ts";
import { useExpenseDrafts } from "../useExpenseDrafts.ts";
import { useSaveExpense } from "../useSaveExpense.ts";
import {
  anomalySignature, fieldIds, matchesExpense, mobileFieldIds,
  type DraftField, type ExpenseSheetState, type PausedExpense,
} from "./expenseSheetHelpers.ts";
import { useExpenseTemplateCreation } from "./useExpenseTemplateCreation.ts";
import { useReceiptFieldLift, useReceiptWorkflow } from "./useReceiptWorkflow.ts";

type RecordPanel = "templates" | "details" | null;
const fuelReadingFormat = readingFormat(locale);

interface ExpenseDraftControllerOptions {
  sheetState: ExpenseSheetState | null;
  paused: PausedExpense;
  setPaused: (expense: PausedExpense) => void;
  onOpen: (sheet: ExpenseSheetState) => void;
  scope: ReturnType<typeof useCarScope>;
  carName: string;
  fuelStats?: FuelStats;
  tankVolumeLiters?: number | null;
  recentExpenses?: readonly Expense[];
  onClose: () => void;
  onSaved: (expense: Expense, isNew: boolean, message?: string, receipt?: ReceiptUpload) => void;
  onQueued?: (operation: OfflineOperation) => void;
  onDeleted: (deleted: Expense, canUndo?: boolean) => void;
  onNotify?: (message: string) => void;
  formId: string;
  mobileEntry: boolean;
  nativeMobile: boolean;
  lockedRecord: boolean;
  completion: FuelCompletion | null;
  canAddExpense: boolean;
  canWriteNonFuel: boolean;
  canUseTemplates: boolean;
  canCapture: boolean;
  fuelOnly: boolean;
  trips: ReturnType<typeof useExpenseTrips>;
  recordPanel: RecordPanel;
  setRecordPanel: (panel: RecordPanel) => void;
  resetPresentation: () => void;
  dictating: boolean;
  setDictating: (dictating: boolean) => void;
  back: RefObject<(() => void) | null>;
}

export function useExpenseDraftController({
  sheetState, paused, setPaused, onOpen, scope, carName, fuelStats, tankVolumeLiters, recentExpenses,
  onClose, onSaved, onQueued, onDeleted, onNotify, formId, mobileEntry, nativeMobile, lockedRecord,
  completion, canAddExpense, canWriteNonFuel, canUseTemplates, canCapture, fuelOnly, trips, recordPanel,
  setRecordPanel, resetPresentation, dictating, setDictating, back,
}: ExpenseDraftControllerOptions) {
  const { api: carApi, currency, carId } = scope;
  const open = sheetState !== null;
  const isAdd = sheetState?.mode === "add";
  const isEdit = sheetState?.mode === "edit";
  const editingExpense = isEdit ? sheetState.expense : null;
  const replacementFor = sheetState?.mode === "add" ? sheetState.replacementFor : undefined;
  const original = replacementFor && rejectedExpense(replacementFor);
  const [replacing, setReplacing] = useState(false);
  const [tripChoice, setTripChoice] = useState<number>();
  const initialTripId = editingExpense?.tripId ?? trips.linked[0]?.id ?? 0;
  const selectedTripId = tripChoice ?? initialTripId;
  const tripChanged = selectedTripId !== initialTripId;
  const lastSentTripId = useRef<number | undefined>(undefined);
  const activeTemplate = sheetState?.mode === "add" ? sheetState.template : undefined;

  const [draft, setDraft] = useState<ExpenseDraft>(() => createEmptyDraft("fuel"));
  const [readyDraftId, setReadyDraftId] = useState<string | null>(null);
  const local = useExpenseDrafts(replacementFor ? null : sheetState, draft, paused, setPaused, tripChoice);
  const [showDetails, setShowDetails] = useState(false);
  const [fullForm, setFullForm] = useState(false);
  const preset = sheetState?.mode === "add" ? sheetState.preset ?? "full" : "full";
  const compactFuel = isAdd && !mobileEntry && !fullForm && preset === "fuel" && draft.category === "fuel";
  const compactWash = isAdd && !mobileEntry && !fullForm && preset === "wash" && draft.category === "wash";
  const compact = compactFuel || compactWash;
  const queue = useOfflineQueue();
  const [errorText, setErrorText] = useState<string | null>(null);
  const [checkedField, setCheckedField] = useState<DraftField | null>(null);
  const saveErrorRef = useRef<HTMLDivElement>(null);
  const [canRetry, setCanRetry] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [anomalyWarnings, setAnomalyWarnings] = useState<ExpenseAnomalyWarning[] | null>(null);
  const anomalyConfirmedRef = useRef<string | null>(null);
  const anomalyBoxRef = useRef<HTMLDivElement>(null);
  const amountInputRef = useRef<HTMLInputElement | null>(null);
  const discardDialog = useRef<HTMLDialogElement>(null);
  const [litersEdit, setLitersEdit] = useState<{ raw: string; metric: string; unit: typeof regional.volume }>();
  const submitting = useRef(false);

  const inboundDraftId = sheetState?.mode === "add" ? sheetState.inboundDraftId : undefined;
  const parsedAmount = expenseAmountKopecks(draft);
  const volume = draft.gallons?.unit ?? (draft.fuelPriceInput ? "l" : regional.volume);
  const gallons = volume === "l" ? undefined : draft.gallons ?? { unit: volume };
  const priceDriven = draft.category === "fuel" && (mobileEntry ? draft.fuelPriceInput !== null : Boolean(draft.fuelPriceInput));
  const amountInput = priceDriven
    ? parsedAmount === null || draft.fuelPriceInput === "" ? "" : kopecksToInputString(parsedAmount)
    : draft.amountInput;

  const workflow = useReceiptWorkflow({
    carApi, currency, canCapture, fuelOnly, mobileEntry, inboundDraftId, draft, parsedAmount,
    setDraft, setShowDetails, clearSaveError, onNotify,
  });
  const { receipt, pendingFile, clearReceipt, readingReceipt, splitReceipt, splitDraft, bankMatches } = workflow;
  const saveExpense = useSaveExpense();
  const deleteMutation = useDeleteExpenseMutation();
  const saving = saveExpense.isPending || replacing;
  const deleting = deleteMutation.isPending;
  const expenseBusy = saving || deleting;
  const template = useExpenseTemplateCreation({
    canUseTemplates, expenseBusy, draft, amountInput, amountInputRef, setDraft, onNotify,
    setTemplateId: (id) => local.session.current?.setTemplateId(id),
    closeTemplatePanel() {
      setLitersEdit(undefined);
      setRecordPanel(null);
    },
    clearTemplateApplyErrors() {
      clearSaveError();
      setCheckedField(null);
    },
  });
  const { templateNote } = template;
  const isBusy = expenseBusy || template.pending;

  function clearSaveError() {
    setErrorText(null);
    setCanRetry(false);
  }

  function trackDraft(event: RetentionDraftEvent) {
    if (sheetState?.mode === "add") {
      carApi.recordRetentionEvent({ event, draftId: sheetState.idempotencyKey });
    }
  }

  function closeDraft(split = splitDraft) {
    if (isBusy || submitting.current) return;
    trackDraft("expense_dismissed");
    if (replacementFor) { onClose(); return; }
    const status = workflow.pauseStatus();
    const stored = local.session.current?.flush();
    if (sheetState?.mode === "add" && (stored || split || pendingFile || (status.kind === "reading" && status.localFile) ||
      tripChoice !== sheetState.tripId || draft.comment || hasDraftInput(draft, createEmptyDraft(sheetState.category)))) {
      // A retry must keep its original key even when the form was dismissed.
      setPaused({
        mode: "add", category: draft.category, expandDetails: mobileEntry ? recordPanel === "details" : showDetails,
        tripId: canRetry ? lastSentTripId.current : tripChoice,
        inboundDraftId: sheetState.inboundDraftId,
        preset: fullForm ? "full" : sheetState.preset,
        template: activeTemplate, idempotencyKey: sheetState.idempotencyKey,
        resume: {
          draft, file: pendingFile, status, stored, templateId: local.session.current?.templateId,
          split: split && { draft: split, open: splitReceipt },
          retryError: canRetry ? errorText ?? undefined : undefined,
        },
      });
    }
    onClose();
  }

  function requestClose() {
    if (discardDialog.current?.open) { discardDialog.current.close(); return; }
    if (dictating) { setDictating(false); return; }
    const changedCorrection = sheetState?.mode === "add" && replacementFor &&
      (draft !== sheetState.resume?.draft || tripChoice !== sheetState.tripId);
    if (mobileEntry && (changedCorrection || (isEdit && editingExpense && (!matchesExpense(draft, editingExpense) ||
      tripChanged)))) {
      discardDialog.current?.showModal();
      return;
    }
    closeDraft();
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
      mode: "add", category: entry.fields.category, preset: "full", expandDetails: true, tripId: entry.tripId,
      idempotencyKey: entry.idempotencyKey,
      inboundDraftId: entry.inboundDraftId,
      resume: {
        draft: restoreFields(entry), stored: entry, file: null, status: { kind: "idle" }, templateId: entry.templateId,
        retryError: entry.status === "retry" ? t("ExpenseSheet.noServerConfirmationRetryWithoutCreatingADuplicate") : undefined,
      },
    });
  }

  useLayoutEffect(() => {
    if (!open || splitReceipt || bankMatches.length) return;
    back.current = requestClose;
    return () => { back.current = null; };
  });

  useLayoutEffect(() => {
    workflow.reset(sheetState?.mode === "add" ? sheetState.resume : undefined);
    setConfirmDelete(false);
    setReadyDraftId(sheetState?.mode === "add" ? sheetState.idempotencyKey : null);
    setFullForm(false);
    setTripChoice(sheetState?.mode === "add" ? sheetState.tripId : undefined);
    lastSentTripId.current = sheetState?.mode === "add" ? sheetState.tripId : undefined;
    resetPresentation();
    templateNote.current = sheetState?.mode === "add" ? sheetState.template?.comment : undefined;
    setLitersEdit(undefined);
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
      workflow.restore(sheetState, nextDraft);
    } else {
      setDraft(draftFromExpense(sheetState.expense));
      setShowDetails(true);
    }
    const retryError = sheetState.mode === "add" ? sheetState.resume?.retryError : undefined;
    setErrorText(retryError ?? null);
    setCheckedField(null);
    setCanRetry(Boolean(retryError));
    template.resetCreation();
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
    if (input && (mobileEntry && isEdit || sheetState.mode === "add" && (sheetState.repeat || sheetState.template?.amountKopecks != null))) {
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

  useReceiptFieldLift(workflow, draft, open, formId);

  const mobileFuel = mobileEntry && draft.category === "fuel";
  const inferredPrice = draft.category === "fuel" && (showDetails || mobileFuel) && draft.fuelPriceInput === null && parsedAmount !== null
    ? computePricePerLiterKopecks(parsedAmount, draft.litersInput, gallons)
    : null;
  const priceInput = draft.fuelPriceInput ?? (inferredPrice === null ? "" : kopecksToInputString(inferredPrice));
  const parsedDraftLiters = draft.category === "fuel" ? parseLiters(draft.litersInput) : null;
  const unchanged = completion && matchesExpense(draft, completion);
  const hasAmount = mobileEntry && nativeMobile
    ? parsedAmount !== null || (priceDriven && Boolean(draft.fuelPriceInput?.trim()))
    : mobileEntry || amountInput.trim() !== "" || priceDriven;
  const canSaveCategory = (category: ExpenseCategory) => canAddExpense && (canWriteNonFuel || category === "fuel");
  const draftAllowed = canSaveCategory(draft.category) && (canCapture || (!pendingFile && receipt.status.kind === "idle"));
  const canSubmit = draftAllowed && hasAmount && !unchanged && !lockedRecord && !isBusy && !readingReceipt && !canRetry && !(mobileEntry && trips.loading);
  const today = todayIso();
  const validation = mobileEntry && draft.date > today
    ? { ok: false, field: "date", error: t("ExpenseSheet.expenseDateCannotBeInTheFuture") } as const
    : mobileFuel && draft.fuelPriceInput === ""
      ? { ok: false, field: "fuelPrice", error: t("ExpenseSheet.enterAPriceGreaterThanZero") } as const
      : validateExpenseDraft(draft, currency);
  const addTripId = canRetry ? lastSentTripId.current : tripChoice ?? (!replacementFor && mobileEntry && trips.options.length ? 0 : undefined);
  const draftId = !lockedRecord && sheetState?.mode === "add" ? sheetState.idempotencyKey : null;
  const draftShown = readyDraftId === draftId &&
    (splitReceipt || receipt.status.kind === "review" || validation.ok);
  useEffect(() => {
    if (draftId) carApi.recordRetentionEvent({ event: "expense_started", draftId });
  }, [carApi, draftId]);
  useEffect(() => {
    if (draftId && draftShown) carApi.recordRetentionEvent({ event: "expense_draft_shown", draftId });
  }, [carApi, draftId, draftShown]);
  // Keep draft and mutation hooks mounted, but don't build a hidden form on
  // every compact navigation or render the previous draft before initialization.
  const formHidden = (!open && nativeMobile) ||
    (mobileEntry && sheetState?.mode === "add" && readyDraftId !== sheetState.idempotencyKey);

  const editingExpenseId = editingExpense?.id ?? null;
  const parsedDraftOdometer = parseOdometerKm(draft.odometerInput);
  const fuelInsight = !formHidden && draft.category === "fuel"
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
  const issue = !validation.ok && checkedField === validation.field ? validation : null;

  function entryFieldId(field: DraftField) {
    return (mobileEntry ? mobileFieldIds : fieldIds)[field];
  }

  function revealValidationError(field: DraftField) {
    // Mount the field and its description before moving focus.
    flushSync(() => {
      clearSaveError();
      setCheckedField(field);
      if (mobileEntry) {
        if (field === "comment" || field === "odometer") setRecordPanel("details");
      } else if (compact
        ? field === "date" || field === "comment" || field === "fuelPrice" || (compactWash && field === "odometer")
        : field === "odometer" || field === "comment" || field === "liters" || field === "fuelPrice") {
        setShowDetails(true);
      }
    });
    const input = document.getElementById(entryFieldId(field));
    input?.focus({ preventScroll: true });
    input?.closest(".field, .form-cell, .amount-field")?.scrollIntoView({ block: "nearest" });
  }

  function keepFocusUntilValidation(event: MouseEvent<HTMLButtonElement>) {
    // Blur can grow the sticky error footer over the pressed button before click.
    if (event.button === 0 && !validation.ok) event.preventDefault();
  }

  async function submitDraft() {
    if (!sheetState || !draftAllowed || unchanged || lockedRecord || isBusy || submitting.current || readingReceipt || (mobileEntry && trips.loading)) {
      return;
    }

    if (!validation.ok) {
      trackDraft("expense_save_failed");
      telegramHaptic("error");
      revealValidationError(validation.field);
      return;
    }

    const anomalyAmountKopecks = validation.payload.amountKopecks;
    const anomalyLiters = validation.payload.liters ?? null;
    setErrorText(null);
    submitting.current = true;
    if (replacementFor) setReplacing(true);
    const session = local.session.current;
    const offlineNow = !queue.isOnline || (typeof navigator !== "undefined" && navigator.onLine === false);
    const queueableAdd = sheetState.mode === "add" &&
      !pendingFile && receipt.status.kind === "idle" && !splitReceipt && !splitDraft && !bankMatches.length && Boolean(onQueued);

    try {
      const result = sheetState.mode === "add"
        ? await saveExpense.save({
            mode: "add",
            body: {
              ...validation.payload,
              templateId: original?.templateId ?? session?.templateId ?? null,
              ...(original?.expectedServicePayments !== undefined && { expectedServicePayments: original.expectedServicePayments }),
              source: pendingFile && draft.source !== "qr" ? "photo" : draft.source,
              tripId: addTripId,
              inboundDraftId: sheetState.inboundDraftId,
            },
            idempotencyKey: sheetState.idempotencyKey,
            carId,
            carName,
            queueable: queueableAdd,
            replacementFor,
            confirmedAnomalySignature: anomalyConfirmedRef.current,
            skipAnomalyCheck: canRetry,
            tankVolumeLiters,
            recentExpenses,
            beforeCreate: () => {
              const source = pendingFile && draft.source !== "qr" ? "photo" : draft.source;
              lastSentTripId.current = addTripId;
              session?.sending({ ...draft, source }, false, addTripId);
            },
          })
        : await (() => {
            const updatePayload = { ...validation.updatePayload };
            if (tripChanged) updatePayload.tripId = selectedTripId;
            if (sheetState.expense.exchange && !draft.exchange) updatePayload.exchange = null;
            if (sheetState.expense.category === "fuel" && sheetState.expense.tankStatus === "unknown" &&
              updatePayload.isFullTank === false) {
              updatePayload.tankStatus = "unknown";
            }
            const { liters, odometerKm, isFullTank, missedPrevious, comment } = updatePayload;
            return saveExpense.save({
              mode: "edit",
              id: sheetState.expense.id,
              body: completion && sheetState.fuelMonth ? {
                liters, odometerKm, isFullTank, missedPrevious, ledgerCurrency: currency,
                ...(draft.comment !== completion.comment && { comment }),
                fuelCompletion: {
                  month: sheetState.fuelMonth, updatedAt: completion.updatedAt, reconciled: completion.reconciled,
                },
              } : updatePayload,
              anomalyCheck: {
                category: draft.category,
                amountKopecks: anomalyAmountKopecks,
                date: draft.date,
                liters: anomalyLiters,
              },
              confirmedAnomalySignature: anomalyConfirmedRef.current,
              tankVolumeLiters,
              recentExpenses,
            });
          })();

      switch (result.kind) {
        case "needsConfirmation":
          setAnomalyWarnings(result.warnings);
          return;
        case "saved": {
          setAnomalyWarnings(null);
          setCheckedField(null);
          const savedEl = document.getElementById(formId)
            ?? document.getElementById("rec-submit")
            ?? document.querySelector<HTMLElement>(".mobile-record-sheet, .ios-sheet");
          if (savedEl) captureAnchor("saved-entry", savedEl);
          if (sheetState.mode === "add") {
            session?.discard();
            onSaved(result.expense, true, undefined, pendingFile && result.expense.attachmentCount === 0
              ? { file: pendingFile, idempotencyKey: sheetState.idempotencyKey }
              : undefined);
          } else {
            onSaved(result.expense, false);
          }
          return;
        }
        case "queued":
          setAnomalyWarnings(null);
          setCheckedField(null);
          local.session.current?.discard();
          if (!replacementFor) setPaused(null);
          onQueued?.(result.operation);
          return;
        case "offlineBlocked":
          trackDraft("expense_save_failed");
          telegramHaptic("error");
          setCanRetry(false);
          setErrorText(t("ExpenseSheet.receiptProcessingQRCodesAndSplitsNeedInternet"));
          return;
        case "retryable":
          trackDraft("expense_save_failed");
          telegramHaptic("error");
          setCanRetry(true);
          setErrorText(
            result.queueFailed
              ? getErrorMessage(result.error)
              : sheetState.mode === "add"
                ? offlineNow
                  ? t("ExpenseSheet.offlineRetryWhenConnectedThisWillNotCreate")
                  : t("ExpenseSheet.serverUnavailableRetryWithoutCreatingADuplicate")
                : offlineNow
                  ? t("ExpenseSheet.offlineSaveAgainWhenConnected")
                  : t("ExpenseSheet.serverUnavailableCheckTheConnectionAndRetry"),
          );
          return;
        case "rejected":
          trackDraft("expense_save_failed");
          telegramHaptic("error");
          session?.rejected(draft, tripChoice);
          setCanRetry(false);
          setErrorText(getErrorMessage(result.error));
          return;
      }
    } finally {
      submitting.current = false;
      if (replacementFor) setReplacing(false);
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

  function changeAmount(amountInput: string) {
    setDraft((prev) => ({ ...prev, amountInput, fuelPriceInput: null }));
    clearSaveError();
  }

  function changeLiters(reading: string, normalized: string) {
    const quantity = Number(normalized);
    setDraft((prev) => ({ ...prev, litersInput: reading,
      gallons: volume === "l" ? undefined : { unit: volume, quantity: Number.isFinite(quantity) ? quantity : undefined },
    }));
    clearSaveError();
  }

  function changeMobileLiters(raw: string) {
    const withoutTrailingDecimal = raw.trim().replace(/[.,]$/, "");
    const normalized = fuelReadingFormat.normalize(withoutTrailingDecimal || raw, volume);
    const metric = toMetric(normalized, volume);
    setLitersEdit({ raw, metric, unit: volume });
    changeLiters(metric, normalized);
  }

  function changePrice(fuelPriceInput: string) {
    setDraft((prev) => ({ ...prev, gallons, fuelPriceInput, amountInput: amountInput || prev.amountInput }));
    clearSaveError();
  }

  function changeCategory(category: ExpenseCategory) {
    if (draft.category !== category) {
      telegramHaptic("selection");
      const clearTemplateNote = mobileEntry && draft.comment === templateNote.current;
      if (mobileEntry) templateNote.current = undefined;
      setDraft((prev) => ({
        ...prev, category, amountInput: amountInput || prev.amountInput, fuelPriceInput: null,
        ...(clearTemplateNote && { comment: "" }),
      }));
    }
    if (mobileEntry) {
      amountInputRef.current?.focus({ preventScroll: true });
    }
    clearSaveError();
  }

  function validateRecordTemplate() {
    if (validation.ok) return true;
    revealValidationError(validation.field);
    return false;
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
    clearSaveError();
    try {
      const { tripId, canUndo } = await deleteMutation.mutateAsync(sheetState.expense);
      onDeleted({ ...sheetState.expense, tripId }, canUndo);
    } catch (err) {
      setErrorText(getErrorMessage(err));
    }
  }

  const fresh = sheetState?.mode === "add" && !sheetState.resume && !sheetState.repeat && !activeTemplate;
  const dirty = sheetState?.mode === "add" && Boolean(pendingFile || receipt.status.kind !== "idle" ||
    draft.comment || hasDraftInput(draft, createEmptyDraft(sheetState.category)));
  // A draft can predate the switch to the fuel-only role.
  const pausedAllowed = paused && canSaveCategory(paused.category) && (canWriteNonFuel ||
    (!paused.template && !paused.resume?.templateId && !paused.resume?.file && !paused.resume?.split &&
      (!paused.resume || paused.resume.status.kind === "idle")));
  const draftOffers = local.offers.filter(offer => canSaveCategory(offer.fields.category) &&
    (canWriteNonFuel || !offer.templateId) && (offer.idempotencyKey !== paused?.idempotencyKey || pausedAllowed));
  const canResume = fresh && paused && pausedAllowed && !paused.resume?.stored && !dirty;

  function cancelStoredDraft(draftId: string) {
    carApi.recordRetentionEvent({ event: "expense_cancelled", draftId });
  }

  function discardTemplateSession(id: number) {
    if (local.session.current?.templateId === id) local.session.current.setTemplateId(null);
  }

  function startSplitSubmission(tripId?: number) {
    local.session.current?.sending(draft, true, tripId);
  }

  function finishSplitSubmission(...args: Parameters<typeof onSaved>) {
    const savedEl = document.querySelector<HTMLElement>(".mobile-record-sheet, .ios-sheet");
    if (savedEl) captureAnchor("saved-entry", savedEl);
    local.session.current?.discard();
    onSaved(...args);
  }

  return {
    draft, setDraft, formHidden, activeTemplate, compact, compactFuel, compactWash, showDetails, setShowDetails,
    setFullForm, saving, deleting, isBusy, canSubmit, canRetry, setCanRetry, errorText, setErrorText, clearSaveError,
    confirmDelete, setConfirmDelete, anomalyWarnings, anomalyBoxRef, confirmAnomalyAndSave, dismissAnomaly,
    amountInput, parsedAmount, priceDriven, priceInput, volume, gallons, litersEdit, fuelReadingDecimal: fuelReadingFormat.decimal,
    fuelInsight, showFuelInsight, parsedDraftLiters, parsedDraftOdometer, mobileFuel, today, amountInputRef,
    saveErrorRef, discardDialog, issue, validation, setCheckedField, entryFieldId,
    selectedTripId, addTripId, tripChanged, setTripChoice, fresh, dirty, canResume, draftOffers, localFailed: local.failed,
    closeDraft, requestClose, resumeStored, cancelStoredDraft, discardTemplateSession, trackDraft,
    startSplitSubmission, finishSplitSubmission, keepFocusUntilValidation, changeAmount, changeCategory, changeLiters,
    changeMobileLiters, changePrice, validateRecordTemplate, handleFormSubmit, submitDraft, handleDelete, workflow, template,
  };
}
