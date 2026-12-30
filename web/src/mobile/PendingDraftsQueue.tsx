import { useEffect, useRef, useState, type ReactNode } from "react";
import { useQueryClient } from "@tanstack/react-query";
import type { Expense, InboundEmailDraft } from "@shared/types";
import { getErrorMessage } from "../lib/api.ts";
import { useCarScope } from "../lib/car-scope.ts";
import { getCategoryMeta } from "../lib/categories.ts";
import { formatDateRu } from "../lib/date.ts";
import { generateIdempotencyKey, type ExpenseDraft } from "../lib/draft.ts";
import {
  loadExpenseDrafts,
  observeExpenseDrafts,
  removeExpenseDraft,
  restoreFields,
  type StoredExpenseDraft,
} from "../lib/expense-drafts.ts";
import { t } from "../lib/i18n.ts";
import { useGarageAccess } from "../lib/garage-access.tsx";
import { formatKopecks } from "../lib/money.ts";
import {
  queryKeys,
  useConfirmInboundEmailDraftMutation,
  useCreateExpenseMutation,
  useDismissInboundEmailDraftMutation,
  useInboundEmailQuery,
} from "../lib/queries.ts";
import { useMobile } from "./context.ts";
import { Glyph } from "./ui.tsx";
import { inboundDraftToExpenseDraft, localDraftExpenseRequest, type InboundDraftEdits } from "./pending-drafts.ts";

export function ConfirmAction({ label, question, disabled, onConfirm, className, describedBy, confirmLabel = t("PendingDrafts.confirm") }: {
  label: string; question: string; disabled: boolean; onConfirm: () => void; className: string; describedBy?: string; confirmLabel?: string;
}) {
  const [asking, setAsking] = useState(false);
  const action = useRef<HTMLButtonElement>(null);
  const cancel = useRef<HTMLButtonElement>(null);
  const interacted = useRef(false);
  useEffect(() => {
    if (asking) {
      interacted.current = true;
      cancel.current?.focus();
    } else if (interacted.current) {
      action.current?.focus();
    }
  }, [asking]);
  if (!asking) return <button ref={action} type="button" className={className} disabled={disabled} aria-describedby={describedBy}
    onClick={() => setAsking(true)}>{label}</button>;
  return <div className="flex flex-wrap items-center gap-2 py-2">
    <span role="alert">{question}</span>
    <button ref={cancel} type="button" className="btn-ghost" onClick={() => setAsking(false)}>{t("Composer.cancel")}</button>
    <button type="button" className="btn-primary" disabled={disabled} aria-describedby={describedBy}
      onClick={() => { setAsking(false); onConfirm(); }}>{confirmLabel}</button>
  </div>;
}

interface Props {
  embedded?: boolean;
  renderInbound?: (draft: InboundEmailDraft, edit: (edits?: InboundDraftEdits) => void) => ReactNode;
  emptyState?: ReactNode;
  onBeforeEdit?: () => void;
}

function inboundSourceLabel(draft: InboundEmailDraft) {
  const label = draft.sourceLabel.trim();
  if (/уведомлени[ея] банка|bank notice/iu.test(label)) return t("PendingDrafts.bankNotice");
  return label || t("PendingDrafts.emailReceipt");
}

