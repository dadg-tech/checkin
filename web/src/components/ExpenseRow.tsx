import type { RowMeasurement } from "../ui/VirtualRows.tsx";
import { exchangeLabel } from "../lib/exchange.ts";
import { t } from "../lib/i18n.ts";
import { memo, useContext } from "react";
import type { Expense, ServiceLog, Warranty } from "@shared/types";
import { LOG_LABELS, warrantyEnd } from "../lib/maintenance-format.ts";
import { getCategoryMeta } from "../lib/categories.ts";
import { formatExpenseDateRu } from "../lib/date.ts";
import { formatKopecks, formatLiters, formatOdometerKm } from "../lib/money.ts";
import { formatUsedSupplies } from "../lib/supplies.ts";
import { FreshExpense } from "./ExpenseFeedback.ts";
import { Icon } from "../ui/Icon.tsx";
import { RecordByline } from "./RecordByline.tsx";

function warrantyLabel(items?: Warranty[]) {
  if (!items?.[0]) return null;
  if (items.length > 1) return t("ExpenseRow.warrantiesLength", { length: items.length });
  const item = items[0];
  return item.expired ? t("ExpenseRow.warrantyExpired") : t("ExpenseRow.warrantyUntilWarrantyEnd", { warrantyEnd: warrantyEnd(item) });
}

interface RowProps {
  measurement?: RowMeasurement;
  referenceYear: number;
  groupedByDate?: boolean;
}

interface ExpenseRowProps extends RowProps {
  expense: Expense;
  actionLabel?: string;
  onSelect: (expense: Expense) => void;
}

interface ServiceLogRowProps extends RowProps {
  log: ServiceLog;
  warranties?: Warranty[];
  onSelect: (log: ServiceLog) => void;
}

export function ExpenseRow(props: ExpenseRowProps) {
  const fresh = useContext(FreshExpense) === props.expense.id;
  return <OperationButton {...props} fresh={fresh} />;
}

export function ServiceLogRow(props: ServiceLogRowProps) {
  return <OperationButton {...props} />;
}

const OperationButton = memo(function OperationButton(props: (ExpenseRowProps & { fresh: boolean }) | ServiceLogRowProps) {
  const item = "expense" in props ? props.expense : props.log;
  const isExpense = "category" in item;
  const category = isExpense ? item.category : "service";
  const date = isExpense ? item.date : item.doneDate;
  const dateLabel = formatExpenseDateRu(date, isExpense ? item.datePrecision : undefined, props.referenceYear);
  const warranty = "log" in props && warrantyLabel(props.warranties);
  const details = [
    !props.groupedByDate && dateLabel,
    isExpense && item.isRefund && t("ExpenseRow.refund"),
    !isExpense && LOG_LABELS[item.kind],
    isExpense && item.liters !== null && formatLiters(item.liters),
    isExpense && item.tankStatus === "unknown" && t("ExpenseRow.tankUnknown"),
    item.odometerKm !== null && formatOdometerKm(item.odometerKm),
    !isExpense && item.expenseId !== null && t("ExpenseRow.inExpenses"),
    !isExpense && formatUsedSupplies(item.supplies),
    isExpense && (item.lineItems?.length ?? 0) > 0 && t("ExpenseRow.itemsLength", { length: item.lineItems?.length }),
    isExpense && item.exchange && exchangeLabel(item.exchange, item.ledgerCurrency ?? "RUB"),
    item.comment.trim(),
  ].filter(Boolean).join(" · ");

  return (
    <button
      {...props.measurement}
      type="button"
      className="ios-row operation-row"
      data-just-saved={("expense" in props && props.fresh) || undefined}
      aria-haspopup="dialog"
      onClick={() => "expense" in props ? props.onSelect(props.expense) : props.onSelect(props.log)}
    >
      <span className="row-left flex items-center min-w-0">
        <span className="row-glyph" data-category={category}>
          <Icon name={category} size={20} />
        </span>
        <span className="row-text min-w-0 wrap-anywhere">
          <span className="row-title">{isExpense ? getCategoryMeta(category).label : item.title}</span>
          {props.groupedByDate && <time className="sr-only" dateTime={date}>{dateLabel}</time>}
          {details && <span className="row-sub">{details}</span>}
          {!isExpense && item.attachmentCount > 0 && <span className="row-sub"><Icon name="clip" size={13} /> {t("ExpenseRow.files")} {item.attachmentCount}</span>}
          {warranty && <span className="row-sub">{warranty}</span>}
          <RecordByline author={item.createdBy} />
          {"expense" in props && props.actionLabel && <span className="row-action">{props.actionLabel}</span>}
        </span>
      </span>
      <span className="row-right flex items-center gap-2">
        {isExpense && item.attachmentCount > 0 && (
          <span className="att-count-pill tnum" role="img" aria-label={t("ExpenseRow.attachmentsAttachmentCount", { attachmentCount: item.attachmentCount })}>
            <Icon name="clip" size={14} />
            {item.attachmentCount > 1 && item.attachmentCount}
          </span>
        )}
        {item.amountKopecks !== null && (
          <span className="row-amount tnum">{formatKopecks(item.amountKopecks, { currency: isExpense ? item.ledgerCurrency : undefined })}</span>
        )}
        <span className="chevron" aria-hidden="true">
          <Icon name="next" size={12} weight="bold" />
        </span>
      </span>
    </button>
  );
});
