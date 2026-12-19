import { language, t } from "./i18n.ts";
import english from "./locales/radar.en.json" with { type: "json" };
import type { CreateIssueRequest, CreateMaintenanceItemRequest, ServiceZone } from "@shared/types";
import type {
  RadarAggregateSource,
  RadarCarInput,
  RadarCardRuleSource,
  RadarConfidence,
  RadarConfigSource,
  RadarGenerationSource,
  RadarHit,
  RadarHistoryEntry,
  RadarPack,
  RadarTrait,
} from "@shared/radar/schema.ts";
import { extractCarTraits } from "./radar-router.ts";

export type {
  RadarCarInput,
  RadarFamilyId,
  RadarHit,
  RadarHistoryEntry,
  RadarPack,
  RadarTrait,
} from "@shared/radar/schema.ts";

export const RADAR_SPAN_KM = 10_000;
export const RADAR_LIMIT = 5;
export const MAX_ODOMETER_KM = 9_999_999;

export function radarMarker(id: string, prefix = "radar"): string {
  return `${prefix}:${id}`;
}

export function radarOverlap(fromKm: number, untilKm: number, odometerKm: number): RadarHit["status"] | null {
  if (!Number.isInteger(fromKm) || !Number.isInteger(untilKm) || fromKm < 0 || untilKm < fromKm) return null;
  if (!Number.isInteger(odometerKm) || odometerKm < 0 || odometerKm > MAX_ODOMETER_KM) return null;
  if (untilKm < odometerKm - RADAR_SPAN_KM || fromKm > odometerKm + RADAR_SPAN_KM) return null;
  return untilKm < odometerKm ? "overdue" : "upcoming";
}

export function radarDueKm(
  fromKm: number,
  untilKm: number,
  status: RadarHit["status"],
  odometerKm: number,
): number {
  if (status === "overdue") return Math.max(1, Math.min(odometerKm, MAX_ODOMETER_KM));
  if (fromKm > odometerKm) return fromKm;
  return Math.max(1, Math.min(untilKm, odometerKm + RADAR_SPAN_KM));
}

export function radarZone(system: string): ServiceZone | undefined {
  if (/электр/i.test(system)) return "electrical";
  if (/короб|трансмис/i.test(system)) return "transmission";
  if (/подвес/i.test(system)) return "front";
  if (/тормоз/i.test(system)) return "brakes";
  if (/кузов|крыш/i.test(system)) return "body";
  if (/двигат|охлаж|впуск|выпуск|топлив/i.test(system)) return "engine";
  return undefined;
}

function normalize(value: string): string {
  return value
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/ё/g, "е")
    .replace(/(\d)[.,](?=\d)/g, "$1")
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
}

function sameTopic(radarTitle: string, recordTitle: string): boolean {
  const radarText = normalize(radarTitle);
  const recordText = normalize(recordTitle);
  if (!radarText || !recordText) return false;
  if (radarText === recordText) return true;
  const radarTokens = radarText.split(" ").filter(Boolean);
  const recordTokens = recordText.split(" ").filter(Boolean);
  if (!radarTokens.length || !recordTokens.length) return false;
  const shorter = radarTokens.length <= recordTokens.length ? radarTokens : recordTokens;
  const longer = shorter === radarTokens ? recordTokens : radarTokens;
  const shorterText = shorter.join(" ");
  if (shorterText.length < 20 || shorter.length > longer.length) return false;
  const phrase = ` ${shorterText} `;
  return ` ${longer.join(" ")} `.includes(phrase);
}

function isMarkerChar(char: string): boolean {
  return char.length > 0 && /[\p{L}\p{N}_:-]/u.test(char);
}

function hasMarker(text: string, marker: string): boolean {
  if (!marker) return false;
  let start = 0;
  while (start <= text.length) {
    const index = text.indexOf(marker, start);
    if (index < 0) return false;
    const before = index > 0 ? text[index - 1]! : "";
    const afterIndex = index + marker.length;
    const after = afterIndex < text.length ? text[afterIndex]! : "";
    if (!isMarkerChar(before) && !isMarkerChar(after)) return true;
    start = index + 1;
  }
  return false;
}

export function radarLogged(
  id: string,
  title: string,
  history: readonly RadarHistoryEntry[],
  legacyPrefix?: string,
): boolean {
  const markers = [radarMarker(id, "radar")];
  if (legacyPrefix) markers.push(radarMarker(id, legacyPrefix));
  return history.some((entry) =>
    sameTopic(title, entry.title) ||
    (entry.text !== undefined && markers.some((marker) => hasMarker(entry.text!, marker))));
}

interface TextInfo {
  normalized: string;
  tokens: string[];
  padded: string;
}

function makeText(...values: Array<string | undefined>): TextInfo {
  const normalized = normalize(values.filter(Boolean).join(" "));
  const tokens = normalized ? normalized.split(" ") : [];
  return { normalized, tokens, padded: normalized ? ` ${normalized} ` : " " };
}

function termMatches(info: TextInfo, term: string): boolean {
  const parts = normalize(term).split(" ").filter(Boolean);
  if (!parts.length) return false;
  const phrase = parts.join(" ");
  if (info.padded.includes(` ${phrase} `)) return true;
  return parts.length > 1 && info.tokens.includes(parts.join(""));
}

function termListMatches(info: TextInfo, terms: readonly string[] | undefined): boolean {
  return (terms ?? []).some((term) => termMatches(info, term));
}

