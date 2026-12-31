import type { StoredTelemetryEvent } from "@shared/types";
import { locale, t } from "../lib/i18n.ts";
import { Glyph } from "./ui.tsx";

const number = new Intl.NumberFormat(locale, { maximumFractionDigits: 2 });
const capturedAt = new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeStyle: "short" });
const sources: Record<StoredTelemetryEvent["source"], string> = {
  obd2: "OBD2",
  wican: "WiCAN",
  starline: "StarLine",
  pandora: "Pandora",
  shortcut: t("HomeTelemetry.shortcuts"),
  manual: t("HomeTelemetry.manualEntry"),
  home_assistant: "Home Assistant",
};

export function hasTelemetryReadings(reading: StoredTelemetryEvent | null | undefined): reading is StoredTelemetryEvent {
  return !!reading && (reading.fuelPct != null || reading.batteryV != null || !!reading.dtcCodes?.length);
}

const readingClass = "home-telemetry-item inline-flex min-w-0 max-w-full items-baseline gap-1 wrap-anywhere";

export function HomeTelemetryReadings({ reading, batteryOnly = false }: { reading: StoredTelemetryEvent; batteryOnly?: boolean }) {
  const { observedAt, source, fuelPct, batteryV, dtcCodes } = reading;
  const observed = new Date(observedAt);
  return <span className="home-telemetry-readings grid min-h-0 gap-1">
    <span className="home-telemetry-values flex flex-wrap items-center gap-x-3 gap-y-1 text-caption text-secondary">
      {!batteryOnly && fuelPct != null && <span className={readingClass}>{t("HomeTelemetry.fuel")} <strong className="tnum">{number.format(fuelPct)}%</strong></span>}
      {batteryV != null && <span className={readingClass}>{t("HomeTelemetry.battery")} <strong className="tnum">{number.format(batteryV)} {t("HomeTelemetry.v")}</strong></span>}
      {!batteryOnly && !!dtcCodes?.length && <span className="home-telemetry-item home-telemetry-dtc inline-flex min-w-0 max-w-full flex-wrap items-center gap-1 wrap-anywhere rounded-control px-2 py-[2px]"><Glyph name="alert" className="xs" />{t("Service.faultCodes")} <strong className="tnum">{dtcCodes.join(", ")}</strong></span>}
    </span>
    <small className="home-telemetry-meta">{sources[source]}{Number.isFinite(observed.getTime()) && <> · <time className="tnum" dateTime={observedAt}>{capturedAt.format(observed)}</time></>}</small>
  </span>;
}
