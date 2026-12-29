import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { gzipSync } from "node:zlib";
import type {
  RadarAggregateSource,
  RadarCardKind,
  RadarCardRuleSource,
  RadarCardSource,
  RadarConfigSource,
  RadarFamilyId,
  RadarGenerationSource,
  RadarManifest,
  RadarPack,
} from "../shared/radar/schema.ts";

const DEFAULT_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const MAX_ODOMETER_KM = 9_999_999;
const FAMILY_IDS = new Set([
  "bmw",
  "vag",
  "mercedes",
  "toyota",
  "nissan",
  "china",
  "euro-japan",
  "universal",
]);
const DISPLAY_DRIVE_VALUES = new Set(["Задний", "Полный", "Передний"]);

// Mileage windows for BMW radar cards migrated from the legacy radar.
const BMW_RADAR_WINDOWS: Record<string, { fromKm: number; untilKm: number }> = {
  "b-oil-filter-seals": { fromKm: 80_000, untilKm: 140_000 },
  "b48-pcv": { fromKm: 70_000, untilKm: 130_000 },
  "b48-cover": { fromKm: 70_000, untilKm: 130_000 },
  "n47-chain-rattle": { fromKm: 60_000, untilKm: 150_000 },
  "diesel-intake-soot": { fromKm: 90_000, untilKm: 170_000 },
  "diesel-dpf-loading": { fromKm: 120_000, untilKm: 200_000 },
  "m57-intake-flaps": { fromKm: 100_000, untilKm: 180_000 },
  "n43-n53-injector": { fromKm: 70_000, untilKm: 140_000 },
  "n55-charge-pipe": { fromKm: 50_000, untilKm: 110_000 },
  "n55-oil-gasket": { fromKm: 60_000, untilKm: 120_000 },
  "s65-rod-bearings": { fromKm: 80_000, untilKm: 140_000 },
  "n20-oil-pump-drive": { fromKm: 70_000, untilKm: 140_000 },
  "n54-hpfp": { fromKm: 60_000, untilKm: 130_000 },
  "n54-wastegate": { fromKm: 70_000, untilKm: 140_000 },
  "n63-valve-seals": { fromKm: 80_000, untilKm: 160_000 },
  "n52-lifter-noise": { fromKm: 120_000, untilKm: 200_000 },
};

interface BmwGenerationRow {
  code: string;
  series: string;
  from?: number;
  to?: number;
}

interface BmwEngineRow {
  code: string;
}

interface BmwVariantRow {
  chassis: string;
  model: string;
  engine: string;
  drive?: string;
}

interface BmwIssueRow {
  id: string;
  title: string;
  system: string;
  check: string;
  engines?: string[];
  chassis?: string[];
  models?: string[];
  excludeEngines?: string[];
  excludeModels?: string[];
  drive?: string;
  since?: number;
  until?: number;
}

interface RuleContext {
  family: RadarFamilyId;
  aggregateIds: Set<string>;
  generationCodes: Set<string>;
}

interface PackOutput {
  pack: RadarPack;
  json: string;
  hash: string;
  fileName: string;
  url: string;
  bytes: number;
}

function fail(message: string): never {
  throw new Error(message);
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0;
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isInteger(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value);
}

function readJson(file: string): unknown {
  let text: string;
  try {
    text = readFileSync(file, "utf8");
  } catch (error) {
    fail(`Cannot read ${file}: ${error instanceof Error ? error.message : String(error)}`);
  }
  try {
    const parsed: unknown = JSON.parse(text);
    return parsed;
  } catch (error) {
    fail(`Invalid JSON in ${file}: ${error instanceof Error ? error.message : String(error)}`);
  }
}

function requireArray<T = unknown>(value: unknown, label: string): T[] {
  if (!Array.isArray(value)) fail(`${label} must be an array`);
  return value as T[];
}

function configId(row: BmwVariantRow): string {
  return ["bmw", row.chassis, row.model, row.engine, row.drive]
    .filter(Boolean)
    .join(":")
    .toLowerCase()
    .replace(/\s+/g, "-");
}

type BmwRadarRule = RadarCardRuleSource & { drive?: string; excludeModels?: string[] };

function buildBMWRule(item: BmwIssueRow, band: { fromKm: number; untilKm: number }): BmwRadarRule {
  const rule: BmwRadarRule = { fromKm: band.fromKm, untilKm: band.untilKm };
  if (item.engines?.length) rule.aggregates = [...item.engines];
  if (item.chassis?.length) rule.generations = [...item.chassis];
  if (item.models?.length) rule.models = [...item.models];
  if (item.excludeEngines?.length) rule.excludeAggregates = [...item.excludeEngines];
  if (item.excludeModels?.length) rule.excludeModels = [...item.excludeModels];
  if (item.drive) rule.drive = item.drive;
  if (item.since !== undefined) rule.since = item.since;
  if (item.until !== undefined) rule.until = item.until;
  return rule;
}

