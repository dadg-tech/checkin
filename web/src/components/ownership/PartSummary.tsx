import { t } from '../../lib/i18n.ts';
import { useState } from "react";
import type { InstalledPart, ServiceMapLog } from "@shared/types";
import { formatDateRu, todayIso } from "../../lib/date.ts";
import { formatKopecks, formatOdometerKm } from "../../lib/money.ts";
import { estimatePartWear } from "../../lib/part-wear.ts";

export function CopySku({ sku }: { sku: string }) {
  const [message, setMessage] = useState("");
  return <>
    <button type="button" onClick={async () => {
      try {
        await navigator.clipboard.writeText(sku);
        setMessage(t("PartSummary.partNumberCopied"));
      } catch {
        setMessage(t("PartSummary.copyThePartNumberManually") + sku);
      }
    }}>{t("PartSummary.copyPartNumber")}</button>
    {message && <span className="own-note" role="status">{message}</span>}
  </>;
}

export interface InstallationProps {
  part: InstalledPart;
  distanceKm: number | null;
  previous?: boolean;
  log?: ServiceMapLog;
  onOpenServiceLog: (log: ServiceMapLog) => void;
}

export function PartSummary({ part, distanceKm, previous, log, onOpenServiceLog }: InstallationProps) {
  const wear = previous ? null : estimatePartWear(part, distanceKm, todayIso());
  const mileage = distanceKm === null ? t("PartSummary.morePreciseReadingsAreNeededToCalculateThis") :
    (previous ? t("PartSummary.beforeReplacement") : t("PartSummary.afterInstallation")) + formatOdometerKm(distanceKm);
  return <div className="part-summary">
    <div className="own-row">
      <strong>{part.manufacturer && part.manufacturer + " · "}{part.sku}</strong>
      {part.amountKopecks !== null && <span>{formatKopecks(part.amountKopecks)}</span>}
    </div>
    <p className="own-note">
      {formatDateRu(part.doneDate, 0)} · {part.odometerKm === null ? t("PartSummary.mileageUnknown") : formatOdometerKm(part.odometerKm)}
      {log?.amountKopecks != null && t("PartSummary.amountInLogbook") + formatKopecks(log.amountKopecks)}
    </p>
    <p>{wear?.ageLabel && distanceKm === null ? t("PartSummary.afterInstallation") + wear.ageLabel : mileage}
      {wear?.ageLabel && distanceKm !== null && " · " + wear.ageLabel}</p>
    {wear?.ageLabel && distanceKm === null && <p className="own-note">{t("PartSummary.mileageSinceInstallationUnknown")}</p>}
    {wear?.guideLabel && <div className="part-wear" data-status={wear.status}>
      <span className="part-wear-status">{wear.summary}</span>
      {wear.wearPercent !== null && <progress max={100} value={Math.min(wear.wearPercent, 100)}
        aria-label={t("PartSummary.wearForName", { name: part.name })} aria-valuetext={t("PartSummary.approximatelyWearPercentOfTypicalServiceLifeUsed", { wearPercent: wear.wearPercent })} />}
      <p className="own-note">{t("PartSummary.basedOnAverageServiceLife")}</p>
    </div>}
    {log && <button type="button" className="part-work" aria-haspopup="dialog" onClick={() => onOpenServiceLog(log)}>
      {t("PartSummary.jobTitle", { title: log.title })}
    </button>}
  </div>;
}