const BRAND_GROUPS: readonly (readonly string[])[] = [
  ["bmw", "бмв", "mini"],
  ["volkswagen", "vw", "фольксваген"],
  ["audi", "ауди"],
  ["skoda", "шкода"],
  ["seat", "сеат"],
  ["porsche", "порше"],
  ["mercedes", "mercedes benz", "мерседес", "mb"],
  ["toyota", "тойота"],
  ["lexus", "лексус"],
  ["nissan", "ниссан"],
  ["infiniti", "инфинити"],
  ["geely", "джили"],
  ["chery", "чери"],
  ["exeed", "эксид"],
  ["tank", "танк"],
  ["voyah", "воя"],
  ["lixiang", "li auto", "лисян"],
  ["volvo", "вольво"],
  ["mazda", "мазда"],
  ["land rover", "range rover", "ленд ровер", "рендж ровер"],
  ["subaru", "субару"],
  ["honda", "хонда"],
  ["acura", "акура"],
  ["genesis", "дженезис"],
];

function brandAliases(brand: string): string[] {
  const normalized = normalize(brand);
  if (!normalized) return [];
  const group = BRAND_GROUPS.find((aliases) => aliases.some((alias) => normalize(alias) === normalized));
  if (!group) return [normalized];
  return Array.from(new Set([normalized, ...group.map((alias) => normalize(alias))]));
}

function brandEquivalent(a: string, b: string): boolean {
  const normA = normalize(a);
  const normB = normalize(b);
  if (!normA || !normB) return false;
  if (normA === normB) return true;
  const aliasesA = brandAliases(a);
  const aliasesB = new Set(brandAliases(b));
  return aliasesA.some((alias) => aliasesB.has(alias));
}

function textHasBrand(info: TextInfo, brand: string): boolean {
  return brandAliases(brand).some((alias) => termMatches(info, alias));
}

function findAggregate(
  ref: string,
  pack: RadarPack,
  kind?: RadarAggregateSource["kind"],
): RadarAggregateSource | undefined {
  const aggregates = pack.aggregates ?? [];
  const exact = aggregates.find((aggregate) => aggregate.id === ref && (!kind || aggregate.kind === kind));
  if (exact) return exact;
  const normalizedRef = normalize(ref);
  if (!normalizedRef) return undefined;
  const candidates = kind ? aggregates.filter((aggregate) => aggregate.kind === kind) : aggregates;
  const byAlias = candidates.find((aggregate) =>
    normalize(aggregate.id) === normalizedRef ||
    normalize(aggregate.label) === normalizedRef ||
    (aggregate.aliases ?? []).some((alias) => normalize(alias) === normalizedRef));
  return byAlias;
}

function aggregateMatchedTerms(aggregate: RadarAggregateSource, info: TextInfo): string[] {
  const matched = new Set<string>();
  const add = (term: string | undefined) => {
    if (!term || !termMatches(info, term)) return;
    const normalized = normalize(term);
    if (normalized) matched.add(normalized);
  };
  add(aggregate.id);
  for (const alias of aggregate.aliases ?? []) add(alias);
  return [...matched];
}

function phraseContains(longer: string, shorter: string): boolean {
  return longer !== shorter && ` ${longer} `.includes(` ${shorter} `);
}

function findGeneration(ref: string, generations: readonly RadarGenerationSource[]): RadarGenerationSource | undefined {
  const normalizedRef = normalize(ref);
  if (!normalizedRef) return undefined;
  return generations.find((generation) =>
    normalize(generation.code) === normalizedRef ||
    (generation.aliases ?? []).some((alias) => normalize(alias) === normalizedRef));
}

function canonicalGeneration(ref: string, generations: readonly RadarGenerationSource[]): string {
  return findGeneration(ref, generations)?.code ?? ref.trim();
}

function generationKeys(ref: string, generations: readonly RadarGenerationSource[]): Set<string> {
  const keys = new Set<string>([normalize(ref)]);
  const generation = findGeneration(ref, generations);
  if (generation) {
    keys.add(normalize(generation.code));
    for (const alias of generation.aliases ?? []) keys.add(normalize(alias));
  }
  return keys;
}

function parseYear(info: TextInfo): number | undefined {
  for (const token of info.tokens) {
    if (!/^(?:19[89]\d|20[0-3]\d)$/.test(token)) continue;
    const year = Number(token);
    if (year >= 1980 && year <= 2030) return year;
  }
  return undefined;
}

function inYearRange(year: number | undefined, since?: number, until?: number): boolean {
  if (year === undefined) return true;
  if (typeof since === "number" && year < since) return false;
  if (typeof until === "number" && year > until) return false;
  return true;
}

const CONFIG_FIELDS: readonly (readonly [keyof RadarConfigSource, RadarAggregateSource["kind"]])[] = [
  ["engine", "engine"],
  ["gearbox", "gearbox"],
  ["drive", "drive"],
  ["suspension", "suspension"],
];

function configAggregateIds(config: RadarConfigSource, pack: RadarPack): Set<string> {
  const ids = new Set<string>();
  for (const [field, kind] of CONFIG_FIELDS) {
    const value = config[field];
    if (typeof value !== "string" || !value.trim()) continue;
    const aggregate = findAggregate(value, pack, kind);
    ids.add(aggregate?.id ?? value.trim());
  }
  return ids;
}

function configTraits(config: RadarConfigSource, pack: RadarPack): Set<RadarTrait> {
  const traits = new Set<RadarTrait>(config.traits ?? []);
  for (const [field, kind] of CONFIG_FIELDS) {
    const value = config[field];
    if (typeof value !== "string" || !value.trim()) continue;
    const aggregate = findAggregate(value, pack, kind);
    for (const trait of aggregate?.traits ?? []) traits.add(trait);
  }
  return traits;
}

