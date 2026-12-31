import { useLayoutEffect, useRef } from "react";
import type { Expense, ExpenseCategory, ServiceLog } from "@shared/types";
import { RecordByline } from "../components/RecordByline.tsx";
import { exchangeLabel } from "../lib/exchange.ts";
import { useGarageAccess } from "../lib/garage-access.tsx";
import { t } from "../lib/i18n.ts";
import { LOG_LABELS } from "../lib/maintenance-format.ts";
import { formatLiters, formatOdometerKm } from "../lib/money.ts";
import { consumeAnchor, morphFromRect, type SharedElementHandle } from "../lib/motion/sharedElement.ts";
import { useHorizontalSwipe } from "../lib/useHorizontalSwipe.ts";
import type { RowMeasurement } from "../ui/VirtualRows.tsx";
import { useMobile } from "./context.ts";
import { formatLedgerFlow, isMoneyRefund, moneyCategories, moneyDay, signedMoneyAmount } from "./MoneyData.ts";
import { Glyph } from "./ui.tsx";

export interface QueuedExpense {
  id: number;
  date: string;
  datePrecision?: Expense["datePrecision"];
  createdAt: string;
  category: ExpenseCategory;
  amountKopecks: number;
  liters: number | null;
  odometerKm: number | null;
  comment: string;
  ledgerCurrency?: string;
  exchange?: Expense["exchange"];
  queuedStatus: "failed" | "pending";
}

export type Operation = Expense | QueuedExpense;

function operationStatus(entry: Operation) {
  if ("queuedStatus" in entry) return entry.queuedStatus === "failed" ? t("JournalTab.failedToSend") : t("JournalTab.pending");
  return isMoneyRefund(entry) ? t("ExpenseRow.refund") : null;
}

export function operationMeta(entry: Operation, today: string | null, currency: string) {
  return [today && moneyDay(entry.date, today, entry.datePrecision), operationStatus(entry), entry.liters != null && formatLiters(entry.liters),
    entry.odometerKm != null && formatOdometerKm(entry.odometerKm),
    entry.exchange && exchangeLabel(entry.exchange, entry.ledgerCurrency ?? currency)].filter(Boolean).join(" · ");
}

