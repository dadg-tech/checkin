import { ReadingInput } from "./ReadingInput.tsx";
import { regional, distanceFactor } from "../lib/regional.ts";
import { locale } from "../lib/i18n.ts";
import { t } from "../lib/i18n.ts";
import { useEffect, useId, useState, type KeyboardEvent } from "react";
import type { MaintenanceItem, MaintenanceStatus } from "@shared/types";
import {
  SPEED_PRESETS,
  TARGET_PRESETS,
  clampOilEngineHoursConfig,
  computeOilEngineHours,
  type OilEngineHoursConfig,
} from "../lib/oil-engine-hours.ts";
import { Icon } from "../ui/Icon.tsx";
import "./OilEngineHoursCard.css";

const SPEED_PRESET_LABELS: Record<number, string> = {
  20: t("OilEngineHoursCard.traffic"),
  28: t("OilEngineHoursCard.city"),
  38: t("OilEngineHoursCard.mixed"),
  55: t("OilEngineHoursCard.highway"),
};

function formatKmNumber(km: number): string {
  return new Intl.NumberFormat(locale, { maximumFractionDigits: 1 }).format(Math.max(0, km) / distanceFactor);
}

function parseDraft(raw: string, fallback: number): number {
  const normalized = raw.replace(",", ".").trim();
  if (!normalized) {
    return fallback;
  }
  const parsed = Number(normalized);
  return Number.isFinite(parsed) ? parsed : fallback;
}

export interface OilEngineHoursCardProps {
  config: OilEngineHoursConfig;
  onChange: (config: OilEngineHoursConfig) => void;
}

export function OilEngineHoursCard({ config, onChange }: OilEngineHoursCardProps) {
  const [expanded, setExpanded] = useState(false);
  const [speedDraft, setSpeedDraft] = useState(String(config.avgSpeedKmh));
  const [hoursDraft, setHoursDraft] = useState(String(config.targetHours));
  const editorId = useId();

  useEffect(() => {
    setSpeedDraft(String(config.avgSpeedKmh));
    setHoursDraft(String(config.targetHours));
  }, [config.avgSpeedKmh, config.targetHours]);

  function applyPreset(next: Partial<OilEngineHoursConfig>) {
    const clamped = clampOilEngineHoursConfig({ ...config, ...next });
    onChange(clamped);
    setSpeedDraft(String(clamped.avgSpeedKmh));
    setHoursDraft(String(clamped.targetHours));
  }

  function commitDrafts() {
    const clamped = clampOilEngineHoursConfig({
      avgSpeedKmh: parseDraft(speedDraft, config.avgSpeedKmh),
      targetHours: parseDraft(hoursDraft, config.targetHours),
    });
    onChange(clamped);
    setSpeedDraft(String(clamped.avgSpeedKmh));
    setHoursDraft(String(clamped.targetHours));
  }

  function commitOnEnter(event: KeyboardEvent<HTMLInputElement>) {
    if (event.key === "Enter") {
      event.preventDefault();
      commitDrafts();
    }
  }

  return (
    <div className="ios-group oil-hours-card">
      <button
        type="button"
        className="oil-hours-toggle flex items-center gap-3 min-h-tap"
        aria-expanded={expanded}
        aria-controls={expanded ? editorId : undefined}
        onClick={() => setExpanded((value) => !value)}
      >
        <span className="row-glyph"><Icon name="gauge" size={22} /></span>
        <span className="maintenance-row-text grid gap-1 min-w-0">
          <span className="maintenance-row-title">{t("OilEngineHoursCard.oilServiceHours")}</span>
          <span className="maintenance-meta tnum">
            {t("OilEngineHoursCard.tripComputer")} {formatKmNumber(config.avgSpeedKmh)} {regional.distance === "mi" ? t("OilEngineHoursCard.mphLimit") : t("OilEngineHoursCard.kmHLimit")} {config.targetHours} {t("OilEngineHoursCard.h")}
          </span>
        </span>
        <span className="oil-hours-chevron" aria-hidden="true"><Icon name="next" size={12} weight="bold" /></span>
      </button>
      {expanded ? (
        <div className="oil-hours-editor grid gap-3" id={editorId}>
          <div className="oil-hours-field grid gap-2 min-w-0">
            <span className="oil-hours-field-label">{t("OilEngineHoursCard.averageSpeedFromTripComputer")}</span>
            <div className="oil-hours-presets flex flex-wrap gap-1.5" role="group" aria-label={t("OilEngineHoursCard.averageSpeedPresets")}>
              {SPEED_PRESETS.map((value) => (
                <button
                  key={value}
                  type="button"
                  className="oil-hours-pill min-h-tap wrap-anywhere"
                  aria-pressed={config.avgSpeedKmh === value}
                  onClick={() => applyPreset({ avgSpeedKmh: value })}
                >
                  {SPEED_PRESET_LABELS[value] ?? t("OilEngineHoursCard.speed")} · {formatKmNumber(value)}
                </button>
              ))}
            </div>
            <label className="oil-hours-input-row flex items-center justify-between gap-2 min-w-0">
              <span>{t("OilEngineHoursCard.averageSpeed")}</span>
              <span className="oil-hours-input-wrap inline-flex items-center gap-1.5 min-w-0">
                <ReadingInput unit={regional.distance}
                  type="text"
                  value={speedDraft}
                  onReading={setSpeedDraft}
                  onBlur={commitDrafts}
                  onKeyDown={commitOnEnter}
                  aria-label={regional.distance === "mi" ? t("OilEngineHoursCard.averageSpeedFromTripComputerMph") : t("OilEngineHoursCard.averageSpeedFromTripComputerKmH")}
                />
                <span className="oil-hours-unit">{regional.distance === "mi" ? t("OilEngineHoursCard.mph") : t("OilEngineHoursCard.kmH")}</span>
              </span>
            </label>
          </div>
          <div className="oil-hours-field grid gap-2 min-w-0">
            <span className="oil-hours-field-label">{t("OilEngineHoursCard.oilChangeInterval")}</span>
            <div className="oil-hours-presets flex flex-wrap gap-1.5" role="group" aria-label={t("OilEngineHoursCard.engineHoursPresets")}>
              {TARGET_PRESETS.map((value) => (
                <button
                  key={value}
                  type="button"
                  className="oil-hours-pill min-h-tap wrap-anywhere"
                  aria-pressed={config.targetHours === value}
                  onClick={() => applyPreset({ targetHours: value })}
                >
                  {value} {t("OilEngineHoursCard.h")}
                </button>
              ))}
            </div>
            <label className="oil-hours-input-row flex items-center justify-between gap-2 min-w-0">
              <span>{t("OilEngineHoursCard.engineHoursLimit")}</span>
              <span className="oil-hours-input-wrap inline-flex items-center gap-1.5 min-w-0">
                <input
                  type="number"
                  inputMode="numeric"
                  min={100}
                  max={500}
                  step={10}
                  value={hoursDraft}
                  onChange={(event) => setHoursDraft(event.target.value)}
                  onBlur={commitDrafts}
                  onKeyDown={commitOnEnter}
                  aria-label={t("OilEngineHoursCard.engineHoursUntilOilChangeH")}
                />
                <span className="oil-hours-unit">{t("OilEngineHoursCard.h")}</span>
              </span>
            </label>
          </div>
          <p className="maintenance-meta">
            {t("OilEngineHoursCard.estimatedFromAverageSpeedOnTheTripComputer")}
          </p>
        </div>
      ) : null}
    </div>
  );
}