function intersectSets<T>(sets: readonly Set<T>[]): Set<T> {
  if (!sets.length) return new Set<T>();
  const first = sets[0]!;
  const rest = sets.slice(1);
  return new Set([...first].filter((value) => rest.every((set) => set.has(value))));
}

export interface ResolvedRadarCar {
  candidates: RadarConfigSource[];
  confirmedAggregates: Set<string>;
  confirmedGenerations: Set<string>;
  confirmedTraits: Set<RadarTrait>;
  year?: number;
  matchedLabel: string;
  ambiguous: boolean;
  blocked?: boolean;
}

function hasExplicitFwd(info: TextInfo): boolean {
  return termMatches(info, "fwd") ||
    termMatches(info, "2wd") ||
    termMatches(info, "передний") ||
    info.tokens.some((token) =>
      token === "fwd" ||
      token === "2wd" ||
      token === "передний" ||
      token.startsWith("переднепривод"));
}

function aggregateIsAwd(aggregate: RadarAggregateSource): boolean {
  if (aggregate.traits?.includes("awd")) return true;
  if (aggregate.kind !== "drive") return false;
  const text = normalize([aggregate.id, aggregate.label, ...(aggregate.aliases ?? [])].join(" "));
  return /(?:^| )(?:awd|4wd|4x4|xdrive|haldex|4matic|quattro|4motion)(?: |$)/.test(text);
}

function suppressedAwdAggregateIds(pack: RadarPack): Set<string> {
  const ids = new Set<string>();
  for (const aggregate of pack.aggregates ?? []) {
    if (aggregate.kind === "drive" && aggregateIsAwd(aggregate)) ids.add(aggregate.id);
  }
  return ids;
}

function displacementTokens(...values: Array<string | undefined>): Set<string> {
  const raw = values.filter(Boolean).join(" ");
  const tokens = new Set<string>();
  for (const match of raw.matchAll(/(?<![\p{L}\p{N}])(\d)[.,](\d)(?=$|[^\p{L}\p{N}]|t)/giu)) {
    tokens.add(`${match[1]}${match[2]}`.toLowerCase());
  }
  return tokens;
}

function configMatchesDisplacement(
  config: RadarConfigSource,
  pack: RadarPack,
  displacement: ReadonlySet<string>,
): boolean {
  if (!displacement.size || typeof config.engine !== "string" || !config.engine.trim()) return false;
  const engine = findAggregate(config.engine, pack, "engine");
  if (!engine) return false;
  const engineTokens = new Set(
    [engine.label, ...(engine.aliases ?? [])]
      .flatMap((value) => normalize(value).split(" "))
      .filter(Boolean),
  );
  for (const token of displacement) {
    if (engineTokens.has(token)) return true;
  }
  return false;
}

function effectiveCandidateAggregateIds(
  config: RadarConfigSource,
  pack: RadarPack,
  suppressed: ReadonlySet<string>,
): Set<string> {
  const ids = configAggregateIds(config, pack);
  if (!suppressed.size) return ids;
  for (const id of [...ids]) {
    if (suppressed.has(id)) ids.delete(id);
  }
  return ids;
}

