import { useLayoutEffect, useRef, useState } from "react";
import { useCarScope } from "../../lib/car-scope.ts";
import { createEmptyDraft, type ExpenseDraft } from "../../lib/draft.ts";
import {
  DRAFT_TTL, draftConsent, draftFields, hasDraftInput, loadExpenseDrafts, observeExpenseDrafts,
  removeExpenseDraft, saveExpenseDraft, type DraftScope, type StoredExpenseDraft,
} from "../../lib/expense-drafts.ts";
import type { ExpenseSheetState, PausedExpense } from "./ExpenseSheet.tsx";
import { getTelegramWebApp } from "../../lib/telegram.ts";

type AddForm = NonNullable<PausedExpense>;

function startSession(
  { userId, carId, currency }: DraftScope,
  form: AddForm,
  initial: ExpenseDraft,
  warn: (failed: boolean) => void,
) {
  let stored = form.resume?.stored;
  const defaults = createEmptyDraft(stored?.initialCategory ?? form.category);
  let templateId = form.resume?.templateId !== undefined ? form.resume.templateId : stored?.templateId ?? form.template?.id ?? null;
  let updatedAt = stored?.updatedAt;
  let pending: StoredExpenseDraft | undefined;
  let timer: number | undefined;

  function cancel() {
    window.clearTimeout(timer);
    pending = undefined;
  }

  function discard() {
    cancel();
    if (stored) removeExpenseDraft(stored);
    stored = undefined;
  }

  function snapshot(draft: ExpenseDraft, status: StoredExpenseDraft["status"], tripId?: number): StoredExpenseDraft {
    return {
      version: 1, userId, carId, ...(currency && currency !== "RUB" && { currency }), idempotencyKey: form.idempotencyKey,
      initialCategory: defaults.category,
      updatedAt: updatedAt ?? Date.now(), templateId, tripId, inboundDraftId: form.inboundDraftId, status, fields: draftFields(draft),
    };
  }

  function flush() {
    const next = pending;
    cancel();
    if (next && draftConsent(userId)) {
      if (stored && next.updatedAt - stored.updatedAt >= DRAFT_TTL) stored = undefined;
      const saved = saveExpenseDraft(next, stored);
      if (saved) stored = saved;
      warn(!saved);
    }
    return stored;
  }

  function edit(draft: ExpenseDraft, tripId?: number) {
    // Opening the sheet, including a template or an explicit resume, is not an edit.
    if ((draft === initial && tripId === form.tripId) || !draftConsent(userId)) return;
    if (!hasDraftInput(draft, defaults) && tripId === form.tripId) {
      discard();
      return;
    }
    updatedAt = Date.now();
    cancel();
    pending = snapshot(draft, "editing", tripId);
    timer = window.setTimeout(flush, 300);
  }

  function sending(draft: ExpenseDraft, split = false, tripId?: number) {
    if (!draftConsent(userId) || (split && !stored && !pending)) return;
    // Write BEFORE starting the POST. On reload even an interrupted request
    // must keep its original key and payload. Split lines and notes are private.
    const entry = snapshot(draft, "retry", tripId);
    if (split || draft.comment.trim() !== (entry.fields.fuelType ?? "")) entry.status = "check";
    pending = entry;
    flush();
  }

  function rejected(draft: ExpenseDraft, tripId?: number) {
    if (!stored) return;
    pending = snapshot(draft, "editing", tripId);
    flush();
  }

  return {
    edit, flush, cancel, discard, sending, rejected,
    get templateId() { return templateId; },
    setTemplateId(id: number | null) { templateId = id; },
  };
}

export function useExpenseDrafts(
  sheet: ExpenseSheetState | null,
  draft: ExpenseDraft,
  paused: PausedExpense,
  setPaused: (expense: PausedExpense) => void,
  tripId?: number,
) {
  const scope = useCarScope();
  const form = sheet?.mode === "add" ? sheet : null;
  const [offers, setOffers] = useState<StoredExpenseDraft[]>([]);
  const [failed, setFailed] = useState(false);
  const session = useRef<ReturnType<typeof startSession> | null>(null);

  useLayoutEffect(() => {
    if (!form && !paused?.resume?.stored) return;
    function refresh() {
      if (!draftConsent(scope.userId)) session.current?.cancel();
      const entries = loadExpenseDrafts(scope);
      setOffers(entries.filter(entry => entry.idempotencyKey !== form?.idempotencyKey));
      const cached = paused?.resume?.stored;
      if (cached && !entries.some(entry => entry.idempotencyKey === cached.idempotencyKey &&
        entry.updatedAt === cached.updatedAt && entry.status === cached.status)) setPaused(null);
    }
    refresh();
    return observeExpenseDrafts(refresh);
  }, [scope, form, paused, setPaused]);

  useLayoutEffect(() => {
    if (!form) return;
    setFailed(false);
    const flush = () => { session.current?.flush(); };
    const hide = () => { if (document.hidden) flush(); };
    const tg = getTelegramWebApp();
    tg?.onEvent?.("deactivated", flush);
    window.addEventListener("pagehide", flush);
    document.addEventListener("visibilitychange", hide);
    return () => {
      tg?.offEvent?.("deactivated", flush);
      window.removeEventListener("pagehide", flush);
      document.removeEventListener("visibilitychange", hide);
      flush();
      session.current = null;
    };
  }, [form]);

  useLayoutEffect(() => {
    session.current?.edit(draft, tripId);
  }, [draft, tripId]);

  function begin(initial: ExpenseDraft) {
    if (form) session.current = startSession(scope, form, initial, setFailed);
  }

  function find(entry: StoredExpenseDraft) {
    return loadExpenseDrafts(scope).find(item => item.idempotencyKey === entry.idempotencyKey);
  }

  return { session, begin, offers, failed, find };
}
