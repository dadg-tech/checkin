import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { gzipSync } from "node:zlib";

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
const BMW_RADAR_WINDOWS = {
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

function fail(message) {
  throw new Error(message);
}

function isNonEmptyString(value) {
  return typeof value === "string" && value.trim().length > 0;
}

function readJson(file) {
  let text;
  try {
    text = readFileSync(file, "utf8");
  } catch (error) {
    fail(`Cannot read ${file}: ${error instanceof Error ? error.message : String(error)}`);
  }
  try {
    return JSON.parse(text);
  } catch (error) {
    fail(`Invalid JSON in ${file}: ${error instanceof Error ? error.message : String(error)}`);
  }
}

function requireArray(value, label) {
  if (!Array.isArray(value)) fail(`${label} must be an array`);
  return value;
}

function configId(row) {
  return ["bmw", row.chassis, row.model, row.engine, row.drive]
    .filter(Boolean)
    .join(":")
    .toLowerCase()
    .replace(/\s+/g, "-");
}

function buildBMWRule(item, band) {
  const rule = { fromKm: band.fromKm, untilKm: band.untilKm };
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

function compileBMW(rootDir) {
  const bmwDir = join(rootDir, "shared", "bmw");
  const generationsRaw = requireArray(readJson(join(bmwDir, "generations.json")), "shared/bmw/generations.json");
  const enginesRaw = requireArray(readJson(join(bmwDir, "engines.json")), "shared/bmw/engines.json");
  const classic = requireArray(readJson(join(bmwDir, "classic.json")), "shared/bmw/classic.json");
  const modern = requireArray(readJson(join(bmwDir, "modern.json")), "shared/bmw/modern.json");
  const supplement = requireArray(readJson(join(bmwDir, "supplement.json")), "shared/bmw/supplement.json");
  const longWheelbase = requireArray(
    readJson(join(bmwDir, "long-wheelbase.json")),
    "shared/bmw/long-wheelbase.json",
  );
  const official = requireArray(readJson(join(bmwDir, "issues.json")), "shared/bmw/issues.json");
  const modular = requireArray(readJson(join(bmwDir, "b-series.json")), "shared/bmw/b-series.json");
  const practice = requireArray(readJson(join(bmwDir, "practice.json")), "shared/bmw/practice.json");

  const generations = generationsRaw.map((row) => ({
    code: row.code,
    brand: "BMW",
    model: row.series,
    ...(row.from !== undefined ? { since: row.from } : {}),
    ...(row.to !== undefined ? { until: row.to } : {}),
  }));

  const aggregates = enginesRaw.map((row) => ({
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

  const seenConfigs = new Map();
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

  const issuesById = new Map();
  for (const item of [...official, ...modular, ...practice]) {
    if (isNonEmptyString(item?.id) && !issuesById.has(item.id)) issuesById.set(item.id, item);
  }

  const cards = Object.entries(BMW_RADAR_WINDOWS).map(([id, band]) => {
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

function loadFamilyPacks(rootDir) {
  const dir = join(rootDir, "shared", "radar", "families");
  if (!existsSync(dir)) return [];
  const files = readdirSync(dir).filter((file) => file.endsWith(".json")).sort();
  return files.map((file) => {
    const raw = readJson(join(dir, file));
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
      fail(`shared/radar/families/${file} must contain a JSON object`);
    }
    const source = raw.pack && typeof raw.pack === "object" && !Array.isArray(raw.pack) ? raw.pack : raw;
    const family = source.family ?? file.replace(/\.json$/u, "");
    if (!FAMILY_IDS.has(family)) {
      fail(`shared/radar/families/${file}: unknown family "${family}"`);
    }
    if (!isNonEmptyString(source.label)) {
      fail(`shared/radar/families/${file}: label must be a non-empty string`);
    }
    return {
      v: 1,
      family,
      label: source.label,
      generations: requireArray(source.generations ?? [], `shared/radar/families/${file}: generations`),
      aggregates: requireArray(source.aggregates ?? [], `shared/radar/families/${file}: aggregates`),
      configs: requireArray(source.configs ?? [], `shared/radar/families/${file}: configs`),
      cards: requireArray(source.cards ?? [], `shared/radar/families/${file}: cards`),
    };
  });
}

function validateRule(rule, label, packs, cardKind) {
  if (!rule || typeof rule !== "object" || Array.isArray(rule)) fail(`${label}: rule must be an object`);
  if (!Number.isInteger(rule.fromKm) || !Number.isInteger(rule.untilKm)) {
    fail(`${label}: rule mileage band must use integers`);
  }
  if (rule.fromKm < 0 || rule.fromKm > rule.untilKm || rule.untilKm > MAX_ODOMETER_KM) {
    fail(`${label}: invalid mileage band ${rule.fromKm}–${rule.untilKm}`);
  }
  if (rule.intervalKm !== undefined) {
    if (cardKind !== "maintenance") fail(`${label}: intervalKm is only allowed on maintenance cards`);
    if (!Number.isInteger(rule.intervalKm) || rule.intervalKm < 100 || rule.intervalKm > 500_000) {
      fail(`${label}: invalid intervalKm ${String(rule.intervalKm)}`);
    }
  }
  if (rule.intervalMonths !== undefined) {
    if (cardKind !== "maintenance") fail(`${label}: intervalMonths is only allowed on maintenance cards`);
    if (!Number.isInteger(rule.intervalMonths) || rule.intervalMonths < 1 || rule.intervalMonths > 120) {
      fail(`${label}: invalid intervalMonths ${String(rule.intervalMonths)}`);
    }
  }
  if (packs.family === "universal") return;
  if (Array.isArray(rule.aggregates)) {
    for (const id of rule.aggregates) {
      if (!packs.aggregateIds.has(id)) fail(`${label}: unknown aggregate "${id}"`);
    }
  }
  if (Array.isArray(rule.excludeAggregates)) {
    for (const id of rule.excludeAggregates) {
      if (!packs.aggregateIds.has(id)) fail(`${label}: unknown excluded aggregate "${id}"`);
    }
  }
  if (Array.isArray(rule.generations)) {
    for (const code of rule.generations) {
      if (!packs.generationCodes.has(code)) fail(`${label}: unknown generation "${code}"`);
    }
  }
}

function validatePack(pack) {
  const prefix = `radar pack "${pack.family}"`;
  if (pack.v !== 1) fail(`${prefix}: unsupported schema version ${String(pack.v)}`);
  if (!FAMILY_IDS.has(pack.family)) fail(`${prefix}: unknown family`);
  if (!isNonEmptyString(pack.label)) fail(`${prefix}: label must be non-empty`);

  const generationCodes = new Set();
  for (const generation of requireArray(pack.generations, `${prefix}.generations`)) {
    if (!isNonEmptyString(generation?.code)) fail(`${prefix}: generation code must be non-empty`);
    if (generationCodes.has(generation.code)) fail(`${prefix}: duplicate generation code "${generation.code}"`);
    generationCodes.add(generation.code);
  }

  const aggregateIds = new Set();
  const aggregateAliases = new Set();
  for (const aggregate of requireArray(pack.aggregates, `${prefix}.aggregates`)) {
    if (!isNonEmptyString(aggregate?.id)) fail(`${prefix}: aggregate id must be non-empty`);
    if (aggregateIds.has(aggregate.id)) fail(`${prefix}: duplicate aggregate id "${aggregate.id}"`);
    aggregateIds.add(aggregate.id);
    for (const alias of aggregate.aliases ?? []) aggregateAliases.add(alias);
  }

  const configIds = new Set();
  for (const config of requireArray(pack.configs, `${prefix}.configs`)) {
    if (!isNonEmptyString(config?.id)) fail(`${prefix}: config id must be non-empty`);
    if (configIds.has(config.id)) fail(`${prefix}: duplicate config id "${config.id}"`);
    configIds.add(config.id);
    if (pack.family === "universal") continue;
    if (config.generation && !generationCodes.has(config.generation)) {
      fail(`${prefix}: config "${config.id}" references unknown generation "${config.generation}"`);
    }
    for (const field of ["engine", "gearbox", "suspension"]) {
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

  for (const card of requireArray(pack.cards, `${prefix}.cards`)) {
    if (!isNonEmptyString(card?.id)) fail(`${prefix}: card id must be non-empty`);
    const cardPrefix = `${prefix} card "${card.id}"`;
    if (!isNonEmptyString(card.title)) fail(`${cardPrefix}: title must be non-empty`);
    if (!isNonEmptyString(card.system)) fail(`${cardPrefix}: system must be non-empty`);
    if (!isNonEmptyString(card.check)) fail(`${cardPrefix}: check must be non-empty`);
    if (card.kind !== "weak_point" && card.kind !== "maintenance") {
      fail(`${cardPrefix}: invalid kind "${String(card.kind)}"`);
    }
    const rules = requireArray(card.rules, `${cardPrefix}.rules`);
    if (!rules.length) fail(`${cardPrefix}: at least one rule is required`);
    for (const rule of rules) {
      validateRule(rule, cardPrefix, { family: pack.family, aggregateIds, generationCodes }, card.kind);
    }
  }

  return { aggregateIds, generationCodes };
}

function validatePacks(packs) {
  const cardOwners = new Map();
  for (const pack of packs) {
    validatePack(pack);
    for (const card of pack.cards) {
      const owner = cardOwners.get(card.id);
      if (owner) fail(`Duplicate radar card id "${card.id}" in packs "${owner}" and "${pack.family}"`);
      cardOwners.set(card.id, pack.family);
    }
  }
}

function packOutput(pack) {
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

  const packs = new Map();
  const manifest = { v: 1, packs: {} };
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

function check() {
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

const isMain = process.argv[1] !== undefined &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const args = new Set(process.argv.slice(2));
  if (!args.has("--check")) {
    console.error("Usage: node scripts/radar-compiler.mjs --check");
    process.exitCode = 1;
  } else {
    check();
  }
}