function compileBMW(rootDir: string): RadarPack {
  const bmwDir = join(rootDir, "shared", "bmw");
  const generationsRaw = requireArray<BmwGenerationRow>(readJson(join(bmwDir, "generations.json")), "shared/bmw/generations.json");
  const enginesRaw = requireArray<BmwEngineRow>(readJson(join(bmwDir, "engines.json")), "shared/bmw/engines.json");
  const classic = requireArray<BmwVariantRow>(readJson(join(bmwDir, "classic.json")), "shared/bmw/classic.json");
  const modern = requireArray<BmwVariantRow>(readJson(join(bmwDir, "modern.json")), "shared/bmw/modern.json");
  const supplement = requireArray<BmwVariantRow>(readJson(join(bmwDir, "supplement.json")), "shared/bmw/supplement.json");
  const longWheelbase = requireArray<BmwVariantRow>(
    readJson(join(bmwDir, "long-wheelbase.json")),
    "shared/bmw/long-wheelbase.json",
  );
  const official = requireArray<BmwIssueRow>(readJson(join(bmwDir, "issues.json")), "shared/bmw/issues.json");
  const modular = requireArray<BmwIssueRow>(readJson(join(bmwDir, "b-series.json")), "shared/bmw/b-series.json");
  const practice = requireArray<BmwIssueRow>(readJson(join(bmwDir, "practice.json")), "shared/bmw/practice.json");

  const generations = generationsRaw.map((row) => ({
    code: row.code,
    brand: "BMW",
    model: row.series,
    ...(row.from !== undefined ? { since: row.from } : {}),
    ...(row.to !== undefined ? { until: row.to } : {}),
  }));

  const aggregates: RadarAggregateSource[] = enginesRaw.map((row) => ({
    id: row.code,
    kind: "engine",
    label: row.code,
  }));
  aggregates.push({
    id: "xdrive",
    kind: "drive",
    label: "xDrive",
    aliases: ["X-Drive"],
    traits: ["awd"],
  });

  const seenConfigs = new Map<string, RadarConfigSource>();
  for (const rows of [classic, modern, supplement, longWheelbase]) {
    for (const row of rows) {
      if (!isNonEmptyString(row?.chassis) || !isNonEmptyString(row?.model) || !isNonEmptyString(row?.engine)) {
        fail("BMW variant row must have chassis, model and engine");
      }
      const key = [row.chassis, row.model, row.engine, row.drive ?? ""].join("\u0000");
      if (seenConfigs.has(key)) continue;
      seenConfigs.set(key, {
        id: configId(row),
        brand: "BMW",
        model: row.model,
        generation: row.chassis,
        engine: row.engine,
        ...(row.drive ? { drive: row.drive } : {}),
      });
    }
  }
  const configs = [...seenConfigs.values()].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));

  const issuesById = new Map<string, BmwIssueRow>();
  for (const item of [...official, ...modular, ...practice]) {
    if (isNonEmptyString(item?.id) && !issuesById.has(item.id)) issuesById.set(item.id, item);
  }

  const cards: RadarCardSource[] = Object.entries(BMW_RADAR_WINDOWS).map(([id, band]) => {
    const item = issuesById.get(id);
    if (!item) fail(`BMW radar card "${id}" not found in shared/bmw issues`);
    return {
      id,
      kind: "weak_point",
      title: item.title,
      system: item.system,
      check: item.check,
      legacyMarkerPrefix: "bmw-radar",
      rules: [buildBMWRule(item, band)],
    };
  });

  return {
    v: 1,
    family: "bmw",
    label: "BMW",
    generations,
    aggregates,
    configs,
    cards,
  };
}

function loadFamilyPacks(rootDir: string): RadarPack[] {
  const dir = join(rootDir, "shared", "radar", "families");
  if (!existsSync(dir)) return [];
  const files = readdirSync(dir).filter((file) => file.endsWith(".json")).sort();
  return files.map((file) => {
    const raw = readJson(join(dir, file));
    if (!isObject(raw)) {
      fail(`shared/radar/families/${file} must contain a JSON object`);
    }
    const source = isObject(raw.pack) ? raw.pack : raw;
    const familyValue = source.family ?? file.replace(/\.json$/u, "");
    if (typeof familyValue !== "string" || !FAMILY_IDS.has(familyValue)) {
      fail(`shared/radar/families/${file}: unknown family "${String(familyValue)}"`);
    }
    if (!isNonEmptyString(source.label)) {
      fail(`shared/radar/families/${file}: label must be a non-empty string`);
    }
    const family = familyValue as RadarFamilyId;
    return {
      v: 1,
      family,
      label: source.label,
      generations: requireArray<RadarGenerationSource>(source.generations ?? [], `shared/radar/families/${file}: generations`),
      aggregates: requireArray<RadarAggregateSource>(source.aggregates ?? [], `shared/radar/families/${file}: aggregates`),
      configs: requireArray<RadarConfigSource>(source.configs ?? [], `shared/radar/families/${file}: configs`),
      cards: requireArray<RadarCardSource>(source.cards ?? [], `shared/radar/families/${file}: cards`),
    };
  });
}