export function JournalOperation({ measurement, entry, today, currency, work, fresh, revealed, selectionMode, selected, active, inline, onReveal, onSelect, onToggleSelect }: {
  measurement?: RowMeasurement;
  entry: Operation; today: string; currency: string; work?: string; fresh: boolean; revealed: boolean;
  selectionMode: boolean; selected: boolean; active: boolean; inline: boolean;
  onReveal: (id: number | null) => void;
  onSelect: (opener: HTMLButtonElement, action?: "edit" | "delete") => void;
  onToggleSelect: () => void;
}) {
  const category = moneyCategories[entry.category];
  const recorded = "attachmentCount" in entry ? entry : null;
  const { platform, isArchived } = useMobile();
  const { canChangeExpense } = useGarageAccess();
  const selectable = Boolean(recorded && canChangeExpense(recorded));
  const canSwipe = platform === "mobile" && !isArchived && !selectionMode && !!recorded && selectable;
  const swipe = useHorizontalSwipe(canSwipe, step => onReveal(step > 0 ? entry.id : null), true, "row");
  const row = useRef<HTMLButtonElement>(null);
  const morph = useRef<SharedElementHandle | null>(null);
  const cancelMorph = () => {
    morph.current?.cancel();
    morph.current = null;
  };
  useLayoutEffect(() => {
    if (!fresh) return;
    const el = row.current;
    if (!el) return;
    const anchor = consumeAnchor("saved-entry");
    if (!anchor) return;
    cancelMorph();
    morph.current = morphFromRect(el, anchor, { durationMs: 300 });
    return cancelMorph;
  }, [fresh]);
  const open = canSwipe && revealed;
  const meta = operationMeta(entry, null, currency);
  const attachments = recorded?.attachmentCount ?? 0;
  return <div {...measurement} className="journal-item" data-fresh={fresh || undefined} data-revealed={open || undefined}
    data-selection-mode={selectionMode || undefined}
    data-selectable={selectionMode ? (selectable ? "true" : "false") : undefined}
    data-selected={selectionMode && selected || undefined}
    {...swipe} onPointerDown={event => { cancelMorph(); swipe.onPointerDown(event); }}>
    <button ref={row} type="button" className={`op-row${active ? " is-selected" : ""}`} data-op={entry.id}
      aria-current={active ? "true" : undefined}
      aria-controls={active ? "journal-operation-details" : undefined}
      aria-haspopup={selectionMode || inline ? undefined : "dialog"}
      aria-pressed={selectionMode && selectable ? selected : undefined}
      disabled={selectionMode && !selectable}
      onClick={event => {
        cancelMorph();
        if (selectionMode) {
          if (selectable) onToggleSelect();
          return;
        }
        if (open) onReveal(null);
        else onSelect(event.currentTarget);
      }}>
      {selectionMode && selectable && <span className="journal-check grid place-items-center flex-none size-[22px] rounded-full" data-checked={selected || undefined} aria-hidden="true"><Glyph name="check" className="sm" /></span>}
      <span className={`op-ico tint-${category.key}`} style={{ color: category.color }}><Glyph name={category.glyph} /></span>
      <div className="op-main">
        <div className="op-title">{work || category.label}</div>
        {platform !== "mobile" && <span className="sr-only">{moneyDay(entry.date, today, entry.datePrecision)}</span>}
        {(meta || attachments > 0) && <div className="op-meta">{meta}
          {attachments > 0 && <>{meta && " · "}<Glyph name="clip" className="sm" /> <span className="sr-only">{t("Journal.attachments")}</span>{attachments}</>}
        </div>}
        {entry.comment.trim() && <div className="op-meta op-comment">{entry.comment.trim()}</div>}
        <RecordByline author={recorded?.createdBy} />
      </div>
      <span className="op-amt">{formatLedgerFlow(signedMoneyAmount(entry), entry.ledgerCurrency ?? currency)}</span>
    </button>
    {canSwipe && <div className="journal-actions" inert={!open} aria-hidden={!open}>
      <button type="button" aria-label={t("ExpenseSheet.change")} title={t("ExpenseSheet.change")}
        onClick={() => row.current && onSelect(row.current, "edit")}><Glyph name="edit" /></button>
      <button type="button" aria-label={t("MoneyExpenseDetails.delete")} title={t("MoneyExpenseDetails.delete")}
        onClick={() => row.current && onSelect(row.current, "delete")}><Glyph name="trash" /></button>
    </div>}
  </div>;
}

export function JournalServiceLog({ measurement, log, workshops, selectionMode, onOpen }: {
  measurement?: RowMeasurement;
  log: ServiceLog; workshops: string[] | undefined; selectionMode: boolean; onOpen: (opener: HTMLButtonElement) => void;
}) {
  const category = moneyCategories.service;
  const meta = [LOG_LABELS[log.kind], ...(workshops ?? [])].filter(Boolean).join(" · ");
  return <div {...measurement} className="journal-item" data-selection-mode={selectionMode || undefined} data-selectable={selectionMode ? "false" : undefined}>
    <button type="button" className="op-row" aria-haspopup={selectionMode ? undefined : "dialog"} disabled={selectionMode}
      onClick={event => onOpen(event.currentTarget)}>
      <span className={`op-ico tint-${category.key}`} style={{ color: category.color }}><Glyph name={category.glyph} /></span>
      <div className="op-main">
        <div className="op-title">{log.title}</div>
        <div className="op-meta">{meta}</div>
        {log.comment && <div className="op-meta op-comment">{log.comment}</div>}
        <RecordByline author={log.createdBy} />
      </div>
      <Glyph name="chevron-right" className="sm" />
    </button>
  </div>;
}