export function resolveCarInPack(car: RadarCarInput, pack: RadarPack): ResolvedRadarCar {
  const fullInfo = makeText(car.name, car.spec, car.bodyCode);
  const nameSpecInfo = makeText(car.name, car.spec);
  const bodyInfo = makeText(car.bodyCode);
  const year = parseYear(fullInfo);
  const generations = pack.generations ?? [];
  const aggregates = pack.aggregates ?? [];
  const configs = pack.configs ?? [];
  const explicitFwd = hasExplicitFwd(nameSpecInfo);
  const displacement = displacementTokens(car.name, car.spec);

  const blockedResult = (): ResolvedRadarCar => ({
    candidates: [],
    confirmedAggregates: new Set(),
    confirmedGenerations: new Set(),
    confirmedTraits: new Set(),
    ...(year !== undefined ? { year } : {}),
    matchedLabel: "",
    ambiguous: false,
    blocked: true,
  });

  const nameSpecGenerations = new Set<string>();
  const bodyGenerations = new Set<string>();
  for (const generation of generations) {
    const terms = [generation.code, ...(generation.aliases ?? [])];
    if (termListMatches(nameSpecInfo, terms)) nameSpecGenerations.add(generation.code);
    if (car.bodyCode?.trim() && termListMatches(bodyInfo, terms)) bodyGenerations.add(generation.code);
  }
  if (bodyInfo.normalized) {
    const exactBody = generations.find((generation) =>
      normalize(generation.code) === bodyInfo.normalized ||
      (generation.aliases ?? []).some((alias) => normalize(alias) === bodyInfo.normalized));
    if (exactBody) bodyGenerations.add(exactBody.code);
  }
  if (bodyGenerations.size > 0 && nameSpecGenerations.size > 0) {
    const agrees = [...bodyGenerations].some((code) => nameSpecGenerations.has(code));
    if (!agrees) return blockedResult();
  }
  const explicitGenerations = new Set<string>([...nameSpecGenerations, ...bodyGenerations]);

  // The public catalog may know a generation's years without listing its trims.
  if (year && explicitGenerations.size && !generations.some(g =>
    explicitGenerations.has(g.code) && inYearRange(year, g.since, g.until))) return blockedResult();

  const explicitAggregates = new Set<string>();
  const explicitByKind = new Map<RadarAggregateSource["kind"], Set<string>>();
  const mentionMatches = new Map<RadarAggregateSource["kind"], { aggregate: RadarAggregateSource; primary: string }[]>();
  for (const aggregate of aggregates) {
    const terms = aggregateMatchedTerms(aggregate, nameSpecInfo);
    if (!terms.length) continue;
    const primary = terms.reduce((best, term) => (term.length > best.length ? term : best), terms[0]!);
    const list = mentionMatches.get(aggregate.kind) ?? [];
    list.push({ aggregate, primary });
    mentionMatches.set(aggregate.kind, list);
  }
  for (const [kind, list] of mentionMatches) {
    const selected: { aggregate: RadarAggregateSource; primary: string }[] = [];
    for (const match of list) {
      const shared = list.some((other) =>
        other !== match &&
        other.aggregate.id !== match.aggregate.id &&
        other.primary === match.primary);
      if (shared) continue;
      const shadowed = list.some((other) =>
        other !== match &&
        other.aggregate.id !== match.aggregate.id &&
        phraseContains(other.primary, match.primary));
      if (shadowed) continue;
      selected.push(match);
    }
    const unique = new Map<string, { aggregate: RadarAggregateSource; primary: string }>();
    for (const match of selected) {
      if (!unique.has(match.aggregate.id)) unique.set(match.aggregate.id, match);
    }
    if (kind === "engine" && unique.size > 1) {
      // Mutually exclusive engines named together: keep both as an explicit
      // filter for candidates, but do not confirm either engine.
      explicitByKind.set(kind, new Set(unique.keys()));
      continue;
    }
    for (const match of unique.values()) {
      const { aggregate } = match;
      explicitAggregates.add(aggregate.id);
      const kindSet = explicitByKind.get(kind) ?? new Set<string>();
      kindSet.add(aggregate.id);
      explicitByKind.set(kind, kindSet);
    }
  }

  const packBrands = Array.from(new Set([
    ...configs.map((config) => config.brand),
    ...generations.map((generation) => generation.brand),
  ].filter(Boolean)));

  const candidateRecords: { config: RadarConfigSource; score: number }[] = [];
  let yearEliminated = 0;
  for (const config of configs) {
    const brandMatched = textHasBrand(fullInfo, config.brand);
    if (!brandMatched) {
      const conflict = packBrands.some((brand) =>
        !brandEquivalent(brand, config.brand) && textHasBrand(fullInfo, brand));
      if (conflict) continue;
    }

    const aliasMatched = termListMatches(fullInfo, config.aliases);
    const baseModelMatched = termMatches(fullInfo, config.model);
    const modelMatched = baseModelMatched || aliasMatched;

    const rawGeneration = config.generation?.trim();
    let generationExplicitlyMatched = false;
    let configGenerationKeys: Set<string> | undefined;
    if (rawGeneration) {
      configGenerationKeys = generationKeys(rawGeneration, generations);
      if (explicitGenerations.size > 0) {
        const matchesExplicit = [...explicitGenerations].some((code) => configGenerationKeys!.has(normalize(code)));
        if (!matchesExplicit) continue;
        generationExplicitlyMatched = true;
      } else {
        generationExplicitlyMatched = [...configGenerationKeys].some((key) => key.length > 0 && termMatches(fullInfo, key));
      }
    }

    if (!modelMatched && !generationExplicitlyMatched) continue;

    let compatible = true;
    for (const [field, kind] of CONFIG_FIELDS) {
      const rawRef = config[field];
      if (typeof rawRef !== "string" || !rawRef.trim()) continue;
      const aggregate = findAggregate(rawRef, pack, kind);
      const refId = aggregate?.id ?? rawRef.trim();
      const explicitKind = explicitByKind.get(aggregate?.kind ?? kind);
      if (explicitKind && explicitKind.size > 0 && !explicitKind.has(refId)) {
        compatible = false;
        break;
      }
    }
    if (!compatible) continue;

    const configYear = inYearRange(year, config.since, config.until);
    const generation = rawGeneration ? findGeneration(rawGeneration, generations) : undefined;
    const generationYear = !generation || inYearRange(year, generation.since, generation.until);
    if (!configYear || !generationYear) {
      if (year !== undefined) yearEliminated++;
      continue;
    }

    const displacementMatched = configMatchesDisplacement(config, pack, displacement);
    let score = 0;
    if (aliasMatched) score += 100;
    if (generationExplicitlyMatched) score += 10;
    if (baseModelMatched) score += 5;
    if (displacementMatched) score += 20;
    candidateRecords.push({ config, score });
  }
  if (candidateRecords.length === 0 && yearEliminated > 0) {
    return blockedResult();
  }
  let filteredRecords = candidateRecords;
  if (filteredRecords.length > 1) {
    const maxScore = Math.max(...filteredRecords.map((record) => record.score));
    filteredRecords = filteredRecords.filter((record) => record.score === maxScore);
  }
  const candidates = filteredRecords.map((record) => record.config);

  const commonAggregates = candidates.length
    ? intersectSets(candidates.map((config) => configAggregateIds(config, pack)))
    : new Set<string>();
  const confirmedAggregates = new Set<string>([
    ...commonAggregates,
    ...explicitAggregates,
  ]);

  if (explicitFwd) {
    for (const id of suppressedAwdAggregateIds(pack)) confirmedAggregates.delete(id);
  }
  const candidateEngineIds = new Set<string>();
  for (const config of candidates) {
    if (typeof config.engine !== "string" || !config.engine.trim()) continue;
    const aggregate = findAggregate(config.engine, pack, "engine");
    candidateEngineIds.add(aggregate?.id ?? config.engine.trim());
  }
  if (candidates.length > 0 && candidateEngineIds.size === 1) {
    const onlyEngine = [...candidateEngineIds][0]!;
    for (const id of [...confirmedAggregates]) {
      const aggregate = aggregates.find((item) => item.id === id);
      if (aggregate?.kind === "engine" && id !== onlyEngine) confirmedAggregates.delete(id);
    }
  }

  const commonGenerations = candidates.length
    ? intersectSets(candidates.map((config) => {
      if (!config.generation?.trim()) return new Set<string>();
      return new Set<string>([canonicalGeneration(config.generation, generations)]);
    }))
    : new Set<string>();
  const confirmedGenerations = new Set<string>([...commonGenerations, ...explicitGenerations]);

  const commonTraits = candidates.length
    ? intersectSets(candidates.map((config) => configTraits(config, pack)))
    : new Set<RadarTrait>();
  const confirmedTraits = new Set<RadarTrait>([
    ...extractCarTraits(car),
    ...commonTraits,
  ]);
  for (const id of confirmedAggregates) {
    const aggregate = aggregates.find((item) => item.id === id);
    for (const trait of aggregate?.traits ?? []) confirmedTraits.add(trait);
  }
  if (explicitFwd) confirmedTraits.delete("awd");

  const engineGearbox = (config: RadarConfigSource) => {
    const engine = typeof config.engine === "string" && config.engine.trim()
      ? (findAggregate(config.engine, pack, "engine")?.id ?? config.engine.trim())
      : "";
    const gearbox = typeof config.gearbox === "string" && config.gearbox.trim()
      ? (findAggregate(config.gearbox, pack, "gearbox")?.id ?? config.gearbox.trim())
      : "";
    return `${normalize(engine)}|${normalize(gearbox)}`;
  };
  const signatures = new Set(candidates.map(engineGearbox));
  const ambiguous = candidates.length > 1 && signatures.size > 1;

  const matchedLabel = buildMatchedLabel(
    fullInfo,
    pack,
    candidates,
    confirmedAggregates,
    confirmedGenerations,
    explicitGenerations,
  );

  return {
    candidates,
    confirmedAggregates,
    confirmedGenerations,
    confirmedTraits,
    ...(year !== undefined ? { year } : {}),
    matchedLabel,
    ambiguous,
  };
}

