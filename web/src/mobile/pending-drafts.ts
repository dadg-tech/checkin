import type { CreateExpenseRequest, InboundEmailDraft } from "@shared/types";
import { isValidIsoDate, todayIso } from "../lib/date.ts";
import { createEmptyDraft, validateExpenseDraft, type ExpenseDraft } from "../lib/draft.ts";
import { restoreFields, type StoredExpenseDraft } from "../lib/expense-drafts.ts";
import { kopecksToInputString } from "../lib/money.ts";

export function inboundDraftComment(draft: InboundEmailDraft): string {
  const comment = draft.comment.trim();
  const merchant = draft.merchant.trim();
  if (!merchant) return comment;
  if (!comment) return merchant;
  return comment.toLocaleLowerCase().includes(merchant.toLocaleLowerCase()) ? comment : `${comment} · ${merchant}`;
}

export type InboundDraftEdits = { category?: InboundEmailDraft["category"]; mileage?: string };

export function inboundDraftToExpenseDraft(draft: InboundEmailDraft, edits?: InboundDraftEdits): ExpenseDraft {
  const category = edits?.category ?? draft.category;
  return {
    ...createEmptyDraft(category, isValidIsoDate(draft.date) ? draft.date : todayIso()),
    amountInput: kopecksToInputString(draft.amountKopecks),
    comment: inboundDraftComment(draft),
    odometerInput: edits?.mileage ?? "",
    ...(category === "fuel" && { isFullTank: false, tankStatus: "unknown" }),
    litersInput: category === "fuel" && draft.liters !== null ? String(draft.liters) : "",
  };
}

export function localDraftExpenseRequest(entry: StoredExpenseDraft, currency?: string): CreateExpenseRequest | null {
  if (entry.status === "check") return null;
  const validation = validateExpenseDraft(restoreFields(entry), currency);
  return validation.ok ? { ...validation.payload, templateId: entry.templateId, tripId: entry.tripId, inboundDraftId: entry.inboundDraftId } : null;
}
