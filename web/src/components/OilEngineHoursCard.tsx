import { useEffect, useId, useState, type KeyboardEvent } from "react";
import type { MaintenanceItem, MaintenanceStatus } from "@shared/types";
import {
  SPEED_PRESETS,
  TARGET_PRESETS,
  clampOilEngineHoursConfig,
  computeOilEngineHours,
  type OilEngineHoursConfig,
} from "../lib/oil-engine-hours.ts";
import { ChevronRightIcon, Icon } from "./Icons.tsx";
import "./OilEngineHoursCard.css";

const SPEED_PRESET_LABELS: Record<number, string> = {
  20: "Пробки",
  28: "Город",
  38: "Смеш.",
  55: "Трасса",
};

function formatKmNumber(km: number): string {
  return String(Math.max(0, Math.round(km))).replace(/\B(?=(\d{3})+(?!\d))/g, "\u00A0");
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
        className="oil-hours-toggle"
        aria-expanded={expanded}
        aria-controls={expanded ? editorId : undefined}
        onClick={() => setExpanded((value) => !value)}
      >
        <span className="row-glyph"><Icon name="gauge" size={22} /></span>
        <span className="maintenance-row-text">
          <span className="maintenance-row-title">Моточасы масла</span>
          <span className="maintenance-meta tnum">
            БК {config.avgSpeedKmh} км/ч · лимит {config.targetHours} м/ч
          </span>
        </span>
        <span className="oil-hours-chevron" aria-hidden="true"><ChevronRightIcon /></span>
      </button>
      {expanded ? (
        <div className="oil-hours-editor" id={editorId}>
          <div className="oil-hours-field">
            <span className="oil-hours-field-label">Средняя скорость по БК</span>
            <div className="oil-hours-presets" role="group" aria-label="Пресеты средней скорости">
              {SPEED_PRESETS.map((value) => (
                <button
                  key={value}
                  type="button"
                  className="oil-hours-pill"
                  aria-pressed={config.avgSpeedKmh === value}
                  onClick={() => applyPreset({ avgSpeedKmh: value })}
                >
                  {SPEED_PRESET_LABELS[value] ?? "Скорость"} · {value}
                </button>
              ))}
            </div>
            <label className="oil-hours-input-row">
              <span>Средняя скорость</span>
              <span className="oil-hours-input-wrap">
                <input
                  type="number"
                  inputMode="decimal"
                  min={10}
                  max={140}
                  step={1}
                  value={speedDraft}
                  onChange={(event) => setSpeedDraft(event.target.value)}
                  onBlur={commitDrafts}
                  onKeyDown={commitOnEnter}
                  aria-label="Средняя скорость по БК, км/ч"
                />
                <span className="oil-hours-unit">км/ч</span>
              </span>
            </label>
          </div>
          <div className="oil-hours-field">
            <span className="oil-hours-field-label">Лимит до замены</span>
            <div className="oil-hours-presets" role="group" aria-label="Пресеты лимита моточасов">
              {TARGET_PRESETS.map((value) => (
                <button
                  key={value}
                  type="button"
                  className="oil-hours-pill"
                  aria-pressed={config.targetHours === value}
                  onClick={() => applyPreset({ targetHours: value })}
                >
                  {value} м/ч
                </button>
              ))}
            </div>
            <label className="oil-hours-input-row">
              <span>Лимит моточасов</span>
              <span className="oil-hours-input-wrap">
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
                  aria-label="Лимит моточасов до замены, м/ч"
                />
                <span className="oil-hours-unit">м/ч</span>
              </span>
            </label>
          </div>
          <p className="maintenance-meta">
            Расчёт по средней скорости из бортового компьютера: 1 м/ч ≈ 1 час работы двигателя. Настройка хранится локально.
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
    <span className="oil-dual-progress">
      <span className="oil-dual-row">
        <span className="oil-dual-head">
          <span className="oil-dual-label">Пробег</span>
          <span className="oil-dual-value tnum">
            {formatKmNumber(progress.kmDriven)} / {formatKmNumber(item.intervalKm)} км
          </span>
        </span>
        <span className="maintenance-progress" data-level={kmLevel} aria-hidden="true">
          <span style={{ width: `${kmPercent}%` }} />
        </span>
      </span>
      <span className="oil-dual-row">
        <span className="oil-dual-head">
          <span className="oil-dual-label">Моточасы</span>
          <span className="oil-dual-value tnum">
            ~{progress.engineHours} / {progress.targetHours} м/ч · при {progress.avgSpeedKmh} км/ч
          </span>
        </span>
        <span className="maintenance-progress" data-level={progress.status} aria-hidden="true">
          <span style={{ width: `${progress.percent}%` }} />
        </span>
      </span>
    </span>
  );
}
