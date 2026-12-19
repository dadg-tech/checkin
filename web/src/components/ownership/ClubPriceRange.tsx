import type { ClubRange } from "@shared/types";
import { medianDeviation } from "../../lib/estimate.ts";
import { formatWrappableKopecks as money } from "../../lib/money.ts";

export function ClubPriceRange({ label, range, quote }: { label: string; range: ClubRange; quote?: number }) {
  const delta = quote == null ? undefined : medianDeviation(quote, range.medianKopecks);
  return <div className="club-range">
    <div className="own-row" aria-live="polite">
      <strong>{label}</strong>
      {delta && <strong className="club-delta">{delta} к средней цене</strong>}
    </div>
    {quote != null && <div className="own-row"><span>В смете</span><strong>{money(quote)}</strong></div>}
    <div className="own-row"><span>Средняя цена</span><strong>{money(range.medianKopecks)}</strong></div>
    <div className="own-row own-note"><span>Обычная вилка</span><span>{money(range.lowKopecks)} — {money(range.highKopecks)}</span></div>
  </div>;
}
