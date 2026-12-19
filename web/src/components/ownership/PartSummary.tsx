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
        setMessage("Артикул скопирован");
      } catch {
        setMessage("Скопируйте артикул вручную — " + sku);
      }
    }}>Скопировать артикул</button>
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
  const mileage = distanceKm === null ? "Для расчёта не хватает точных замеров" :
    (previous ? "До замены " : "После установки ") + formatOdometerKm(distanceKm);
  return <div className="part-summary">
    <div className="own-row">
      <strong>{part.manufacturer && part.manufacturer + " · "}{part.sku}</strong>
      {part.amountKopecks !== null && <span>{formatKopecks(part.amountKopecks)}</span>}
    </div>
    <p className="own-note">
      {formatDateRu(part.doneDate, 0)} · {part.odometerKm === null ? "Пробег не указан" : formatOdometerKm(part.odometerKm)}
      {log?.amountKopecks != null && " · Сумма в журнале " + formatKopecks(log.amountKopecks)}
    </p>
    <p>{wear?.ageLabel && distanceKm === null ? "После установки " + wear.ageLabel : mileage}
      {wear?.ageLabel && distanceKm !== null && " · " + wear.ageLabel}</p>
    {wear?.ageLabel && distanceKm === null && <p className="own-note">Пробег после установки неизвестен</p>}
    {wear?.guideLabel && <div className="part-wear" data-status={wear.status}>
      <span className="part-wear-status">{wear.summary}</span>
      {wear.wearPercent !== null && <progress max={100} value={Math.min(wear.wearPercent, 100)}
        aria-label={`Износ детали «${part.name}»`} aria-valuetext={`Использовано примерно ${wear.wearPercent}% ориентира ресурса`} />}
      <p className="own-note">Ориентир по среднему ресурсу</p>
    </div>}
    {log && <button type="button" className="part-work" aria-haspopup="dialog" onClick={() => onOpenServiceLog(log)}>
      Работа «{log.title}» ›
    </button>}
  </div>;
}
