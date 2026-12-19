import { t } from "../lib/i18n.ts";
import { memo, useContext } from "react";
import type { Expense, ServiceLog, Warranty } from "@shared/types";
import { LOG_LABELS, warrantyEnd } from "../lib/maintenance-format.ts";
import { getCategoryMeta } from "../lib/categories.ts";
import { formatExpenseDateRu } from "../lib/date.ts";
import { formatKopecks, formatLiters, formatOdometerKm } from "../lib/money.ts";
import { formatUsedSupplies } from "../lib/supplies.ts";
import { FreshExpense } from "./ExpenseFeedback.ts";
import { CategoryIcon, ChevronRightIcon, PaperclipIcon } from "./Icons.tsx";
import { RecordByline } from "./RecordByline.tsx";

function warrantyLabel(items?: Warranty[]) {
  if (!items?.[0]) return null;
  if (items.length > 1) return `Гарантии · ${items.length}`;
  const item = items[0];
  return item.expired ? t("Гарантия истекла", "Warranty expired") : `Гарантия до ${warrantyEnd(item)}`;
}

interface RowProps {
  referenceYear: number;
  groupedByDate?: boolean;
}

interface ExpenseRowProps extends RowProps {
  expense: Expense;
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
    isExpense && item.isRefund && t("Возврат", "Refund"),
    !isExpense && LOG_LABELS[item.kind],
    isExpense && item.liters !== null && formatLiters(item.liters),
    isExpense && item.tankStatus === "unknown" && t("Бак неизвестен", "Tank unknown"),
    item.odometerKm !== null && formatOdometerKm(item.odometerKm),
    !isExpense && item.expenseId !== null && t("В расходах", "In expenses"),
    !isExpense && formatUsedSupplies(item.supplies),
    isExpense && (item.lineItems?.length ?? 0) > 0 && `Позиций: ${item.lineItems?.length}`,
    item.comment.trim(),
  ].filter(Boolean).join(" · ");

  return (
    <button
      type="button"
      className="ios-row operation-row"
      data-just-saved={("expense" in props && props.fresh) || undefined}
      aria-haspopup="dialog"
      onClick={() => "expense" in props ? props.onSelect(props.expense) : props.onSelect(props.log)}
    >
      <span className="row-left">
        <span className="row-glyph" data-category={category}>
          <CategoryIcon category={category} size={20} />
        </span>
        <span className="row-text">
          <span className="row-title">{isExpense ? getCategoryMeta(category).label : item.title}</span>
          {props.groupedByDate && <time className="sr-only" dateTime={date}>{dateLabel}</time>}
          {details && <span className="row-sub">{details}</span>}
          {!isExpense && item.attachmentCount > 0 && <span className="row-sub"><PaperclipIcon size={13} /> {t("Файлы ·", "Files ·")} {item.attachmentCount}</span>}
          {warranty && <span className="row-sub">{warranty}</span>}
          <RecordByline author={item.createdBy} />
        </span>
      </span>
      <span className="row-right">
        {isExpense && item.attachmentCount > 0 && (
          <span className="att-count-pill tnum" role="img" aria-label={`Вложений: ${item.attachmentCount}`}>
            <PaperclipIcon />
            {item.attachmentCount > 1 && item.attachmentCount}
          </span>
        )}
        {item.amountKopecks !== null && (
          <span className="row-amount tnum">{formatKopecks(item.amountKopecks)}</span>
        )}
        <span className="chevron">
          <ChevronRightIcon />
        </span>
      </span>
    </button>
  );
});