function validateRule(rule: unknown, label: string, packs: RuleContext, cardKind: RadarCardKind): void {
  if (!isObject(rule)) fail(`${label}: rule must be an object`);
  const fromKm = rule.fromKm;
  const untilKm = rule.untilKm;
  if (!isInteger(fromKm) || !isInteger(untilKm)) {
    fail(`${label}: rule mileage band must use integers`);
  }
  if (fromKm < 0 || fromKm > untilKm || untilKm > MAX_ODOMETER_KM) {
    fail(`${label}: invalid mileage band ${fromKm}–${untilKm}`);
  }
  const intervalKm = rule.intervalKm;
  if (intervalKm !== undefined) {
    if (cardKind !== "maintenance") fail(`${label}: intervalKm is only allowed on maintenance cards`);
    if (!isInteger(intervalKm) || intervalKm < 100 || intervalKm > 500_000) {
      fail(`${label}: invalid intervalKm ${String(intervalKm)}`);
    }
  }
  const intervalMonths = rule.intervalMonths;
  if (intervalMonths !== undefined) {
    if (cardKind !== "maintenance") fail(`${label}: intervalMonths is only allowed on maintenance cards`);
    if (!isInteger(intervalMonths) || intervalMonths < 1 || intervalMonths > 120) {
      fail(`${label}: invalid intervalMonths ${String(intervalMonths)}`);
    }
  }
  if (packs.family === "universal") return;
  if (Array.isArray(rule.aggregates)) {
    for (const id of rule.aggregates) {
      if (typeof id !== "string" || !packs.aggregateIds.has(id)) fail(`${label}: unknown aggregate "${String(id)}"`);
    }
  }
  if (Array.isArray(rule.excludeAggregates)) {
    for (const id of rule.excludeAggregates) {
      if (typeof id !== "string" || !packs.aggregateIds.has(id)) fail(`${label}: unknown excluded aggregate "${String(id)}"`);
    }
  }
  if (Array.isArray(rule.generations)) {
    for (const code of rule.generations) {
      if (typeof code !== "string" || !packs.generationCodes.has(code)) fail(`${label}: unknown generation "${String(code)}"`);
    }
  }
}