const englishLabels: Record<string, string> = english.labels;
const englishCards: Record<string, { title: string; check: string }> = english.cards;

function displayLabel(label: string): string {
  return language === "en" ? englishLabels[label] ?? label : label;
}

function generationDisplay(code: string, pack: RadarPack): string {
  const generations = pack.generations ?? [];
  const generation = generations.find((item) => item.code === code) ??
    generations.find((item) => normalize(item.code) === normalize(code));
  if (!generation) return code.trim();
  const rawCode = generation.code.trim();
  const suffix = rawCode.includes("-") ? rawCode.slice(rawCode.lastIndexOf("-") + 1) : rawCode;
  if (suffix && suffix !== rawCode) {
    const suffixAlias = (generation.aliases ?? []).find((alias) => normalize(alias) === normalize(suffix));
    if (suffixAlias && /[a-z]/i.test(suffixAlias) && /\d/.test(suffixAlias) && !/\s/.test(suffixAlias.trim())) {
      return suffixAlias.trim().toUpperCase();
    }
  }
  if (/^[A-Za-z]{1,4}-?\d{1,4}$/.test(rawCode)) return rawCode.toUpperCase();
  if (generation.platform && /^[A-Za-z0-9][A-Za-z0-9 -]{0,11}$/.test(generation.platform.trim())) {
    return generation.platform.trim();
  }
  const looseAlias = (generation.aliases ?? []).find((alias) => /^[A-Za-z]{1,4}-?\d{1,4}$/.test(alias.trim()));
  if (looseAlias) return looseAlias.trim().toUpperCase();
  return "";
}

function buildMatchedLabel(
  info: TextInfo,
  pack: RadarPack,
  candidates: readonly RadarConfigSource[],
  confirmedAggregates: ReadonlySet<string>,
  confirmedGenerations: ReadonlySet<string>,
  explicitGenerations: ReadonlySet<string>,
): string {
  let brandLabel = "";
  let modelLabel = "";

  if (candidates.length > 0) {
    const first = candidates[0]!;
    if (candidates.every((config) => brandEquivalent(config.brand, first.brand))) {
      brandLabel = first.brand.trim();
    }
    if (candidates.every((config) => normalize(config.model) === normalize(first.model))) {
      const modelExplicit = termMatches(info, first.model) || termListMatches(info, first.aliases);
      if (modelExplicit) modelLabel = first.model.trim();
    }
  }

  let generationLabel = "";
  if (explicitGenerations.size > 0) {
    generationLabel = [...explicitGenerations][0] ?? "";
  } else if (confirmedGenerations.size === 1) {
    generationLabel = [...confirmedGenerations][0] ?? "";
  }
  if (generationLabel) generationLabel = generationDisplay(generationLabel, pack);

  const aggregateLabels: string[] = [];
  const aggregates = pack.aggregates ?? [];
  for (const kind of ["engine", "gearbox", "hybrid"] as const) {
    for (const aggregate of aggregates) {
      if (aggregate.kind !== kind || !confirmedAggregates.has(aggregate.id)) continue;
      const rawLabel = displayLabel((aggregate.label || aggregate.id).trim());
      const label = rawLabel.replace(/\s*\([^)]*\)/g, "").trim() || rawLabel;
      if (label && !aggregateLabels.includes(label)) aggregateLabels.push(label);
    }
  }

  let base = [brandLabel, modelLabel].filter(Boolean).join(" ");
  if (generationLabel) base = base ? `${base} ${generationLabel}` : generationLabel;

  const segments: string[] = [];
  if (base) segments.push(base);
  for (const label of aggregateLabels) {
    if (!segments.includes(label)) segments.push(label);
  }
  return segments.join(" · ");
}