export function PendingDraftsQueue({ embedded = false, renderInbound, emptyState = null, onBeforeEdit }: Props = {}) {
  const mobile = useMobile();
  const { canWriteNonFuel } = useGarageAccess();
  const scope = useCarScope();
  const { key, currency } = scope;
  const client = useQueryClient();
  const inboundEnabled = mobile.isOnline && mobile.selectedCar.accessRole === "owner";
  const inbound = useInboundEmailQuery(scope.carId, inboundEnabled);
  const confirmDraft = useConfirmInboundEmailDraftMutation(scope.carId);
  const dismissDraft = useDismissInboundEmailDraftMutation(scope.carId);
  const createExpense = useCreateExpenseMutation();
  const [localDrafts, setLocalDrafts] = useState(() => loadExpenseDrafts(scope));
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const result = useRef<HTMLParagraphElement>(null);
  useEffect(() => {
    setLocalDrafts(loadExpenseDrafts(scope));
    return observeExpenseDrafts(() => setLocalDrafts(loadExpenseDrafts(scope)));
  }, [scope]);

  const inboundDrafts = inboundEnabled ? inbound.data?.pendingDrafts ?? [] : [];
  // The document inbox already reports failures and retries its queries together.
  const showStatus = !embedded && inboundEnabled && (inbound.isLoading || inbound.isError);
  const empty = !showStatus && inboundDrafts.length === 0 && localDrafts.length === 0;
  useEffect(() => {
    if (empty && notice) result.current?.focus();
  }, [empty, notice]);
  if (empty && !notice && !error && !busy) return emptyState;
  const canInbound = inboundEnabled && !mobile.readOnly && !mobile.isArchived;
  const canLocalConfirm = mobile.isOnline && !mobile.readOnly && !mobile.isArchived;
  const canLocalEdit = !mobile.readOnly && !mobile.isArchived;

  function openExpenseDraft(draft: ExpenseDraft, extra?: {
    idempotencyKey?: string;
    stored?: StoredExpenseDraft;
    inboundDraftId?: number;
  }) {
    onBeforeEdit?.();
    mobile.sheets.rememberSheetOpener();
    mobile.sheets.handleCloseSheets();
    mobile.sheets.setExpenseSheet({
      mode: "add",
      category: draft.category,
      preset: "full",
      expandDetails: true,
      idempotencyKey: extra?.idempotencyKey ?? generateIdempotencyKey(),
      inboundDraftId: extra?.inboundDraftId ?? extra?.stored?.inboundDraftId,
      tripId: extra?.stored?.tripId,
      resume: {
        draft,
        file: null,
        status: { kind: "idle" },
        ...(extra?.stored ? { stored: extra.stored, templateId: extra.stored.templateId } : {}),
      },
    });
  }

  function clearFeedback() {
    setError("");
    setNotice("");
  }

  async function confirmInbound(draft: InboundEmailDraft) {
    if (!canInbound || busy) return;
    clearFeedback();
    setBusy(`inbound:confirm:${draft.id}`);
    try {
      await confirmDraft.mutateAsync({ draftId: draft.id });
      await Promise.all([
        client.invalidateQueries({ queryKey: key(queryKeys.expenses()) }),
        client.invalidateQueries({ queryKey: key(["summary"]) }),
        client.invalidateQueries({ queryKey: key(queryKeys.inboundEmail) }),
      ]);
      setNotice(t("PendingDrafts.confirmed", { amount: formatKopecks(draft.amountKopecks, { currency: "RUB" }) }));
    } catch (err) {
      setError(getErrorMessage(err));
    } finally {
      setBusy("");
    }
  }

  async function dismissInbound(draft: InboundEmailDraft) {
    if (!canInbound || busy) return;
    clearFeedback();
    setBusy(`inbound:dismiss:${draft.id}`);
    try {
      await dismissDraft.mutateAsync(draft.id);
      await client.invalidateQueries({ queryKey: key(queryKeys.inboundEmail) });
      setNotice(t("PendingDrafts.dismissed"));
    } catch (err) {
      setError(getErrorMessage(err));
    } finally {
      setBusy("");
    }
  }

  function editInbound(draft: InboundEmailDraft, edits?: InboundDraftEdits) {
    if (!canInbound) return;
    clearFeedback();
    openExpenseDraft(inboundDraftToExpenseDraft(draft, edits), {
      inboundDraftId: draft.id,
    });
  }

  async function confirmLocal(entry: StoredExpenseDraft, body: ReturnType<typeof localDraftExpenseRequest>) {
    if (!canLocalConfirm || !body || busy || (!canWriteNonFuel && body.category !== "fuel")) return;
    clearFeedback();
    setBusy(`local:confirm:${entry.idempotencyKey}`);
    try {
      const saved: Expense = await createExpense.mutateAsync({ body, idempotencyKey: entry.idempotencyKey });
      removeExpenseDraft(entry);
      setNotice(t("PendingDrafts.confirmed", { amount: formatKopecks(saved.amountKopecks) }));
    } catch (err) {
      setError(getErrorMessage(err));
    } finally {
      setBusy("");
    }
  }

  function editLocal(entry: StoredExpenseDraft) {
    if (busy || !canLocalEdit || entry.status === "check" || (!canWriteNonFuel && entry.fields.category !== "fuel")) return;
    clearFeedback();
    openExpenseDraft(restoreFields(entry), { idempotencyKey: entry.idempotencyKey, stored: entry });
  }

  function dismissLocal(entry: StoredExpenseDraft) {
    if (busy) return;
    clearFeedback();
    if (removeExpenseDraft(entry)) setNotice(t("PendingDrafts.dismissed"));
    else setError(t("PendingDrafts.dismissError"));
  }

  const rows: ReactNode[] = [];
  for (const draft of inboundDrafts) {
    if (renderInbound) {
      rows.push(renderInbound(draft, edits => editInbound(draft, edits)));
      continue;
    }
    const id = draft.id;
    rows.push(<div className="pending-draft" key={`inbound:${id}`}>
      <div className="r-row">
        <span className="op-ico tint-teal"><Glyph name="mail" /></span>
        <span className="r-main">
          <span className="r-title">{getCategoryMeta(draft.category).label} · {formatKopecks(draft.amountKopecks, { currency: "RUB" })}</span>
          <span className="r-meta">{[formatDateRu(draft.date, 0), draft.merchant, inboundSourceLabel(draft)].filter(Boolean).join(" · ")}</span>
        </span>
      </div>
      <div className="pending-draft-actions">
        <button type="button" className="btn-ghost sm" disabled={!canInbound || Boolean(busy)}
          onClick={() => void confirmInbound(draft)}>{t("PendingDrafts.confirm")}</button>
        <button type="button" className="btn-ghost sm" disabled={!canInbound || Boolean(busy)}
          onClick={() => editInbound(draft)}>{t("PendingDrafts.edit")}</button>
        <ConfirmAction className="btn-ghost sm" disabled={!canInbound || Boolean(busy)} question={t("DocumentInbox.confirmHide")}
          label={t("PendingDrafts.dismiss")} confirmLabel={t("InboundEmailSection.hide")} onConfirm={() => void dismissInbound(draft)} />
      </div>
    </div>);
  }
  for (const entry of localDrafts) {
    const fields = restoreFields(entry);
    const allowed = canWriteNonFuel || fields.category === "fuel";
    const request = localDraftExpenseRequest(entry, currency);
    const amount = fields.amountInput.trim();
    rows.push(<div className="pending-draft" key={`local:${entry.idempotencyKey}`}>
      <div className="r-row">
        <span className="op-ico tint-violet"><Glyph name="doc" /></span>
        <span className="r-main">
          <span className="r-title">{getCategoryMeta(fields.category).label}{amount ? ` · ${amount}` : ""}</span>
          <span className="r-meta">{[fields.date ? formatDateRu(fields.date, 0) : "", fields.comment, t("PendingDrafts.thisDevice")].filter(Boolean).join(" · ")}</span>
        </span>
      </div>
      {entry.status === "check" && <p className="pending-drafts-feedback">
        {t("ExpenseDraftOffer.checkYourLogNoResponseReceivedNoteText")}
      </p>}
      <div className="pending-draft-actions">
        <button type="button" className="btn-ghost sm" disabled={!allowed || !canLocalConfirm || !request || Boolean(busy)}
          onClick={() => void confirmLocal(entry, request)}>{t("PendingDrafts.confirm")}</button>
        {entry.status !== "check" && <button type="button" className="btn-ghost sm" disabled={!allowed || busy !== "" || !canLocalEdit}
          onClick={() => editLocal(entry)}>{t("PendingDrafts.edit")}</button>}
        <ConfirmAction className="btn-ghost sm" disabled={Boolean(busy)} question={t("PendingDrafts.confirmDismiss")}
          label={t("PendingDrafts.dismiss")} confirmLabel={t("ExpenseDraftOffer.remove")} onConfirm={() => dismissLocal(entry)} />
      </div>
    </div>);
  }

  const content = <div className="pending-drafts-list">
    {showStatus && (inbound.isLoading
      ? <p role="status" className="pending-drafts-feedback">{t("PendingDrafts.loading")}</p>
      : <div className="pending-drafts-feedback flex flex-wrap items-center gap-2">
        <span role="alert">{t("PendingDrafts.loadError")}</span>
        <button type="button" className="btn-ghost sm" disabled={inbound.isFetching}
          onClick={() => void inbound.refetch()}>{t("ExpenseSheet.retry")}</button>
      </div>)}
    {rows}
    {error && <p role="alert" className="pending-drafts-feedback">{error}</p>}
    <p role="status" ref={result} tabIndex={-1} className="pending-drafts-feedback empty:hidden">{notice}</p>
    {empty && !busy && emptyState}
  </div>;
  if (embedded) return content;
  return <section className="auto-section pending-drafts" aria-label={t("PendingDrafts.title")}>
    <div className="auto-section-title"><h2>{t("PendingDrafts.title")}</h2></div>
    {content}
  </section>;
}