function validatePack(pack: RadarPack): RuleContext {
  const prefix = `radar pack "${pack.family}"`;
  if (pack.v !== 1) fail(`${prefix}: unsupported schema version ${String(pack.v)}`);
  if (!FAMILY_IDS.has(pack.family)) fail(`${prefix}: unknown family`);
  if (!isNonEmptyString(pack.label)) fail(`${prefix}: label must be non-empty`);

  const generationCodes = new Set<string>();
  for (const generation of requireArray<RadarGenerationSource>(pack.generations, `${prefix}.generations`)) {
    if (!isNonEmptyString(generation?.code)) fail(`${prefix}: generation code must be non-empty`);
    if (generationCodes.has(generation.code)) fail(`${prefix}: duplicate generation code "${generation.code}"`);
    generationCodes.add(generation.code);
  }

  const aggregateIds = new Set<string>();
  const aggregateAliases = new Set<string>();
  for (const aggregate of requireArray<RadarAggregateSource>(pack.aggregates, `${prefix}.aggregates`)) {
    if (!isNonEmptyString(aggregate?.id)) fail(`${prefix}: aggregate id must be non-empty`);
    if (aggregateIds.has(aggregate.id)) fail(`${prefix}: duplicate aggregate id "${aggregate.id}"`);
    aggregateIds.add(aggregate.id);
    for (const alias of aggregate.aliases ?? []) aggregateAliases.add(alias);
  }

  const configIds = new Set<string>();
  for (const config of requireArray<RadarConfigSource>(pack.configs, `${prefix}.configs`)) {
    if (!isNonEmptyString(config?.id)) fail(`${prefix}: config id must be non-empty`);
    if (configIds.has(config.id)) fail(`${prefix}: duplicate config id "${config.id}"`);
    configIds.add(config.id);
    if (pack.family === "universal") continue;
    if (config.generation && !generationCodes.has(config.generation)) {
      fail(`${prefix}: config "${config.id}" references unknown generation "${config.generation}"`);
    }
    for (const field of ["engine", "gearbox", "suspension"] as const) {
      const value = config[field];
      if (value && !aggregateIds.has(value)) {
        fail(`${prefix}: config "${config.id}" references unknown aggregate "${value}"`);
      }
    }
    const drive = config.drive;
    if (drive && !aggregateIds.has(drive) && !aggregateAliases.has(drive) && !DISPLAY_DRIVE_VALUES.has(drive)) {
      fail(`${prefix}: config "${config.id}" references unknown aggregate "${drive}"`);
    }
  }

  for (const card of requireArray<RadarCardSource>(pack.cards, `${prefix}.cards`)) {
    if (!isNonEmptyString(card?.id)) fail(`${prefix}: card id must be non-empty`);
    const cardPrefix = `${prefix} card "${card.id}"`;
    if (!isNonEmptyString(card.title)) fail(`${cardPrefix}: title must be non-empty`);
    if (!isNonEmptyString(card.system)) fail(`${cardPrefix}: system must be non-empty`);
    if (!isNonEmptyString(card.check)) fail(`${cardPrefix}: check must be non-empty`);
    if (card.kind !== "weak_point" && card.kind !== "maintenance") {
      fail(`${cardPrefix}: invalid kind "${String(card.kind)}"`);
    }
    const rules = requireArray<RadarCardRuleSource>(card.rules, `${cardPrefix}.rules`);
    if (!rules.length) fail(`${cardPrefix}: at least one rule is required`);
    for (const rule of rules) {
      validateRule(rule, cardPrefix, { family: pack.family, aggregateIds, generationCodes }, card.kind);
    }
  }

  return { family: pack.family, aggregateIds, generationCodes };
}

function validatePacks(packs: RadarPack[]): void {
  const cardOwners = new Map<string, string>();
  for (const pack of packs) {
    validatePack(pack);
    for (const card of pack.cards) {
      const owner = cardOwners.get(card.id);
      if (owner) fail(`Duplicate radar card id "${card.id}" in packs "${owner}" and "${pack.family}"`);
      cardOwners.set(card.id, pack.family);
    }
  }
}

function packOutput(pack: RadarPack): PackOutput {
  const json = JSON.stringify(pack);
  const hash = createHash("sha256").update(json).digest("hex").slice(0, 8);
  const fileName = `assets/radar/${pack.family}.${hash}.json`;
  const url = `/${fileName}`;
  const bytes = Buffer.byteLength(json, "utf8");
  return { pack, json, hash, fileName, url, bytes };
}

export function compileRadarPacks(rootDir = DEFAULT_ROOT) {
  const root = resolve(rootDir);
  const packList = [compileBMW(root), ...loadFamilyPacks(root)];
  validatePacks(packList);

  const packs = new Map<RadarFamilyId, PackOutput>();
  const manifest: RadarManifest = { v: 1, packs: {} as RadarManifest["packs"] };
  for (const pack of packList) {
    if (packs.has(pack.family)) fail(`Duplicate radar pack for family "${pack.family}"`);
    const entry = packOutput(pack);
    packs.set(pack.family, entry);
    manifest.packs[pack.family] = {
      family: pack.family,
      url: entry.url,
      hash: entry.hash,
      bytes: entry.bytes,
      cards: pack.cards.length,
    };
  }
  return { packs, manifest };
}

function check(): void {
  try {
    const { packs } = compileRadarPacks();
    console.log("radar\tcards\traw\tgzip\turl");
    let totalRaw = 0;
    let totalGzip = 0;
    for (const entry of packs.values()) {
      const gzipBytes = gzipSync(entry.json).length;
      totalRaw += entry.bytes;
      totalGzip += gzipBytes;
      console.log(
        `${entry.pack.family}\t${entry.pack.cards.length}\t${entry.bytes}\t${gzipBytes}\t${entry.url}`,
      );
    }
    console.log(`total\t${packs.size} packs\t${totalRaw}\t${totalGzip}`);
  } catch (error) {
    console.error(`radar-compiler: ${error instanceof Error ? error.message : String(error)}`);
    process.exitCode = 1;
  }
}

const entry = process.argv[1];
const isMain = entry !== undefined && resolve(entry) === fileURLToPath(import.meta.url);
if (isMain) {
  const args = new Set(process.argv.slice(2));
  if (!args.has("--check")) {
    console.error("Usage: node scripts/radar-compiler.ts --check");
    process.exitCode = 1;
  } else {
    check();
  }
}
