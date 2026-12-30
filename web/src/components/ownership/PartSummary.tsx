import { Icon } from "../../ui/Icon.tsx";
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
  return <div className="grid min-w-0 gap-1 [&_strong]:whitespace-pre-wrap">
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
    {wear?.guideLabel && <div className="grid gap-1 [--wear:var(--ink-1)] data-[status=approaching]:[--wear:var(--warning)] data-[status=overdue]:[--wear:var(--danger)]" data-status={wear.status}>
      <span className="justify-self-start rounded-[1rem] bg-[color-mix(in_srgb,var(--wear)_16%,transparent)] px-2 py-1 text-[length:var(--text-label)] font-[number:var(--fw-semibold)]">{wear.summary}</span>
      {wear.wearPercent !== null && <progress className="h-2 w-full accent-(--wear)" max={100} value={Math.min(wear.wearPercent, 100)}
        aria-label={t("PartSummary.wearForName", { name: part.name })} aria-valuetext={t("PartSummary.approximatelyWearPercentOfTypicalServiceLifeUsed", { wearPercent: wear.wearPercent })} />}
      <p className="own-note">{t("PartSummary.basedOnAverageServiceLife")}</p>
    </div>}
    {log && <button type="button" className="min-h-tap max-w-full cursor-pointer justify-self-start border-none bg-transparent p-0 text-left [font:inherit] text-[length:var(--text-label)] text-content wrap-anywhere" aria-haspopup="dialog" onClick={() => onOpenServiceLog(log)}>
      {t("PartSummary.jobTitle", { title: log.title })} <Icon name="next" size={14} />
    </button>}
  </div>;
}
