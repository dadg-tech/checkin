import type { ServiceZone } from "../types.ts";

export type RadarFamilyId =
  | "bmw"
  | "vag"
  | "mercedes"
  | "toyota"
  | "nissan"
  | "china"
  | "euro-japan"
  | "universal";

export type RadarCardKind = "weak_point" | "maintenance";

export type RadarTrait =
  | "turbo"
  | "diesel"
  | "cvt"
  | "dct"
  | "at"
  | "awd"
  | "hybrid"
  | "air_suspension"
  | "direct_injection"
  | "general";

export type RadarConfidence = "exact" | "platform" | "trait";

export interface RadarGenerationSource {
  code: string;
  brand: string;
  model: string;
  aliases?: string[];
  since?: number;
  until?: number;
  platform?: string;
}

export interface RadarAggregateSource {
  id: string;
  kind: "engine" | "gearbox" | "drive" | "suspension" | "hybrid";
  label: string;
  aliases?: string[];
  traits?: RadarTrait[];
}

export interface RadarConfigSource {
  id: string;
  brand: string;
  model: string;
  generation?: string;
  aliases?: string[];
  engine?: string;
  gearbox?: string;
  drive?: string;
  suspension?: string;
  traits?: RadarTrait[];
  since?: number;
  until?: number;
}

export interface RadarCardRuleSource {
  /** Match if any of these aggregates is present on every remaining candidate. */
  aggregates?: string[];
  /** Match if any of these generation codes is present on every remaining candidate. */
  generations?: string[];
  /** Match if any of these brands is present. */
  brands?: string[];
  /** Match if any of these models is present. */
  models?: string[];
  /** Match if all listed traits are confirmed on the vehicle. */
  traits?: RadarTrait[];
  /** Exclude if any candidate has one of these aggregates. */
  excludeAggregates?: string[];
  /** Optional model-year window. */
  since?: number;
  until?: number;
  /** Mileage window where this card appears on the radar (km). */
  fromKm: number;
  untilKm: number;
  /** Optional recurring interval for maintenance cards. */
  intervalKm?: number;
  intervalMonths?: number;
}

export interface RadarCardSource {
  id: string;
  kind: RadarCardKind;
  title: string;
  system: string;
  /** Short actionable workshop question or inspection check shown on the radar. */
  check: string;
  /** Optional topic slug: a specific brand/aggregate card suppresses universal cards with the same topic. */
  topic?: string;
  /** Legacy marker prefix for migrated cards (e.g. "bmw-radar"). New cards use "radar". */
  legacyMarkerPrefix?: string;
  /** Optional zone override; otherwise derived from `system`. */
  zone?: ServiceZone;
  rules: RadarCardRuleSource[];
}

export interface RadarFamilySource {
  family: RadarFamilyId;
  label: string;
  /** Brand tokens/aliases used by the tiny client router to select this pack. */
  brands: string[];
  /** Model/chassis/engine hint tokens that route to this family even if brand is omitted. */
  hints?: string[];
  generations: RadarGenerationSource[];
  aggregates: RadarAggregateSource[];
  configs: RadarConfigSource[];
  cards: RadarCardSource[];
}

/** Compact compiled runtime pack served as /assets/radar/<family>.<hash>.json */
export interface RadarPack {
  v: 1;
  family: RadarFamilyId;
  label: string;
  generations: RadarGenerationSource[];
  aggregates: RadarAggregateSource[];
  configs: RadarConfigSource[];
  cards: RadarCardSource[];
}

export interface RadarManifestEntry {
  family: RadarFamilyId;
  url: string;
  hash: string;
  bytes: number;
  cards: number;
}

export interface RadarManifest {
  v: 1;
  packs: Record<RadarFamilyId, RadarManifestEntry>;
}

export interface RadarCarInput {
  name: string;
  spec: string;
  vin?: string;
  bodyCode?: string;
  odometerKm: number | null;
}

export interface RadarHistoryEntry {
  title: string;
  text?: string;
}

export interface RadarHit {
  id: string;
  family: RadarFamilyId;
  kind: RadarCardKind;
  title: string;
  system: string;
  check: string;
  fromKm: number;
  untilKm: number;
  status: "upcoming" | "overdue";
  dueOdometerKm: number;
  intervalKm?: number;
  intervalMonths?: number;
  zone?: ServiceZone;
  markerPrefix: string;
  /** Human-readable reason why this card matched, e.g. "EA888 Gen3 · 2.0 TSI" or "Вариатор". */
  matchedBy: string;
  confidence: RadarConfidence;
  topic?: string;
}
