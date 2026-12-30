import "../styles/records.css";
import "../styles/secondary.css";
import { useMotion } from "../lib/motion/MotionProvider.tsx";
import { spring } from "../lib/motion/presets.ts";
import { useGridPill } from "../lib/motion/useGridPill.ts";
import { ledgerLabel } from "../lib/money.ts";
import { readingFormat, regional, toMetric } from "../lib/regional.ts";
import { useOptionalWorkspaceSession } from "../lib/workspace-session.ts";
import { ExchangeAmount } from "./ExchangeAmount.tsx";
import { locale, t } from "../lib/i18n.ts";
import { lazy, Suspense, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type FormEvent, type KeyboardEvent, type MouseEvent, type RefObject } from "react";
import { flushSync } from "react-dom";
import type { BankEntry, Expense, ExpenseCategory, ExpenseTemplate, FuelStats, RetentionDraftEvent } from "@shared/types";
import { getErrorMessage } from "../lib/api.ts";
import { useCarScope } from "../lib/car-scope.ts";
import { useGarageAccess } from "../lib/garage-access.tsx";
import { CATEGORIES, getCategoryMeta } from "../lib/categories.ts";
import { todayIso } from "../lib/date.ts";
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
import { hasDraftInput, restoreFields, type StoredExpenseDraft } from "../lib/expense-drafts.ts";
import { computeFuelRefuelInsight, type ExpenseAnomalyWarning } from "../lib/expense-anomaly-guard.ts";
import type { OfflineOperation } from "../lib/offline-queue-model.ts";
import { useOfflineQueue } from "../lib/offline-queue-context.tsx";
import { rejectedExpense } from "../lib/offline-queue.ts";
import {
  computePricePerLiterKopecks,
  parseLiters,
  parseOdometerKm,
  kopecksToInputString,
} from "../lib/money.ts";
import {
  useCreateTemplateMutation,
  useDeleteExpenseMutation,
  useServiceLogsQuery,
  useTemplatesQuery,
  useWorkOrderQuery,
} from "../lib/queries.ts";
import { useSaveExpense } from "../features/expenses/useSaveExpense.ts";
import { telegramHaptic } from "../lib/telegram.ts";
import { validateTemplateDraft } from "../lib/templates.ts";
import { tripDates } from "../lib/trips.ts";
import { useExpenseTrips } from "../lib/useExpenseTrips.ts";
import { useExpenseDrafts } from "./useExpenseDrafts.ts";
import { Icon } from "../ui/Icon.tsx";
import type { ReceiptUpload } from "./ExpenseFeedback.ts";
import { LazySheet } from "./LazySheet.tsx";
import type { SplitDraft } from "./ReceiptExpensesSheet.tsx";
import { needsReceiptSplit, ReceiptFilePicker, useReceiptFile, type RecognizedReceiptFields, type ReceiptStatus } from "./ReceiptFilePicker.tsx";
import {
  anomalySignature,
  applyRecognizedDraft,
  canCorrectExpense,
  detectAppliedReceiptFields,
  fieldIds,
  matchesExpense,
  type AppliedReceiptField,
  type DraftField,
  type ExpensePreset,
  type ExpenseSheetState,
  type PausedExpense,
} from "../features/expenses/sheet/expenseSheetHelpers.ts";
import { captureAnchor } from "../lib/motion/sharedElement.ts";
import type { ReceiptLiftHandle } from "../lib/motion/fieldLift.ts";
import {
  ExpenseCommentField,
  ExpenseDateField,
  ExpenseFuelPriceField,
  ExpenseFullTankToggle,
  ExpenseLitersField,
  ExpenseMissedPreviousToggle,
  ExpenseOdometerField,
  type ExpenseFieldProps,
} from "../features/expenses/sheet/ExpenseReadingsFields.tsx";
import { DesktopExpenseSheetView } from "../features/expenses/sheet/DesktopExpenseSheetView.tsx";
import { MobileExpenseSheetView } from "../features/expenses/sheet/MobileExpenseSheetView.tsx";

import type { ExpenseTemplateValues } from "../features/expenses/sheet/MobileExpenseTemplates.tsx";
import "../features/expenses/sheet/ExpenseMobileEntry.css";

export type { ExpensePreset, ExpenseSheetState, PausedExpense };

const ExpenseTemplatePanel = lazy(() => import("../features/expenses/sheet/ExpenseTemplatePanel.tsx")
  .then(m => ({ default: m.ExpenseTemplatePanel })));
