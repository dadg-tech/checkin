import type { MaintenanceItem, MaintenanceStatus } from "@shared/types";

export interface OilEngineHoursConfig {
  avgSpeedKmh: number;
  targetHours: number;
}

export interface OilEngineHoursProgress {
  kmDriven: number;
  engineHours: number;
  targetHours: number;
  hoursRemaining: number;
  percent: number;
  status: MaintenanceStatus;
  avgSpeedKmh: number;
}

export const DEFAULT_AVG_SPEED_KMH = 28;
export const DEFAULT_TARGET_ENGINE_HOURS = 250;
export const MIN_AVG_SPEED_KMH = 10;
export const MAX_AVG_SPEED_KMH = 140;
export const MIN_TARGET_ENGINE_HOURS = 100;
export const MAX_TARGET_ENGINE_HOURS = 500;

export const SPEED_PRESETS = [20, 28, 38, 55] as const;
export const TARGET_PRESETS = [200, 250, 300] as const;

const OIL_PATTERN = /(масл|oil)/i;
const NON_ENGINE_OIL_PATTERN = /(акпп|кпп|мкпп|трансмисс|редуктор|раздат|тормоз|гур|dsg|zf)/i;
const STORAGE_PREFIX = "checkin.oil-engine-hours.v1.";

function defaultConfig(): OilEngineHoursConfig {
  return { avgSpeedKmh: DEFAULT_AVG_SPEED_KMH, targetHours: DEFAULT_TARGET_ENGINE_HOURS };
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

function isValidKm(value: number | null | undefined): value is number {
  return isFiniteNumber(value) && value >= 0;
}

function clampNumber(value: unknown, min: number, max: number, fallback: number): number {
  if (!isFiniteNumber(value)) {
    return fallback;
  }
  return Math.round(Math.min(max, Math.max(min, value)));
}

export function clampOilEngineHoursConfig(
  config: Partial<OilEngineHoursConfig> | null | undefined,
): OilEngineHoursConfig {
  return {
    avgSpeedKmh: clampNumber(config?.avgSpeedKmh, MIN_AVG_SPEED_KMH, MAX_AVG_SPEED_KMH, DEFAULT_AVG_SPEED_KMH),
    targetHours: clampNumber(config?.targetHours, MIN_TARGET_ENGINE_HOURS, MAX_TARGET_ENGINE_HOURS, DEFAULT_TARGET_ENGINE_HOURS),
  };
}

export function isEngineOilMaintenanceItem(
  item: Pick<MaintenanceItem, "kind" | "title">,
): boolean {
  if (item.kind !== "service") {
    return false;
  }
  return OIL_PATTERN.test(item.title) && !NON_ENGINE_OIL_PATTERN.test(item.title);
}

export function computeOilEngineHours(
  item: Pick<MaintenanceItem, "kind" | "title" | "intervalKm" | "kmRemaining" | "lastDoneOdometerKm">,
  odometerKm: number | undefined,
  config: OilEngineHoursConfig,
): OilEngineHoursProgress | null {
  if (!isEngineOilMaintenanceItem(item)) {
    return null;
  }
  const intervalKm = item.intervalKm;
  if (!isValidKm(intervalKm) || intervalKm <= 0) {
    return null;
  }

  let kmDriven: number | null = null;
  if (
    isValidKm(odometerKm)
    && isValidKm(item.lastDoneOdometerKm)
    && odometerKm >= item.lastDoneOdometerKm
  ) {
    kmDriven = odometerKm - item.lastDoneOdometerKm;
  } else if (isFiniteNumber(item.kmRemaining)) {
    kmDriven = Math.max(0, intervalKm - item.kmRemaining);
  }
  if (kmDriven === null) {
    return null;
  }

  const { avgSpeedKmh, targetHours } = clampOilEngineHoursConfig(config);
  const engineHours = Math.round(kmDriven / avgSpeedKmh);
  const percent = Math.round(Math.min(100, Math.max(0, (engineHours / targetHours) * 100)));
  const status: MaintenanceStatus = engineHours >= targetHours
    ? "overdue"
    : percent >= 80
      ? "due_soon"
      : "ok";

  return {
    kmDriven,
    engineHours,
    targetHours,
    hoursRemaining: targetHours - engineHours,
    percent,
    status,
    avgSpeedKmh,
  };
}

export function oilEngineHoursStorageKey(carId: number): string {
  return `${STORAGE_PREFIX}${carId}`;
}

function localStorageOrNull(): Storage | null {
  try {
    if (typeof window === "undefined" || !window.localStorage) {
      return null;
    }
    return window.localStorage;
  } catch {
    return null;
  }
}

export function loadOilEngineHoursConfig(carId: number): OilEngineHoursConfig {
  const storage = localStorageOrNull();
  if (!storage) {
    return defaultConfig();
  }
  try {
    const raw = storage.getItem(oilEngineHoursStorageKey(carId));
    if (!raw) {
      return defaultConfig();
    }
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
      return defaultConfig();
    }
    return clampOilEngineHoursConfig(parsed as Partial<OilEngineHoursConfig>);
  } catch {
    return defaultConfig();
  }
}

export function saveOilEngineHoursConfig(carId: number, config: OilEngineHoursConfig): void {
  const storage = localStorageOrNull();
  if (!storage) {
    return;
  }
  try {
    storage.setItem(oilEngineHoursStorageKey(carId), JSON.stringify(clampOilEngineHoursConfig(config)));
  } catch {
    // Quota or privacy mode: the setting stays in memory for this session.
  }
}