const TRAIT_LABELS: Readonly<Record<RadarTrait, string>> = {
  turbo: t("radar-engine.turbocharger"),
  diesel: t("radar-engine.diesel"),
  cvt: t("radar-engine.cvt"),
  dct: t("radar-engine.automatedManual"),
  at: t("radar-engine.automaticTransmission"),
  awd: t("radar-engine.allWheelDrive"),
  hybrid: t("radar-engine.hybrid"),
  air_suspension: t("radar-engine.airSuspension"),
  direct_injection: t("radar-engine.directInjection"),
  general: t("radar-engine.generalCheck"),
};

function confirmedHasAggregate(
  ref: string,
  confirmed: ReadonlySet<string>,
  pack: RadarPack,
): boolean {
  if (confirmed.has(ref)) return true;
  const normalizedRef = normalize(ref);
  for (const id of confirmed) {
    if (normalize(id) === normalizedRef) return true;
  }
  const aggregate = findAggregate(ref, pack);
  if (aggregate && confirmed.has(aggregate.id)) return true;
  return false;
}

function generationOverlapsRuleYear(
  rule: RadarCardRuleSource,
  resolved: ResolvedRadarCar,
  pack: RadarPack,
): boolean {
  if (typeof rule.since !== "number" && typeof rule.until !== "number") return true;
  const codes = new Set([...resolved.confirmedGenerations].map((code) => normalize(code)));
  if (!codes.size) return true;
  const generations = pack.generations ?? [];
  let sawKnown = false;
  for (const code of codes) {
    const generation = generations.find((item) => normalize(item.code) === code);
    if (!generation) return true;
    if (typeof generation.since !== "number" && typeof generation.until !== "number") return true;
    sawKnown = true;
    const genSince = typeof generation.since === "number" ? generation.since : -Infinity;
    const genUntil = typeof generation.until === "number" ? generation.until : Infinity;
    const ruleSince = typeof rule.since === "number" ? rule.since : -Infinity;
    const ruleUntil = typeof rule.until === "number" ? rule.until : Infinity;
    if (genSince <= ruleUntil && genUntil >= ruleSince) return true;
  }
  return !sawKnown;
}

function brandPresent(
  ruleBrand: string,
  resolved: ResolvedRadarCar,
  car: RadarCarInput,
): boolean {
  const info = makeText(car.name, car.spec, car.bodyCode);
  if (textHasBrand(info, ruleBrand)) return true;
  return resolved.candidates.some((candidate) => brandEquivalent(candidate.brand, ruleBrand));
}

function modelPresent(
  ruleModel: string,
  resolved: ResolvedRadarCar,
  car: RadarCarInput,
): boolean {
  const info = makeText(car.name, car.spec);
  if (termMatches(info, ruleModel)) return true;
  const normalizedModel = normalize(ruleModel);
  return resolved.candidates.some((candidate) =>
    normalize(candidate.model) === normalizedModel ||
    termListMatches(info, candidate.aliases) && normalize(candidate.model) === normalizedModel ||
    (candidate.aliases ?? []).some((alias) => normalize(alias) === normalizedModel));
}

function ruleMatches(
  rule: RadarCardRuleSource,
  resolved: ResolvedRadarCar,
  pack: RadarPack,
  car: RadarCarInput,
  odometerKm: number,
): boolean {
  if (radarOverlap(rule.fromKm, rule.untilKm, odometerKm) === null) return false;

  if (resolved.year !== undefined) {
    if (typeof rule.since === "number" && resolved.year < rule.since) return false;
    if (typeof rule.until === "number" && resolved.year > rule.until) return false;
  } else if (typeof rule.since === "number" || typeof rule.until === "number") {
    if (!generationOverlapsRuleYear(rule, resolved, pack)) return false;
  }

  const explicitFwd = hasExplicitFwd(makeText(car.name, car.spec));
  const suppressed = explicitFwd ? suppressedAwdAggregateIds(pack) : new Set<string>();

  if (rule.aggregates?.length) {
    if (resolved.candidates.length > 0) {
      for (const candidate of resolved.candidates) {
        const ids = effectiveCandidateAggregateIds(candidate, pack, suppressed);
        const matchesCandidate = rule.aggregates.some((ref) =>
          confirmedHasAggregate(ref, ids, pack) ||
          confirmedHasAggregate(ref, resolved.confirmedAggregates, pack));
        if (!matchesCandidate) return false;
      }
    } else if (!rule.aggregates.some((ref) => confirmedHasAggregate(ref, resolved.confirmedAggregates, pack))) {
      return false;
    }
  }

  if (rule.generations?.length) {
    const confirmed = new Set([...resolved.confirmedGenerations].map((code) => normalize(code)));
    if (!rule.generations.some((code) => confirmed.has(normalize(code)))) return false;
  }

  if (rule.brands?.length) {
    if (!rule.brands.some((brand) => brandPresent(brand, resolved, car))) return false;
  }

  if (rule.models?.length) {
    if (!rule.models.some((model) => modelPresent(model, resolved, car))) return false;
  }

  if (rule.traits?.length) {
    if (!rule.traits.every((trait) => trait === "general" || resolved.confirmedTraits.has(trait))) return false;
  }

  if (rule.excludeAggregates?.length) {
    if (rule.excludeAggregates.some((ref) => confirmedHasAggregate(ref, resolved.confirmedAggregates, pack))) {
      return false;
    }
    for (const candidate of resolved.candidates) {
      const ids = effectiveCandidateAggregateIds(candidate, pack, suppressed);
      if (rule.excludeAggregates.some((ref) => confirmedHasAggregate(ref, ids, pack))) return false;
    }
  }

  return true;
}

