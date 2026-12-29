import { useMemo, useState, useSyncExternalStore } from "react";
import type { InboundDraftBatchItem, InboundEmailDraft } from "@shared/types";
import { ApiError, getErrorMessage } from "../lib/api.ts";
import { inboundUndoStore, type InboundUndoEntry } from "../lib/browser-account.ts";
import { useCarScope } from "../lib/car-scope.ts";
import { t } from "../lib/i18n.ts";
import { parseOdometerKm } from "../lib/money.ts";
import {
  useConfirmInboundEmailDraftBatchMutation,
  useConfirmInboundEmailDraftMutation,
  useDismissInboundEmailDraftMutation,
  useInboundEmailQuery,
  useUndoInboundEmailDraftMutation,
} from "../lib/queries.ts";

type Choice = {
  selected?: boolean;
  category?: InboundEmailDraft["category"];
  mileage?: string;
  linkExpenseId?: number;
};
type Errors = Record<number, string>;

function draftError(error: unknown) {
  if (error instanceof ApiError && error.code === "draft_undo_unavailable") return t("DocumentInbox.undoUnavailable");
  return getErrorMessage(error);
}

function confirmation(draft: InboundEmailDraft, choice?: Choice): InboundDraftBatchItem | null {
  if (choice?.linkExpenseId) {
    return draft.candidateMatches?.some(candidate => candidate.expenseId === choice.linkExpenseId)
      ? { draftId: draft.id, linkExpenseId: choice.linkExpenseId }
      : null;
  }
  const odometerKm = choice?.mileage ? parseOdometerKm(choice.mileage) : undefined;
  return odometerKm === null ? null : { draftId: draft.id, category: choice?.category, odometerKm };
}

export function useInboundDraftReview(carId: number, enabled: boolean, canWrite: boolean) {
  const { userId } = useCarScope();
  const undoStore = useMemo(() => inboundUndoStore(userId, carId), [userId, carId]);
  const undoEntries = useSyncExternalStore(undoStore.subscribe, undoStore.snapshot);
  const query = useInboundEmailQuery(carId, enabled);
  const single = useConfirmInboundEmailDraftMutation(carId);
  const batch = useConfirmInboundEmailDraftBatchMutation(carId);
  const dismiss = useDismissInboundEmailDraftMutation(carId);
  const undo = useUndoInboundEmailDraftMutation(carId);
  const [choices, setChoices] = useState<Record<number, Choice>>({});
  const [rowErrors, setRowErrors] = useState<Errors>({});
  const [actionError, setActionError] = useState("");
  const drafts = query.data?.pendingDrafts ?? [];
  const selected = drafts.filter(draft => choices[draft.id]?.selected);
  const busy = single.isPending || batch.isPending || dismiss.isPending || undo.isPending;

  function change(id: number, patch: Choice) {
    setChoices(current => ({ ...current, [id]: { ...current[id], ...patch } }));
    setRowErrors(current => ({ ...current, [id]: "" }));
  }

  function clearChoices(ids: number[]) {
    setChoices(current => Object.fromEntries(Object.entries(current).filter(([id]) => !ids.includes(Number(id)))));
  }

  async function confirm(draft?: InboundEmailDraft) {
    if (!canWrite || busy) return;
    const targets = draft ? [draft] : selected;
    if (!targets.length) return;
    setActionError("");
    const errors: Errors = {};
    const items = targets.flatMap(target => {
      errors[target.id] = "";
      const choice = choices[target.id];
      const item = confirmation(target, choice);
      if (item) return [item];
      errors[target.id] = choice?.linkExpenseId ? t("DocumentInbox.matchUnavailable") : t("BankReviewList.invalidMileage");
      return [];
    });
    setRowErrors(current => ({ ...current, ...errors }));
    if (items.length !== targets.length) return;
    try {
      const confirmed: number[] = [];
      const undoable: InboundUndoEntry[] = [];
      function recordConfirmation(draftId: number, expenseId: number, created: boolean, confirmationId: string, undoExpiresAt?: string) {
        confirmed.push(draftId);
        const target = targets.find(item => item.id === draftId);
        const expiresAt = Date.parse(undoExpiresAt ?? "");
        if (target && confirmationId && expiresAt > Date.now()) {
          const label = target.merchant || target.comment || target.sourceLabel || t("InboundEmailSection.emailReceipt");
          undoable.push({ draftId, confirmationId, expenseId, created, label, expiresAt });
        }
      }
      if (draft) {
        const result = await single.mutateAsync(items[0]!);
        recordConfirmation(draft.id, result.id, result.created, result.confirmationId, result.undoExpiresAt);
      } else {
        const { results } = await batch.mutateAsync(items);
        for (const result of results) {
          if (result.status === "error") {
            const { code, message, field } = result.error;
            const status = code === "not_found" ? 404 : code === "validation_error" ? 400 : code === "draft_closed" ? 409 : 500;
            errors[result.draftId] = draftError(new ApiError(status, code, message, field));
          } else {
            recordConfirmation(result.draftId, result.expense.id, result.status === "created", result.confirmationId, result.undoExpiresAt);
          }
        }
        setRowErrors(current => ({ ...current, ...errors }));
      }
      clearChoices(confirmed);
      undoStore.add(undoable);
    } catch (error) {
      if (draft) setRowErrors(current => ({ ...current, [draft.id]: draftError(error) }));
      else setActionError(draftError(error));
    }
  }

  async function hide(id: number) {
    if (!canWrite || busy) return;
    try {
      await dismiss.mutateAsync(id);
      clearChoices([id]);
    } catch (error) {
      setRowErrors(current => ({ ...current, [id]: draftError(error) }));
    }
  }

  async function undoConfirmation(entry: InboundUndoEntry) {
    if (!canWrite || busy || entry.expiresAt <= Date.now()) return;
    setActionError("");
    try {
      await undo.mutateAsync(entry);
      undoStore.remove(entry.confirmationId);
    } catch (error) {
      if (error instanceof ApiError && error.code === "draft_undo_unavailable") {
        undoStore.remove(entry.confirmationId);
      }
      setActionError(draftError(error));
    }
  }

  return { query, drafts, choices, change, selected, busy, canWrite, undoEntries, actionError, rowErrors, confirm, hide, undoConfirmation };
}
