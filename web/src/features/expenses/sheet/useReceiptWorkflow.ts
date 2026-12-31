import { useEffect, useLayoutEffect, useRef, useState, type Dispatch, type SetStateAction } from "react";
import type { BankEntry } from "@shared/types";
import type { useCarScope } from "../../../lib/car-scope.ts";
import type { ExpenseDraft } from "../../../lib/draft.ts";
import { t } from "../../../lib/i18n.ts";
import type { ReceiptLiftHandle } from "../../../lib/motion/fieldLift.ts";
import type { SplitDraft } from "../ReceiptExpensesSheet.tsx";
import { needsReceiptSplit, useReceiptFile, type RecognizedReceiptFields, type ReceiptStatus } from "../ReceiptFilePicker.tsx";
import {
  applyRecognizedDraft,
  detectAppliedReceiptFields,
  fieldIds,
  mobileFieldIds,
  type AppliedReceiptField,
  type PausedExpense,
} from "./expenseSheetHelpers.ts";

interface ReceiptWorkflowOptions {
  carApi: ReturnType<typeof useCarScope>["api"];
  currency: string;
  canCapture: boolean;
  fuelOnly: boolean;
  mobileEntry: boolean;
  inboundDraftId?: number;
  draft: ExpenseDraft;
  parsedAmount: number | null;
  setDraft: Dispatch<SetStateAction<ExpenseDraft>>;
  setShowDetails: (show: boolean) => void;
  clearSaveError: () => void;
  onNotify?: (message: string) => void;
}

export function useReceiptWorkflow({
  carApi, currency, canCapture, fuelOnly, mobileEntry, inboundDraftId,
  draft, parsedAmount, setDraft, setShowDetails, clearSaveError, onNotify,
}: ReceiptWorkflowOptions) {
  const receipt = useReceiptFile(canCapture && currency === "RUB", currency === "RUB");
  const [bankMatches, setBankMatches] = useState<BankEntry[]>([]);
  const [splitReceipt, setSplitReceipt] = useState(false);
  const [savedSplit, setSavedSplit] = useState<{ status: ReceiptStatus; draft: SplitDraft }>();
  const splitDraft = savedSplit?.status === receipt.status ? savedSplit.draft : undefined;
  const { file: pendingFile, clear: clearReceipt } = receipt;
  const receiptSelectRef = useRef(receipt.select);
  receiptSelectRef.current = receipt.select;
  const readingReceipt = receipt.status.kind === "reading";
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

  const recognized = receipt.status.kind === "review" ? receipt.status.fields : null;
  const amountRecognized = recognized?.amountKopecks != null && parsedAmount === recognized.amountKopecks &&
    !needsReceiptSplit(recognized);
  const keepEnteredAmount = mobileEntry && draft.amountInput.trim() !== "" && !amountRecognized;
  const canScanQr = canCapture && currency === "RUB";

  function reset(previous?: NonNullable<PausedExpense>["resume"]) {
    clearReceipt();
    setBankMatches([]);
    setSplitReceipt(false);
    setSavedSplit(previous?.split ? { status: previous.status, draft: previous.split.draft } : undefined);
    receiptLitersBaseline.current = "";
  }

  function restore(add: NonNullable<PausedExpense>, nextDraft: ExpenseDraft) {
    const resumed = add.resume;
    if (canCapture && resumed) {
      receipt.restore(resumed);
      setSplitReceipt(resumed.split?.open ?? false);
    }
    const file = add.initialReceiptFile ?? (resumed?.status.kind === "reading" &&
      resumed.status.mode === "photo" ? resumed.status.localFile ?? resumed.file : null);
    if (canCapture && file) {
      void receiptSelectRef.current(file, startReceiptApply(nextDraft));
    }
  }

  function pauseStatus(): ReceiptStatus {
    // Re-check unverified PDFs locally on resume. Never save an aborted upload callback.
    return receipt.status.kind === "unverified"
      ? { kind: "reading", mode: "photo", localFile: receipt.status.localFile }
      : receipt.status;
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
    clearSaveError();
    void receipt.select(file, startReceiptApply(draft, "", keepEnteredAmount));
  }

  function scanReceiptQr() {
    cancelReceiptLift();
    clearSaveError();
    receipt.scanQr(startReceiptApply(draft));
  }

  function refineReceipt(text: string) {
    cancelReceiptLift();
    void receipt.refine(text, startReceiptApply(draft, receiptLitersBaseline.current, keepEnteredAmount));
  }

  function openSplit() {
    setSplitReceipt(true);
  }

  function openMobileSplit() {
    cancelReceiptLift();
    openSplit();
  }

  function closeSplit(review: SplitDraft) {
    setSavedSplit({ status: receipt.status, draft: review });
    setSplitReceipt(false);
  }

  function clearBankMatches() {
    setBankMatches([]);
  }

  function liftPendingFields(formId: string, open: boolean) {
    if (!open || splitReceipt || bankMatches.length) {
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
    void import("../../../lib/motion/fieldLift.ts").then(({ scheduleReceiptLift }) => {
      if (!isActive()) return;
      receiptLiftHandle.current = scheduleReceiptLift({ formId, applied, targetIds: ids }, isActive,
        (handle) => { receiptLiftHandle.current = handle; });
    }).catch(() => undefined);
  }

  return {
    receipt, pendingFile, clearReceipt, readingReceipt, bankMatches, splitReceipt, splitDraft,
    canScanQr, amountRecognized, reset, restore, pauseStatus, selectReceipt, scanReceiptQr,
    refineReceipt, openSplit, openMobileSplit, closeSplit, clearBankMatches, liftPendingFields,
    cancelReceiptLift,
  };
}

export function useReceiptFieldLift(
  workflow: ReturnType<typeof useReceiptWorkflow>,
  draft: ExpenseDraft,
  open: boolean,
  formId: string,
) {
  const { splitReceipt, bankMatches, liftPendingFields, cancelReceiptLift } = workflow;
  const matchCount = bankMatches.length;
  useLayoutEffect(() => {
    liftPendingFields(formId, open);
  }, [open, splitReceipt, matchCount, draft.amountInput, draft.date, draft.litersInput]);

  useEffect(() => () => {
    cancelReceiptLift();
  }, []);
}