export function OilDualProgressBars({
  item,
  odometerKm,
  config,
}: {
  item: Pick<MaintenanceItem, "kind" | "title" | "intervalKm" | "kmRemaining" | "lastDoneOdometerKm"> & {
    status?: MaintenanceStatus;
  };
  odometerKm?: number;
  config: OilEngineHoursConfig;
}) {
  const progress = computeOilEngineHours(item, odometerKm, config);
  if (!progress || item.intervalKm == null || item.intervalKm <= 0) {
    return null;
  }
  const kmPercent = Math.round(
    Math.min(100, Math.max(0, (progress.kmDriven / item.intervalKm) * 100)),
  );
  const kmLevel = item.status ?? progress.status;

  return (
    <span className="oil-dual-progress grid gap-2">
      <span className="oil-dual-row grid min-w-0">
        <span className="oil-dual-head flex flex-wrap justify-between">
          <span className="oil-dual-label">{t("OilEngineHoursCard.mileage")}</span>
          <span className="oil-dual-value tnum">
            {formatKmNumber(progress.kmDriven)} / {formatKmNumber(item.intervalKm)} {regional.distance === "mi" ? t("OilEngineHoursCard.mi") : t("OilEngineHoursCard.km")}
          </span>
        </span>
        <span className="maintenance-progress" data-level={kmLevel} aria-hidden="true">
          <span style={{ width: `${kmPercent}%` }} />
        </span>
      </span>
      <span className="oil-dual-row grid min-w-0">
        <span className="oil-dual-head flex flex-wrap justify-between">
          <span className="oil-dual-label">{t("OilEngineHoursCard.engineHours")}</span>
          <span className="oil-dual-value tnum">
            ~{progress.engineHours} / {progress.targetHours} {t("OilEngineHoursCard.hAt")} {formatKmNumber(progress.avgSpeedKmh)} {regional.distance === "mi" ? t("OilEngineHoursCard.mph") : t("OilEngineHoursCard.kmH")}
          </span>
        </span>
        <span className="maintenance-progress" data-level={progress.status} aria-hidden="true">
          <span style={{ width: `${progress.percent}%` }} />
        </span>
      </span>
    </span>
  );
}