const ReceiptBankMatch = lazy(() => import("./ReceiptBankMatch.tsx").then(m => ({ default: m.ReceiptBankMatch })));
const ReceiptExpensesSheet = lazy(() => import("./ReceiptExpensesSheet.tsx").then(m => ({ default: m.ReceiptExpensesSheet })));
const fuelReadingFormat = readingFormat(locale);
const mobileFieldIds = { ...fieldIds, amount: "rec-amount", liters: "rec-liters", fuelPrice: "rec-price", date: "rec-day", comment: "rec-note" };
const recordCategories = [
  { id: "fuel", icon: "fuel", label: t("ExpenseSheet.fuel") },
  { id: "wash", icon: "drop", label: t("ExpenseSheet.carWash") },
  { id: "parking", icon: "parking", label: t("ExpenseSheet.parking") },
  { id: "service", icon: "wrench", label: t("ExpenseSheet.service") },
  { id: "insurance", icon: "shield", label: t("ExpenseSheet.insurance") },
  { id: "tires", icon: "tires", label: t("categories.tires") },
  { id: "other", icon: "tag", label: t("ExpenseSheet.other") },
] as const;
const fuelCategories = recordCategories.filter(item => item.id === "fuel");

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
  onDeleted: (deleted: Expense, canUndo?: boolean) => void;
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
  const desktopFormId = useId();
  const isAdd = sheetState?.mode === "add";
  const isEdit = sheetState?.mode === "edit";
  const completion = sheetState?.mode === "edit" && sheetState.fuelMonth ? sheetState.expense : null;
  const { canAddExpense, canChangeExpense, canWriteNonFuel, fuelOnly, readOnly } = useGarageAccess();
  const { api: carApi, userId, carId, currency } = useCarScope();
  const replacementFor = sheetState?.mode === "add" ? sheetState.replacementFor : undefined;
  const original = replacementFor && rejectedExpense(replacementFor);
  const [replacing, setReplacing] = useState(false);
  const mobile = useOptionalWorkspaceSession();
  const categories = fuelOnly ? fuelCategories : recordCategories;
  const lockedRecord = sheetState?.mode === "edit"
    ? !canChangeExpense(sheetState.expense)
    : replacementFor
      ? !canCorrectExpense(replacementFor, { userId, carId, currency, canAddExpense, canWriteNonFuel })
      : !canAddExpense || (fuelOnly && sheetState?.category !== "fuel");
  const canCapture = isAdd && canWriteNonFuel && !replacementFor;
  const canUseTemplates = canWriteNonFuel && !completion && !replacementFor;
  const mobileEntry = !!mobile && open && !lockedRecord && !completion;
  const formId = mobileEntry ? "record-form" : desktopFormId;
  const carLabelId = carLabel && !lockedRecord ? `${formId}-car` : undefined;
  const warningId = completion?.reconciled ? `${formId}-warning` : undefined;
  const editingExpense = sheetState?.mode === "edit" ? sheetState.expense : null;
  const serviceEdit = mobileEntry && editingExpense?.category === "service";
  const workOrder = useWorkOrderQuery(serviceEdit ? editingExpense.id : undefined);
  const serviceLogs = useServiceLogsQuery(serviceEdit);
  const workLinked = mobileEntry && !!editingExpense && (Boolean(workOrder.data) ||
    editingExpense.links?.some(link => link.targetType === "work_order" || link.targetType === "service_log") ||
    serviceLogs.data?.items.some(log => log.expenseId === editingExpense.id));
  const trips = useExpenseTrips(editingExpense, mobileEntry);
  const tripOptions = useMemo(() => trips.options.map(trip => <option key={trip.id} value={trip.id}>
    {trip.name} · {trip.endDate ? tripDates(trip) : t("ExpenseSheet.active")}
  </option>), [trips.options]);
  const [tripChoice, setTripChoice] = useState<number>();
  const initialTripId = editingExpense?.tripId ?? trips.linked[0]?.id ?? 0;
  const selectedTripId = tripChoice ?? initialTripId;
  const tripChanged = selectedTripId !== initialTripId;
  const lastSentTripId = useRef<number | undefined>(undefined);
  const [detailsMounted, setDetailsMounted] = useState(false);
  const [recordPanel, selectPanel] = useState<"templates" | "details" | null>(null);
  const templates = useTemplatesQuery(mobileEntry && canUseTemplates && !workLinked && recordPanel === "templates");
  function setRecordPanel(panel: typeof recordPanel) {
    // Keep receipt and attachment state alive once the details have been opened.
    if (panel === "details") setDetailsMounted(true);
    selectPanel(panel);
  }
  const [dictating, setDictating] = useState(false);
  const [voiceError, setVoiceError] = useState("");
  const templateNote = useRef<string | undefined>(undefined);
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
  const symbol = currency === "RUB" ? "₽" : currency;
  const queue = useOfflineQueue();
  const receipt = useReceiptFile(canCapture && currency === "RUB", currency === "RUB");
  const [bankMatches, setBankMatches] = useState<BankEntry[]>([]);
  const [splitReceipt, setSplitReceipt] = useState(false);
  const [savedSplit, setSavedSplit] = useState<{ status: ReceiptStatus; draft: SplitDraft }>();
  const splitDraft = savedSplit?.status === receipt.status ? savedSplit.draft : undefined;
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
  const discardDialog = useRef<HTMLDialogElement>(null);
  const [litersEdit, setLitersEdit] = useState<{ raw: string; metric: string; unit: typeof regional.volume }>();
  const submitting = useRef(false);
  const pendingReceiptLift = useRef<AppliedReceiptField[] | null>(null);
  const receiptLitersBaseline = useRef("");
  const receiptLiftHandle = useRef<ReceiptLiftHandle | null>(null);
  const receiptLiftGeneration = useRef(0);

  function cancelReceiptLift() {
    receiptLiftGeneration.current += 1;
    pendingReceiptLift.current = null;
    receiptLiftHandle.current?.cancel();
    receiptLiftHandle.current = null;
  }

  const saveExpense = useSaveExpense();
  const deleteMutation = useDeleteExpenseMutation();
  const createTemplateMutation = useCreateTemplateMutation();

  const inboundDraftId = sheetState?.mode === "add" ? sheetState.inboundDraftId : undefined;

  const isBusy =
    replacing ||
    saveExpense.isPending ||
    deleteMutation.isPending ||
    createTemplateMutation.isPending;

  function trackDraft(event: RetentionDraftEvent) {
    if (sheetState?.mode === "add") {
      carApi.recordRetentionEvent({ event, draftId: sheetState.idempotencyKey });
    }
  }

  function closeDraft(split = splitDraft) {
    if (isBusy || submitting.current) return;
    trackDraft("expense_dismissed");
    if (replacementFor) { onClose(); return; }
    // Re-check unverified PDFs locally on resume. Never save an aborted upload callback.
    const status: ReceiptStatus = receipt.status.kind === "unverified"
      ? { kind: "reading", mode: "photo", localFile: receipt.status.localFile }
      : receipt.status;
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
    clearReceipt();
    setBankMatches([]);
    setConfirmDelete(false);
    setSplitReceipt(false);
    const previous = sheetState?.mode === "add" ? sheetState.resume : undefined;
    setSavedSplit(previous?.split ? { status: previous.status, draft: previous.split.draft } : undefined);
    setReadyDraftId(sheetState?.mode === "add" ? sheetState.idempotencyKey : null);
    setFullForm(false);
    setTripChoice(sheetState?.mode === "add" ? sheetState.tripId : undefined);
    lastSentTripId.current = sheetState?.mode === "add" ? sheetState.tripId : undefined;
    setDetailsMounted(false);
    setRecordPanel(sheetState?.mode === "add" && (sheetState.expandDetails || sheetState.initialReceiptFile || sheetState.resume?.file)
      ? "details" : null);
    setDictating(false);
    setVoiceError("");
    templateNote.current = sheetState?.mode === "add" ? sheetState.template?.comment : undefined;
    setLitersEdit(undefined);
    receiptLitersBaseline.current = "";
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
      if (canCapture && resumed) {
        receipt.restore(resumed);
        setSplitReceipt(resumed.split?.open ?? false);
      }
      const file = sheetState.initialReceiptFile ?? (resumed?.status.kind === "reading" &&
        resumed.status.mode === "photo" ? resumed.status.localFile ?? resumed.file : null);
      if (canCapture && file) {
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

  useLayoutEffect(() => {
    if (!open || splitReceipt || bankMatches.length) {
      pendingReceiptLift.current = null;
      cancelReceiptLift();
      return;
    }
    const applied = pendingReceiptLift.current;
    pendingReceiptLift.current = null;
    cancelReceiptLift();
    if (!applied?.length) return;
    const ids = mobileEntry ? mobileFieldIds : fieldIds;
    const generation = receiptLiftGeneration.current;
    const isActive = () => generation === receiptLiftGeneration.current;
    void import("../lib/motion/fieldLift.ts").then(({ scheduleReceiptLift }) => {
      if (!isActive()) return;
      receiptLiftHandle.current = scheduleReceiptLift({ formId, applied, targetIds: ids }, isActive,
        (handle) => { receiptLiftHandle.current = handle; });
    }).catch(() => undefined);
  }, [open, splitReceipt, bankMatches.length, draft.amountInput, draft.date, draft.litersInput]);

  useEffect(() => () => {
    pendingReceiptLift.current = null;
    cancelReceiptLift();
  }, []);

  const parsedAmount = expenseAmountKopecks(draft);
  const volume = draft.gallons?.unit ?? (draft.fuelPriceInput ? "l" : regional.volume);
  const gallons = volume === "l" ? undefined : draft.gallons ?? { unit: volume };
  const priceDriven = draft.category === "fuel" && (mobileEntry ? draft.fuelPriceInput !== null : Boolean(draft.fuelPriceInput));
  const amountInput = priceDriven
    ? parsedAmount === null || draft.fuelPriceInput === "" ? "" : kopecksToInputString(parsedAmount)
    : draft.amountInput;
  const motion = useMotion();
  const previousAmount = useRef(amountInput);
  useLayoutEffect(() => {
    const grew = amountInput.length > previousAmount.current.length;
    previousAmount.current = amountInput;
    if (!motion || !mobileEntry || !grew || !amountInputRef.current) return;
    const pulse = motion.animate(amountInputRef.current, { scale: [.96, 1] }, spring.bouncy);
    return () => pulse.stop();
  }, [amountInput, mobileEntry, motion]);
  const categoryButtons = useRef<(HTMLButtonElement | null)[]>([]);
  const { pill: categoryPill } = useGridPill(mobileEntry ? categories.findIndex(item => item.id === draft.category) : -1, categoryButtons);
  const mobileFuel = mobileEntry && draft.category === "fuel";
  const inferredPrice = draft.category === "fuel" && (showDetails || mobileFuel) && draft.fuelPriceInput === null && parsedAmount !== null
    ? computePricePerLiterKopecks(parsedAmount, draft.litersInput, gallons)
    : null;
  const priceInput = draft.fuelPriceInput ?? (inferredPrice === null ? "" : kopecksToInputString(inferredPrice));
  const parsedDraftLiters = draft.category === "fuel" ? parseLiters(draft.litersInput) : null;
  const unchanged = completion && matchesExpense(draft, completion);
  const hasAmount = mobileEntry && mobile.platform === "mobile"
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
  if (!open && mobile?.platform === "mobile") return null;
  if (mobileEntry && sheetState?.mode === "add" && readyDraftId !== sheetState.idempotencyKey) return null;

  const editingExpenseId = editingExpense?.id ?? null;
  const parsedDraftOdometer = parseOdometerKm(draft.odometerInput);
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
  const issue = !validation.ok && checkedField === validation.field ? validation : null;

  function entryFieldId(field: DraftField) {
    return (mobileEntry ? mobileFieldIds : fieldIds)[field];
  }

  function fieldProps(field: DraftField, next?: DraftField): ExpenseFieldProps {
    const id = entryFieldId(field);
    const invalid = issue?.field === field;
    return {
      id,
      readOnly: lockedRecord,
      "aria-invalid": invalid || undefined,
      "aria-describedby": invalid ? mobileEntry ? "rec-error" : `${id}-error` : field === "amount" ? carLabelId : undefined,
      onKeyDown(event: KeyboardEvent<HTMLInputElement>) {
        if (!next || event.key !== "Enter" || event.nativeEvent.isComposing) return;
        event.preventDefault();
        if (mobileEntry && !showDetails && (next === "odometer" || next === "comment")) {
          flushSync(() => { setShowDetails(true); setRecordPanel("details"); });
        }
        document.getElementById(entryFieldId(next))?.focus();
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
      <span id={`${entryFieldId(field)}-error`} className="expense-field-error" role="alert">
        {field === "amount" && !priceDriven
          ? ledgerLabel(t("ExpenseSheet.enter001To100000000With"))
          : issue.error}
      </span>
    );
  }

  function revealValidationError(field: DraftField) {
    // Mount the field and its description before moving focus.
    flushSync(() => {
      setErrorText(null);
      setCanRetry(false);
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

  async function handleSaveAsTemplate() {
    if (!canUseTemplates || !templateKey || isBusy) {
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

  function startReceiptApply(baseline: ExpenseDraft, baselineLiters = "", keepAmount = false) {
    return async (recognized: RecognizedReceiptFields, signal: AbortSignal) => {
      const { date, amountKopecks } = recognized;
      if (!inboundDraftId && date && amountKopecks !== null) {
        try {
          const { entries } = await carApi.bankHistory(signal, { from: date, to: date });
          if (signal.aborted) return;
          // Chat expenses may have no bank link. A linked expense can appear twice.
          const matches = entries.filter((e) => e.date === date && e.amountKopecks === amountKopecks);
          const nextMatches = [...new Map(matches.map((e) => [e.expenseId, e])).values()];
          if (nextMatches.length) cancelReceiptLift();
          setBankMatches(nextMatches);
        } catch {
          if (signal.aborted) return;
          onNotify?.(t("ExpenseSheet.couldNotMatchReceiptToExpensesCheckFor"));
        }
      }
      setDraft((current) => {
        const fields = keepAmount ? { ...recognized, amountKopecks: null } : recognized;
        const next = applyRecognizedDraft(current, baseline.amountInput, baseline.date, fields, baselineLiters);
        const ai = recognized.ai;
        let updated = next;
        if (ai && current.source !== "qr") {
          const category = !fuelOnly && current.category === baseline.category && !current.fuelPriceInput && !current.litersInput
            ? ai.category : current.category;
          updated = {
            ...next,
            category,
            litersInput: category === "fuel" && !next.litersInput && !current.fuelPriceInput && ai.litersMl
              ? String(ai.litersMl / 1000).replace(".", ",") : next.litersInput,
            odometerInput: !current.odometerInput && ai.odometerKm ? String(ai.odometerKm) : current.odometerInput,
            comment: current.comment || ai.comment || "",
          };
        }
        const applied = detectAppliedReceiptFields(current, updated);
        if (applied.includes("liters")) receiptLitersBaseline.current = updated.litersInput;
        if (applied.length) {
          const pending = pendingReceiptLift.current;
          pendingReceiptLift.current = pending ? [...new Set([...pending, ...applied])] : applied;
        }
        return updated;
      });
      if (recognized.ai?.litersMl || recognized.ai?.odometerKm || recognized.ai?.comment) setShowDetails(true);
      const nextSplit = !inboundDraftId && needsReceiptSplit(recognized);
      if (nextSplit) cancelReceiptLift();
      setSplitReceipt(nextSplit);
    };
  }

  function selectReceipt(file: File) {
    cancelReceiptLift();
    setErrorText(null);
    setCanRetry(false);
    void receipt.select(file, startReceiptApply(draft, "", keepEnteredAmount));
  }

  function scanReceiptQr() {
    cancelReceiptLift();
    setErrorText(null);
    setCanRetry(false);
    receipt.scanQr(startReceiptApply(draft));
  }

  function refineReceipt(text: string) {
    cancelReceiptLift();
    void receipt.refine(text, startReceiptApply(draft, receiptLitersBaseline.current, keepEnteredAmount));
  }

  function keepAmountFocus(event: MouseEvent<HTMLButtonElement>) {
    // A quick choice shouldn't dismiss the numeric keyboard. Tab still moves focus normally.
    if (event.button === 0 && document.activeElement === amountInputRef.current) event.preventDefault();
  }

  function changeAmount(amountInput: string) {
    setDraft((prev) => ({ ...prev, amountInput, fuelPriceInput: null }));
    setErrorText(null);
    setCanRetry(false);
  }

  function changeLiters(reading: string, normalized: string) {
    const quantity = Number(normalized);
    setDraft((prev) => ({ ...prev, litersInput: reading,
      gallons: volume === "l" ? undefined : { unit: volume, quantity: Number.isFinite(quantity) ? quantity : undefined },
    }));
    setErrorText(null);
    setCanRetry(false);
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
    setErrorText(null);
    setCanRetry(false);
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
    setErrorText(null);
    setCanRetry(false);
  }

  function applyTemplate(next: ExpenseTemplateValues, template?: ExpenseTemplate) {
    if (!canUseTemplates) return;
    const canReplaceComment = !draft.comment || draft.comment === templateNote.current;
    const keepAmount = amountInput.trim() !== "";
    templateNote.current = canReplaceComment ? next.comment : undefined;
    local.session.current?.setTemplateId(template?.id ?? null);
    flushSync(() => {
      setLitersEdit(undefined);
      setRecordPanel(null);
      setDraft((prev) => ({
        ...prev, category: next.category, amountInput: keepAmount ? amountInput : next.amountInput, litersInput: next.litersInput,
        comment: canReplaceComment ? next.comment : prev.comment,
        fuelPriceInput: keepAmount ? null : next.fuelPriceInput ?? null, gallons: undefined,
        exchange: keepAmount ? prev.exchange : undefined,
      }));
    });
    amountInputRef.current?.focus({ preventScroll: true });
    amountInputRef.current?.select();
    amountInputRef.current?.scrollIntoView({ block: "nearest" });
    setErrorText(null);
    setCanRetry(false);
    setCheckedField(null);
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
    setErrorText(null);
    setCanRetry(false);
    try {
      const { tripId, canUndo } = await deleteMutation.mutateAsync(sheetState.expense);
      onDeleted({ ...sheetState.expense, tripId }, canUndo);
    } catch (err) {
      setErrorText(getErrorMessage(err));
    }
  }

  const title = lockedRecord ? t("ExpenseSheet.viewExpense") : replacementFor ? t("R5Capture.repairTitle") :
    isEdit ? t("ExpenseSheet.editRecord") : t("ExpenseSheet.newExpense");
  const selectedCategory = getCategoryMeta(draft.category);

  const recognized = receipt.status.kind === "review" ? receipt.status.fields : null;
  const amountRecognized = recognized?.amountKopecks != null && parsedAmount === recognized.amountKopecks &&
    !needsReceiptSplit(recognized);
  const keepEnteredAmount = mobileEntry && draft.amountInput.trim() !== "" && !amountRecognized;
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

  const canScanQr = canCapture && currency === "RUB";
  const captureExpanded = Boolean(templateKey || pendingFile || receipt.selectionError || receipt.status.kind !== "idle");

  if (canCapture && bankMatches.length) {
    const continueWithNewExpense = () => setBankMatches([]);
    return (
      <LazySheet open title={t("ReceiptBankMatch.similarExpense")} onClose={continueWithNewExpense}>
        <ReceiptBankMatch entries={bankMatches} file={pendingFile} back={back} onEdit={onEdit} onNew={continueWithNewExpense} />
      </LazySheet>
    );
  }

  if (canCapture && splitReceipt && sheetState?.mode === "add") {
    return (
      <LazySheet open title={t("ReceiptExpensesSheet.receiptDetails")} onClose={closeDraft}>
        <ReceiptExpensesSheet
          back={back}
          resume={splitDraft}
          draft={draft}
          fields={receipt.status.kind === "review" ? receipt.status.fields : undefined}
          file={pendingFile}
          idempotencyKey={sheetState.idempotencyKey}
          onBack={review => {
            setSavedSplit({ status: receipt.status, draft: review });
            setSplitReceipt(false);
          }}
          onClose={closeDraft}
          tripId={addTripId}
          onSubmitting={(tripId) => local.session.current?.sending(draft, true, tripId)}
          onSaveFailed={() => trackDraft("expense_save_failed")}
          onSaved={(...args) => {
            const savedEl = document.querySelector<HTMLElement>(".mobile-record-sheet, .ios-sheet");
            if (savedEl) captureAnchor("saved-entry", savedEl);
            local.session.current?.discard();
            onSaved(...args);
          }}
        />
      </LazySheet>
    );
  }

  const saving = saveExpense.isPending || replacing;
  const odometerNext = compact ? (showDetails ? "comment" : undefined) : "comment";
  const renderDetails = !mobileEntry || detailsMounted;
  const odometerField = renderDetails && (
    <ExpenseOdometerField
      fieldProps={fieldProps}
      fieldError={mobileEntry ? () => null : fieldError}
      completion={completion}
      carOdometerKm={carOdometerKm}
      next={odometerNext}
      value={draft.odometerInput}
      onReading={(reading) => {
        setDraft((prev) => ({ ...prev, odometerInput: reading }));
        setErrorText(null);
        setCanRetry(false);
      }}
    />
  );

  const fullTankToggle = renderDetails && (
    <ExpenseFullTankToggle
      lockedRecord={lockedRecord}
      checked={draft.isFullTank}
      onChange={(isFullTank) => setDraft((prev) => ({ ...prev, isFullTank, tankStatus: undefined }))}
    />
  );

  const missedPreviousToggle = renderDetails && (
    <ExpenseMissedPreviousToggle
      lockedRecord={lockedRecord}
      checked={draft.missedPrevious}
      onChange={(missedPrevious) => setDraft((prev) => ({ ...prev, missedPrevious }))}
    />
  );

  const exchangeField = renderDetails && sheetState && !completion && !lockedRecord ? (
    <ExchangeAmount
      key={sheetState.mode === "add" ? sheetState.idempotencyKey : sheetState.expense.id}
      ledgerCurrency={currency}
      date={draft.date}
      value={draft.exchange}
      apply={(amountInput, exchange) => {
        setDraft(prev => ({ ...prev, amountInput, exchange, fuelPriceInput: null }));
        setErrorText(null);
        setCanRetry(false);
      }}
    />
  ) : null;

  if (mobileEntry && sheetState) {
    return (
      <MobileExpenseSheetView
        formId={formId}
        sharedOriginKey={isAdd ? "record-entry" : undefined}
        carLabelId={carLabelId}
        carName={carName}
        carOdometerKm={carOdometerKm}
        currency={currency}
        symbol={symbol}
        today={today}
        platform={mobile.platform}
        sheetState={sheetState}
        draft={draft}
        setDraft={setDraft}
        isAdd={isAdd}
        isEdit={isEdit}
        fresh={fresh}
        dirty={dirty}
        workLinked={workLinked}
        mobileFuel={mobileFuel}
        isBusy={isBusy}
        saving={saving}
        deleting={deleteMutation.isPending}
        canSubmit={canSubmit}
        canRetry={canRetry}
        canResume={canResume}
        paused={paused}
        setPaused={setPaused}
        confirmDelete={confirmDelete}
        setConfirmDelete={setConfirmDelete}
        errorText={errorText}
        setErrorText={setErrorText}
        setCanRetry={setCanRetry}
        issue={issue}
        fieldError={fieldError}
        fieldProps={fieldProps}
        mobileFieldIds={mobileFieldIds}
        recordCategories={categories}
        fuelOnly={fuelOnly}
        selectedCategory={selectedCategory}
        categoryButtons={categoryButtons}
        categoryPill={categoryPill}
        amountInputRef={amountInputRef}
        saveErrorRef={saveErrorRef}
        anomalyBoxRef={anomalyBoxRef}
        discardDialog={discardDialog}
        amountInput={amountInput}
        parsedAmount={parsedAmount}
        amountRecognized={amountRecognized}
        priceDriven={priceDriven}
        priceInput={priceInput}
        volume={volume}
        gallons={gallons}
        litersEdit={litersEdit}
        fuelReadingDecimal={fuelReadingFormat.decimal}
        showFuelInsight={showFuelInsight}
        fuelInsight={fuelInsight}
        parsedDraftLiters={parsedDraftLiters}
        parsedDraftOdometer={parsedDraftOdometer}
        recordPanel={recordPanel}
        setRecordPanel={setRecordPanel}
        detailsMounted={detailsMounted}
        pendingFile={pendingFile}
        receipt={receipt}
        editingExpense={editingExpense}
        inboundDraftId={inboundDraftId}
        canScanQr={canScanQr}
        dictating={dictating}
        setDictating={setDictating}
        voiceError={voiceError}
        setVoiceError={setVoiceError}
        selectedTripId={selectedTripId}
        tripChanged={tripChanged}
        setTripChoice={setTripChoice}
        trips={trips}
        tripOptions={tripOptions}
        templates={templates}
        localOffers={draftOffers}
        localFailed={local.failed}
        onDiscardTemplateSession={(id) => {
          if (local.session.current?.templateId === id) local.session.current.setTemplateId(null);
        }}
        onCancelStoredDraft={(draftId) => {
          carApi.recordRetentionEvent({ event: "expense_cancelled", draftId });
        }}
        templateNote={templateNote}
        odometerField={odometerField}
        fullTankToggle={fullTankToggle}
        missedPreviousToggle={missedPreviousToggle}
        exchangeField={exchangeField}
        anomalyWarnings={anomalyWarnings}
        onConfirmAnomaly={confirmAnomalyAndSave}
        onDismissAnomaly={dismissAnomaly}
        onRequestClose={requestClose}
        onCloseDraft={() => closeDraft()}
        onOpen={onOpen}
        onVisit={onVisit}
        onNotify={onNotify}
        onSubmitDraft={() => void submitDraft()}
        onFormSubmit={handleFormSubmit}
        onKeepFocusUntilValidation={keepFocusUntilValidation}
        onKeepAmountFocus={keepAmountFocus}
        onChangeAmount={changeAmount}
        onChangeCategory={changeCategory}
        onChangeMobileLiters={changeMobileLiters}
        onChangePrice={changePrice}
        onApplyTemplate={applyTemplate}
        onValidateRecordTemplate={validateRecordTemplate}
        onResumeStored={resumeStored}
        onSelectReceipt={selectReceipt}
        onRefineReceipt={refineReceipt}
        onSplitReceipt={() => {
          cancelReceiptLift();
          setSplitReceipt(true);
        }}
        onScanQr={scanReceiptQr}
        onDelete={() => void handleDelete()}
      />
    );
  }

  const litersNext: DraftField = compact || completion ? "odometer" : "fuelPrice";
  const litersField = (
    <ExpenseLitersField
      fieldProps={fieldProps}
      fieldError={fieldError}
      completion={completion}
      volume={volume}
      next={litersNext}
      value={draft.litersInput}
      gallonsQuantity={draft.gallons?.quantity}
      onReading={changeLiters}
    />
  );

  const fuelPriceField = (
    <ExpenseFuelPriceField
      fieldProps={fieldProps}
      fieldError={fieldError}
      completion={completion}
      symbol={symbol}
      volume={volume}
      priceInput={priceInput}
      lockedRecord={lockedRecord}
      exchange={!!draft.exchange}
      onChange={changePrice}
    />
  );

  const dateField = !completion ? (
    <ExpenseDateField
      fieldProps={fieldProps}
      fieldError={fieldError}
      lockedRecord={lockedRecord}
      date={draft.date}
      onChange={(date) => {
        setDraft((prev) => ({ ...prev, date }));
        setErrorText(null);
        setCanRetry(false);
      }}
      keepAmountFocus={keepAmountFocus}
    />
  ) : null;

  const commentField = (
    <ExpenseCommentField
      fieldProps={fieldProps}
      fieldError={fieldError}
      placeholder={selectedCategory.commentPlaceholder}
      value={draft.comment}
      onChange={(comment) => {
        setDraft((prev) => ({ ...prev, comment }));
        setErrorText(null);
        setCanRetry(false);
      }}
    />
  );

  const templateAction = canUseTemplates && (
    <Suspense fallback={null}>
      <ExpenseTemplatePanel
        templateKey={templateKey}
        templateName={templateName}
        templateError={templateError}
        templateNamePlaceholder={selectedCategory.templateNamePlaceholder}
        isBusy={isBusy}
        pending={createTemplateMutation.isPending}
        draftComment={draft.comment}
        onBegin={(initialName) => {
          setTemplateName(initialName);
          setTemplateError(null);
          setTemplateKey(generateIdempotencyKey());
        }}
        onCancel={() => {
          setTemplateKey(null);
          setTemplateError(null);
        }}
        onNameChange={(name) => {
          setTemplateName(name);
          setTemplateError(null);
        }}
        onSave={() => void handleSaveAsTemplate()}
      />
    </Suspense>
  );

  const capturePanel = replacementFor ? <p className="sheet-section-note">{t("R5Capture.repairHint")}</p> : canCapture ? (
    <div className="expense-capture items-stretch" data-expanded={captureExpanded || undefined}>
      {currency === "RUB" && <ReceiptFilePicker
        label={t("ExpenseSheet.receiptOrEstimate")}
        receipt={receipt}
        disabled={isBusy}
        reviewCategory
        onSelect={selectReceipt}
        onRefine={refineReceipt}
        onSplit={inboundDraftId ? undefined : () => setSplitReceipt(true)}
        onScanQr={canScanQr ? scanReceiptQr : undefined}
      />}
      {templateAction}
    </div>
  ) : null;

  const categoryPills = !completion && !compact && (!fuelOnly || lockedRecord) && (
    <div className="cat-pills grid grid-cols-3 gap-2" role="group" aria-label={t("ExpenseSheet.expenseCategory")}>
      {CATEGORIES.map((category) => (
        <button
          key={category.id}
          type="button"
          className="cat-pill"
          disabled={lockedRecord}
          onMouseDown={keepAmountFocus}
          aria-pressed={draft.category === category.id}
          onClick={() => changeCategory(category.id)}
        >
          <Icon name={category.id} size={21} />{category.label}
          {draft.category === category.id && (
            <span className="category-check grid absolute" aria-hidden="true"><Icon name="check" size={14} /></span>
          )}
        </button>
      ))}
    </div>
  );

  return (
    <DesktopExpenseSheetView
      open={open}
      title={title}
      formId={formId}
      sharedOriginKey={isAdd ? "record-entry" : undefined}
      carLabel={carLabel}
      carLabelId={carLabelId}
      warningId={warningId}
      currency={currency}
      symbol={symbol}
      today={today}
      volume={volume}
      sheetState={sheetState}
      draft={draft}
      setDraft={setDraft}
      completion={completion}
      activeTemplate={activeTemplate}
      selectedCategory={selectedCategory}
      isAdd={isAdd}
      isEdit={isEdit}
      fresh={fresh}
      dirty={dirty}
      readOnly={readOnly}
      lockedRecord={lockedRecord}
      compact={compact}
      compactFuel={compactFuel}
      compactWash={compactWash}
      showDetails={showDetails}
      setShowDetails={setShowDetails}
      setFullForm={setFullForm}
      isBusy={isBusy}
      saving={saving}
      deleting={deleteMutation.isPending}
      canSubmit={canSubmit}
      canRetry={canRetry}
      canResume={canResume}
      paused={paused}
      setPaused={setPaused}
      confirmDelete={confirmDelete}
      setConfirmDelete={setConfirmDelete}
      errorText={errorText}
      setErrorText={setErrorText}
      setCanRetry={setCanRetry}
      amountInput={amountInput}
      parsedAmount={parsedAmount}
      amountRecognized={amountRecognized}
      showFuelInsight={showFuelInsight}
      fuelInsight={fuelInsight}
      parsedDraftLiters={parsedDraftLiters}
      amountInputRef={amountInputRef}
      saveErrorRef={saveErrorRef}
      anomalyBoxRef={anomalyBoxRef}
      fieldProps={fieldProps}
      fieldError={fieldError}
      capturePanel={capturePanel}
      categoryPills={categoryPills}
      templateAction={templateAction}
      litersField={litersField}
      fuelPriceField={fuelPriceField}
      odometerField={odometerField}
      fullTankToggle={fullTankToggle}
      missedPreviousToggle={missedPreviousToggle}
      dateField={dateField}
      exchangeField={exchangeField}
      commentField={commentField}
      localOffers={draftOffers}
      localFailed={local.failed}
      onCancelStoredDraft={(draftId) => {
        carApi.recordRetentionEvent({ event: "expense_cancelled", draftId });
      }}
      onResumeStored={resumeStored}
      anomalyWarnings={anomalyWarnings}
      onConfirmAnomaly={confirmAnomalyAndSave}
      onDismissAnomaly={dismissAnomaly}
      onCloseDraft={() => closeDraft()}
      onOpen={onOpen}
      onVisit={onVisit}
      onNotify={onNotify}
      onSubmitDraft={() => void submitDraft()}
      onFormSubmit={handleFormSubmit}
      onChangeAmount={changeAmount}
      onDelete={() => void handleDelete()}
    />
  );
}
