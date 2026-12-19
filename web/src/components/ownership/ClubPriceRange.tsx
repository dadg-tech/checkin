import { t } from '../../lib/i18n.ts';
import type { ClubRange } from "@shared/types";
import { medianDeviation } from "../../lib/estimate.ts";
import { formatWrappableKopecks as money } from "../../lib/money.ts";

export function ClubPriceRange({ label, range, quote }: { label: string; range: ClubRange; quote?: number }) {
  const delta = quote == null ? undefined : medianDeviation(quote, range.medianKopecks);
  return <div className="club-range">
    <div className="own-row" aria-live="polite">
      <strong>{label}</strong>
      {delta && <strong className="club-delta">{delta} {t("ClubPriceRange.vsAveragePrice")}</strong>}
    </div>
    {quote != null && <div className="own-row"><span>{t("ClubPriceRange.inEstimate")}</span><strong>{money(quote)}</strong></div>}
    <div className="own-row"><span>{t("ClubPriceRange.averagePrice")}</span><strong>{money(range.medianKopecks)}</strong></div>
    <div className="own-row own-note"><span>{t("ClubPriceRange.typicalRange")}</span><span>{money(range.lowKopecks)} — {money(range.highKopecks)}</span></div>
  </div>;
}