function ruleConfidence(rule: RadarCardRuleSource): RadarConfidence {
  if (rule.aggregates?.length) return "exact";
  if (rule.generations?.length || rule.models?.length || rule.brands?.length) return "platform";
  if (rule.traits?.length) return "trait";
  return "platform";
}

const CONFIDENCE_RANK: Readonly<Record<RadarConfidence, number>> = {
  trait: 1,
  platform: 2,
  exact: 3,
};

function ruleSpecificity(rule: RadarCardRuleSource, confidence: RadarConfidence): number {
  let score = CONFIDENCE_RANK[confidence] * 10;
  if (rule.aggregates?.length) score += 5;
  if (rule.generations?.length) score += 4;
  if (rule.models?.length) score += 3;
  if (rule.brands?.length) score += 2;
  if (rule.traits?.length) score += 1;
  return score;
}

function buildMatchedBy(
  rule: RadarCardRuleSource,
  resolved: ResolvedRadarCar,
  pack: RadarPack,
  car: RadarCarInput,
): string {
  if (rule.aggregates?.length) {
    const explicitFwd = hasExplicitFwd(makeText(car.name, car.spec));
    const suppressed = explicitFwd ? suppressedAwdAggregateIds(pack) : new Set<string>();
    const matchedRefs = new Set<string>();
    for (const candidate of resolved.candidates) {
      const ids = effectiveCandidateAggregateIds(candidate, pack, suppressed);
      for (const ref of rule.aggregates) {
        if (confirmedHasAggregate(ref, ids, pack)) matchedRefs.add(ref);
      }
    }
    for (const ref of rule.aggregates) {
      if (confirmedHasAggregate(ref, resolved.confirmedAggregates, pack)) matchedRefs.add(ref);
    }
    const labels: string[] = [];
    for (const ref of rule.aggregates) {
      if (!matchedRefs.has(ref)) continue;
      const aggregate = findAggregate(ref, pack);
      const label = displayLabel((aggregate?.label || aggregate?.id || ref).trim());
      if (label && !labels.includes(label)) labels.push(label);
    }
    if (labels.length) return labels.join(" · ");
  }

  if (rule.traits?.length) {
    const labels = rule.traits.map((trait) => TRAIT_LABELS[trait]).filter(Boolean);
    if (labels.length) return labels.join(" · ");
  }

  if (rule.generations?.length) {
    if (resolved.matchedLabel) return resolved.matchedLabel;
    const confirmed = new Set([...resolved.confirmedGenerations].map((code) => normalize(code)));
    const matched = rule.generations.filter((code) => confirmed.has(normalize(code)));
    if (matched.length) return matched.join(" · ");
  }

  if (rule.models?.length) {
    if (resolved.matchedLabel) return resolved.matchedLabel;
    return rule.models.join(" · ");
  }

  if (rule.brands?.length) {
    if (resolved.matchedLabel) return resolved.matchedLabel;
    return rule.brands.join(" · ");
  }

  return resolved.matchedLabel || displayLabel(pack.label || "") || t("radar-engine.referenceGuide");
}

interface EvaluatedHit {
  hit: RadarHit;
  specificity: number;
}

function evaluatePack(
  pack: RadarPack,
  resolved: ResolvedRadarCar,
  car: RadarCarInput,
  odometerKm: number,
  history: readonly RadarHistoryEntry[],
): { items: EvaluatedHit[]; topics: Set<string> } {
  const items: EvaluatedHit[] = [];
  const topics = new Set<string>();
  if (resolved.blocked) return { items, topics };

  for (const card of pack.cards ?? []) {
    const matchingRules = (card.rules ?? []).filter((rule) =>
      ruleMatches(rule, resolved, pack, car, odometerKm));
    if (!matchingRules.length) continue;
    if (card.topic) topics.add(card.topic);
    const translated = englishCards[card.id];
    if (radarLogged(card.id, card.title, history, card.legacyMarkerPrefix) ||
      (translated && radarLogged(card.id, translated.title, history, card.legacyMarkerPrefix))) continue;
    const display = language === "en" && translated ? translated : card;

    for (const rule of matchingRules) {
      const status = radarOverlap(rule.fromKm, rule.untilKm, odometerKm);
      if (!status) continue;
      const confidence = ruleConfidence(rule);
      const zone = card.zone ?? radarZone(card.system);
      const hit: RadarHit = {
        id: card.id,
        family: pack.family,
        kind: card.kind,
        title: display.title,
        system: displayLabel(card.system),
        check: display.check,
        fromKm: rule.fromKm,
        untilKm: rule.untilKm,
        status,
        dueOdometerKm: radarDueKm(rule.fromKm, rule.untilKm, status, odometerKm),
        ...(rule.intervalKm !== undefined ? { intervalKm: rule.intervalKm } : {}),
        ...(rule.intervalMonths !== undefined ? { intervalMonths: rule.intervalMonths } : {}),
        ...(zone ? { zone } : {}),
        markerPrefix: card.legacyMarkerPrefix ?? "radar",
        matchedBy: buildMatchedBy(rule, resolved, pack, car),
        confidence,
        ...(card.topic ? { topic: card.topic } : {}),
      };
      items.push({ hit, specificity: ruleSpecificity(rule, confidence) });
    }
  }

  return { items, topics };
}

