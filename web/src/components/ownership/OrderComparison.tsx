import { useMemo } from "react";
import type { EstimateReview } from "../../lib/estimate.ts";
import { formatWrappableKopecks as money } from "../../lib/money.ts";
import { compareOrder } from "../../lib/work-order.ts";

interface Props {
  estimateText?: string;
  orderText: string;
  paidKopecks: number | null;
}

function signed(amount: number) {
  return (amount > 0 ? "+" : "") + money(amount);
}

function DocumentTotal({ label, review, total }: { label: string; review: EstimateReview; total: number | null }) {
  const check = review.rows.filter(row => row.inferredColumns ||
    (row.calculatedKopecks != null && row.calculatedKopecks !== row.amountKopecks));
  return (
    <div>
      <div className="own-row">
        <span>{label}{review.quotedKopecks == null && total != null && " · по строкам"}</span>
        <strong>{total == null ? "Итог не определён" : money(total)}</strong>
      </div>
      {review.warning && !review.quotedKopecks && <p className="own-error">{review.warning}</p>}
      {review.rows.length > 0 && review.quotedKopecks != null && review.quotedKopecks !== review.totalKopecks &&
        <p className="own-error">Сумма по строкам {money(review.totalKopecks)} расходится с итогом документа.</p>}
      {review.skipped.length > 0 &&
        <p className="own-note">Вне расчёта строки {review.skipped.slice(0, 10).join(", ")}{review.skipped.length > 10 && "…"}</p>}
      {check.length > 0 && <p className="own-error">Проверьте количество и цену в строках {check.map(r => r.line).join(", ")}.</p>}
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
        {!before ? "Только в наряде" : !after ? "Только в смете" :
          delta ? money(before.amountKopecks) + " → " + money(after.amountKopecks) : "Без изменения цены"}
      </p>
      {before && before.lines.length > 1 && <p className="own-note">Повтор в смете · строки {before.lines.join(", ")}</p>}
      {after && after.lines.length > 1 && <p className="own-error">Повтор в наряде · строки {after.lines.join(", ")}</p>}
    </div>
  );
}

export function OrderComparison({ estimateText = "", orderText, paidKopecks }: Props) {
  const { estimate, order, estimated, ordered, difference, paymentDifference, rows } = useMemo(
    () => compareOrder(estimateText, orderText, paidKopecks), [estimateText, orderText, paidKopecks]);
  if (!estimate && !order) return null;
  const needsReview = (r: ComparisonRow) => r.delta !== 0 || r.before?.lines.length !== 1 || r.after?.lines.length !== 1;
  const changes = rows.filter(needsReview);
  const same = rows.filter(row => !needsReview(row));
  return (
    <section className="own-card own-stack" aria-label="Сверка сумм">
      {difference != null && (
        <div className="own-value" role="status">
          {difference === 0 ? (ordered == null ? "Платёж совпадает со сметой" : "Итог наряда совпадает со сметой") :
            (difference > 0 ? "Доплата к смете " : "Ниже сметы на ") + money(Math.abs(difference))}
        </div>
      )}
      {estimate && <DocumentTotal label="Смета" review={estimate} total={estimated} />}
      {order && <DocumentTotal label="Наряд" review={order} total={ordered} />}
      {paidKopecks != null && <div className="own-row"><span>Оплачено</span><strong>{money(paidKopecks)}</strong></div>}
      {paymentDifference != null && paymentDifference !== 0 &&
        <p className="own-error">Платёж {paymentDifference > 0 ? "больше" : "меньше"} суммы наряда на {money(Math.abs(paymentDifference))}. Проверьте итог.</p>}
      {estimate && !order?.rows.length && <p className="own-note">Для сверки по позициям добавьте строки наряда.</p>}
      {changes.length > 0 && <p className="own-note">Сравниваем по названию. Разные формулировки могут попасть в отдельные строки.</p>}
      {changes.map(row => <Row key={row.key} row={row} />)}
      {same.length > 0 && <details>
        <summary>Без изменений · {same.length}</summary>
        <div className="own-stack">{same.map(row => <Row key={row.key} row={row} />)}</div>
      </details>}
    </section>
  );
}
