import { t } from '../../lib/i18n.ts';
import { useMemo } from "react";
import { estimateArithmeticLines, type EstimateReview } from "../../lib/estimate.ts";
import { currentCurrency, formatWrappableKopecks as money } from "../../lib/money.ts";
import { compareOrder } from "../../lib/work-order.ts";

interface Props {
  estimateText?: string;
  orderText: string;
  paidKopecks: number | null;
  useLedgerCurrency?: boolean;
}

function signed(amount: number) {
  return (amount > 0 ? "+" : "") + money(amount);
}

function DocumentTotal({ label, review, total }: { label: string; review: EstimateReview; total: number | null }) {
  const check = estimateArithmeticLines(review);
  return (
    <div>
      <div className="own-row">
        <span>{label}{review.quotedKopecks == null && total != null && t("OrderComparison.byLineItems")}</span>
        <strong>{total == null ? t("OrderComparison.totalUndetermined") : money(total)}</strong>
      </div>
      {review.warning && !review.quotedKopecks && <p className="own-error">{review.warning}</p>}
      {review.rows.length > 0 && review.quotedKopecks != null && review.quotedKopecks !== review.totalKopecks &&
        <p className="own-error">{t("OrderComparison.lineItemSubtotal")} {money(review.totalKopecks)} {t("OrderComparison.differsFromTheDocumentTotal")}</p>}
      {review.skipped.length > 0 &&
        <p className="own-note">{t("OrderComparison.excludedLines")} {review.skipped.slice(0, 10).join(", ")}{review.skipped.length > 10 && "…"}</p>}
      {check.length > 0 && <p className="own-error">{t("OrderComparison.checkTheQuantityAndPriceInLines")} {check.join(", ")}.</p>}
    </div>
  );
}

type ComparisonRow = ReturnType<typeof compareOrder>["rows"][number];

function Row({ row: { before, after, delta } }: { row: ComparisonRow }) {
  return (
    <div>
      <div className="own-row">
        <span>{after?.name ?? before?.name}</span>
        <strong>{delta || !after ? signed(delta) : money(after.amountKopecks)}</strong>
      </div>
      <p className="own-note">
        {!before ? t("OrderComparison.onlyInTheWorkOrder") : !after ? t("OrderComparison.onlyInTheEstimate") :
          delta ? money(before.amountKopecks) + " → " + money(after.amountKopecks) : t("OrderComparison.noPriceChange")}
      </p>
      {before && before.lines.length > 1 && <p className="own-note">{t("OrderComparison.duplicateInEstimateLines")} {before.lines.join(", ")}</p>}
      {after && after.lines.length > 1 && <p className="own-error">{t("OrderComparison.duplicateInWorkOrderLines")} {after.lines.join(", ")}</p>}
    </div>
  );
}

export function OrderComparison({ estimateText = "", orderText, paidKopecks, useLedgerCurrency = false }: Props) {
  const { estimate, order, estimated, ordered, difference, paymentDifference, rows, provisional } = useMemo(
    () => compareOrder(estimateText, orderText, paidKopecks), [estimateText, orderText, paidKopecks]);
  if ((!useLedgerCurrency && currentCurrency() !== "RUB") || (!estimate && !order)) return null;
  const needsReview = (r: ComparisonRow) => r.delta !== 0 || r.before?.lines.length !== 1 || r.after?.lines.length !== 1;
  const changes = rows.filter(needsReview);
  const same = rows.filter(row => !needsReview(row));
  return (
    <section className="own-card own-stack" aria-label={t("OrderComparison.compareTotals")}>
      {difference != null && (
        <div className="own-value" role="status">
          {difference === 0 ? (provisional ? t("OrderComparison.recognizedTotalsMatch") :
            ordered == null ? t("OrderComparison.paymentMatchesEstimate") : t("OrderComparison.workOrderTotalMatchesEstimate")) :
            (difference > 0 ? t("OrderComparison.overEstimateBy") : t("OrderComparison.underEstimateBy")) + money(Math.abs(difference))}
        </div>
      )}
      {provisional && <p className="own-note">{t("OrderComparison.provisional")}</p>}
      {estimate && <DocumentTotal label={t("OrderComparison.estimate")} review={estimate} total={estimated} />}
      {order && <DocumentTotal label={t("OrderComparison.workOrder")} review={order} total={ordered} />}
      {paidKopecks != null && <div className="own-row"><span>{t("OrderComparison.paid")}</span><strong>{money(paidKopecks)}</strong></div>}
      {paymentDifference != null && paymentDifference !== 0 &&
        <p className="own-error">{t("OrderComparison.paymentIs")} {paymentDifference > 0 ? t("OrderComparison.higher") : t("OrderComparison.lower")} {t("OrderComparison.thanTheWorkOrderTotalBy")} {money(Math.abs(paymentDifference))}{t("OrderComparison.checkTheTotal")}</p>}
      {estimate && !order?.rows.length && <p className="own-note">{t("OrderComparison.addWorkOrderLinesForAnItemBy")}</p>}
      {changes.length > 0 && <p className="own-note">{t("OrderComparison.weCompareNamesItemsWithDifferentWordingMay")}</p>}
      {changes.map(row => <Row key={row.key} row={row} />)}
      {same.length > 0 && <details>
        <summary>{t("OrderComparison.unchanged")} {same.length}</summary>
        <div className="own-stack">{same.map(row => <Row key={row.key} row={row} />)}</div>
      </details>}
    </section>
  );
}