function compareHitQuality(a: EvaluatedHit, b: EvaluatedHit): number {
  if (a.specificity !== b.specificity) return a.specificity - b.specificity;
  const confidence = CONFIDENCE_RANK[a.hit.confidence] - CONFIDENCE_RANK[b.hit.confidence];
  if (confidence !== 0) return confidence;
  const overdue = Number(a.hit.status === "overdue") - Number(b.hit.status === "overdue");
  if (overdue !== 0) return overdue;
  if (a.hit.untilKm !== b.hit.untilKm) return b.hit.untilKm - a.hit.untilKm;
  if (a.hit.fromKm !== b.hit.fromKm) return b.hit.fromKm - a.hit.fromKm;
  return 0;
}

function sortDistance(hit: RadarHit, odometerKm: number): number {
  return hit.status === "overdue"
    ? odometerKm - hit.untilKm
    : Math.max(0, hit.fromKm - odometerKm);
}

export interface RadarEvaluation {
  hits: RadarHit[];
  matchedLabel: string;
  ambiguous: boolean;
}

export function evaluateRadar(
  car: RadarCarInput,
  packs: { primary?: RadarPack; universal?: RadarPack },
  history: readonly RadarHistoryEntry[] = [],
): RadarEvaluation {
  const primary = packs.primary;
  const universal = packs.universal;
  const resolvedPrimary = primary ? resolveCarInPack(car, primary) : undefined;
  const baseResolvedUniversal = universal ? resolveCarInPack(car, universal) : undefined;
  const resolvedUniversal = baseResolvedUniversal && resolvedPrimary && !resolvedPrimary.blocked
    ? {
      ...baseResolvedUniversal,
      confirmedTraits: new Set<RadarTrait>([
        ...baseResolvedUniversal.confirmedTraits,
        ...resolvedPrimary.confirmedTraits,
      ]),
    }
    : baseResolvedUniversal;
  const matchedLabel = resolvedPrimary?.matchedLabel ?? (primary ? "" : resolvedUniversal?.matchedLabel ?? "");
  const ambiguous = resolvedPrimary?.ambiguous ?? false;
  const odometerKm = car.odometerKm;

  if (odometerKm === null || !Number.isInteger(odometerKm) || odometerKm < 0 || odometerKm > MAX_ODOMETER_KM) {
    return { hits: [], matchedLabel, ambiguous };
  }

  const items: EvaluatedHit[] = [];
  const primaryTopics = new Set<string>();

  if (primary && resolvedPrimary) {
    const primaryEvaluation = evaluatePack(primary, resolvedPrimary, car, odometerKm, history);
    for (const topic of primaryEvaluation.topics) primaryTopics.add(topic);
    items.push(...primaryEvaluation.items);
  }

  if (universal && resolvedUniversal && odometerKm >= 15_000) {
    const universalEvaluation = evaluatePack(universal, resolvedUniversal, car, odometerKm, history);
    for (const item of universalEvaluation.items) {
      if (item.hit.topic && primaryTopics.has(item.hit.topic)) continue;
      items.push(item);
    }
  }

  const byId = new Map<string, EvaluatedHit>();
  for (const item of items) {
    const existing = byId.get(item.hit.id);
    if (!existing || compareHitQuality(item, existing) > 0) byId.set(item.hit.id, item);
  }

  const hits = [...byId.values()].map((item) => item.hit);
  hits.sort((a, b) =>
    Number(b.status === "overdue") - Number(a.status === "overdue") ||
    CONFIDENCE_RANK[b.confidence] - CONFIDENCE_RANK[a.confidence] ||
    sortDistance(a, odometerKm) - sortDistance(b, odometerKm) ||
    a.untilKm - b.untilKm ||
    a.id.localeCompare(b.id));

  return { hits: hits.slice(0, RADAR_LIMIT), matchedLabel, ambiguous };
}

function clip(value: string, max: number): string {
  return value.length <= max ? value : value.slice(0, max);
}

export function radarPlan(hit: RadarHit): CreateMaintenanceItemRequest {
  const marker = hit.markerPrefix || "radar";
  const notes = clip(`${radarMarker(hit.id, marker)} ${hit.check}`, 500);
  return {
    kind: "service",
    title: hit.title,
    notes,
    dueOdometerKm: hit.dueOdometerKm,
    remindKmBefore: 1000,
    ...(hit.intervalKm !== undefined ? { intervalKm: hit.intervalKm } : {}),
    ...(hit.intervalMonths !== undefined ? { intervalMonths: hit.intervalMonths } : {}),
    ...(hit.zone ? { zones: [hit.zone] } : {}),
  };
}

export function radarQuestion(
  hit: Pick<RadarHit, "id" | "title" | "check" | "markerPrefix" | "zone">,
  odometerKm: number,
  today: string,
): CreateIssueRequest {
  const marker = hit.markerPrefix || "radar";
  return {
    title: hit.title,
    description: clip(`${radarMarker(hit.id, marker)} ${hit.check}`, 1000),
    severity: "low",
    reportedDate: today,
    ...(odometerKm >= 1 ? { reportedOdometerKm: odometerKm } : {}),
    ...(hit.zone ? { zones: [hit.zone] } : {}),
  };
}
