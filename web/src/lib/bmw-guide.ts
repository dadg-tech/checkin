import {
  bodies, drives, engineDescriptions, fuels, issueCopy, layouts, markets, sourceLabels, systems, transmissionCopy,
} from "./bmw-guide.en.ts";
import type { Language } from "./i18n.ts";
import { matchesBmwEngine } from "./bmw-engine-code.ts";
import archive from "./bmw-archive.ts";
import { lookupBMW } from "./bmw-catalog.ts";
import generations from "../../../shared/bmw/generations.json" with { type: "json" };
import engines from "../../../shared/bmw/engines.json" with { type: "json" };
import modern from "../../../shared/bmw/modern.json" with { type: "json" };
import supplement from "../../../shared/bmw/supplement.json" with { type: "json" };
import classic from "../../../shared/bmw/classic.json" with { type: "json" };
import longBase from "../../../shared/bmw/long-wheelbase.json" with { type: "json" };
import parts from "../../../shared/bmw/transmissions.json" with { type: "json" };
import official from "../../../shared/bmw/issues.json" with { type: "json" };
import modular from "../../../shared/bmw/b-series.json" with { type: "json" };
import practice from "../../../shared/bmw/practice.json" with { type: "json" };

export { generations, engines };
export interface Variant {
  chassis: string;
  model: string;
  engine: string;
  market: string;
  gearbox: string;
  drive: string;
  url: string;
  gearboxUrl?: string;
  specification?: string;
  volume?: string;
}
interface Reference {
  id: string;
  title: string;
  chassis: string[];
  engines: string[];
  models?: string[];
  drive?: string;
  excludeEngines?: string[];
  excludeModels?: string[];
  since?: number;
  until?: number;
  scope: string;
  description: string;
  check: string;
  url: string;
}
export interface Issue extends Reference {
  system: string;
  symptoms: string;
  source: string;
  official: boolean;
}
export const transmissions: Reference[] = parts;
export const issues: Issue[] = [
  ...official.map(row => ({ ...row, official: true })),
  ...[...modular, ...practice].map(row => ({ ...row, official: false })),
];
export const byChassis = new Map(generations.map(g => [g.code, g]));
export const byEngine = new Map(engines.map(e => [e.code, e]));

export function variantId(row: Pick<Variant, "chassis" | "model" | "engine">) {
  return [row.chassis, row.model.toUpperCase(), row.engine].join("/");
}

const catalog = new Map<string, Variant>();
// The archive covers earlier decades as well. Period boundaries refer to the
// generation, not every trim. VIN decoding remains independent and unchanged.
const archiveUrl = "https://github.com/alisacorporation/bimmerarchive-open-data/tree/58b012a2a5531f9572b86bcc4b4f86b197da3323";
for (const [chassis, model, engine] of archive) {
  if (!byChassis.has(chassis) || !byEngine.has(engine)) continue;
  if (chassis === "E46" && !(/C[ID]$/i.test(model) || model === "M3")) continue;
  if (/^E6[01]$/.test(chassis) && (engine === "M54" || model === "545i")) continue;
  if (/^E6[56]$/.test(chassis) && (engine === "M54" || /^(735|745i|740d)/.test(model))) continue;
  const drive = /xDrive|\d(x[id]|[id]x)$/i.test(model) ? "Полный" : "";
  const row = { chassis, model, engine, drive, gearbox: "", market: "", url: archiveUrl };
  catalog.set(variantId(row), row);
}
export const researched: Variant[] = [...classic, ...modern, ...supplement, ...longBase];
for (const row of researched) catalog.set(variantId(row), row);
const collator = new Intl.Collator("en", { numeric: true });
export const variants = Array.from(catalog.values()).sort((a, b) =>
  collator.compare(a.chassis, b.chassis) || collator.compare(a.model, b.model) || collator.compare(a.engine, b.engine));

export function applies(item: Reference, car: Variant, year?: number) {
  return (!item.chassis.length || item.chassis.includes(car.chassis))
    && (!item.engines.length || item.engines.some(engine => matchesBmwEngine(car.engine, engine)))
    && !item.excludeEngines?.some(engine => matchesBmwEngine(car.engine, engine))
    && !item.excludeModels?.includes(car.model)
    && (!item.models || item.models.includes(car.model))
    && (!item.drive || item.drive === car.drive)
    && (!year || ((!item.since || year >= item.since) && (!item.until || year <= item.until)));
}

function words(value: string) {
  return value.toLowerCase().replaceAll("ё", "е").replace(/[^\p{L}\p{N}]+/gu, " ").trim();
}

export function matches(text: string, search: string) {
  const tokens = words(text);
  return words(search).split(" ").every(part => tokens.includes(part));
}

export function variantText(row: Variant, language: Language = "ru") {
  const g = byChassis.get(row.chassis);
  const e = byEngine.get(row.engine);
  const original = ["BMW БМВ", row.chassis, row.model, row.engine, row.market, row.gearbox, row.drive,
    g?.body, g?.series, e?.fuel];
  if (language === "ru") return original.join(" ");
  const { market, gearbox, drive } = variantDetails(row, language);
  return [...original, market, gearbox, drive, g && bodies[g.body], e && fuels[e.fuel]].join(" ");
}

function englishVolume(value: string) {
  return value.replaceAll(",", ".").replaceAll(" или ", " or ").replace(/ л$/, " L");
}

export function variantDetails(row: Variant, language: Language) {
  if (language === "ru") return row;
  return {
    ...row,
    drive: drives[row.drive] ?? row.drive,
    market: markets[row.market] ?? row.market,
    gearbox: row.gearbox.replaceAll("-ст. ", "-speed ")
      .replaceAll("АКПП", "automatic").replaceAll("МКПП", "manual").replaceAll("ДВС", "combustion engine"),
    specification: row.specification?.replaceAll("август", "August").replaceAll("см³", "cm³")
      .replaceAll("л.с.", "PS").replaceAll("Н·м", "N·m").replaceAll("база ", "wheelbase ").replaceAll(" мм", " mm"),
    volume: row.volume && englishVolume(row.volume),
  };
}

export function guideReference(language: Language) {
  if (language === "ru") return { byChassis, engines, transmissions, issues };

  return {
    byChassis: new Map(generations.map(g => [g.code, { ...g, body: bodies[g.body] ?? g.body }])),
    engines: engines.map(e => ({
      ...e,
      fuel: fuels[e.fuel] ?? e.fuel,
      layout: layouts[e.layout] ?? e.layout,
      volume: englishVolume(e.volume),
      description: engineDescriptions[e.code] ?? e.description,
    })),
    transmissions: transmissions.map(part => {
      const copy = transmissionCopy[part.id];
      if (!copy) return part;
      const [title, scope, description, check] = copy;
      return { ...part, title, scope, description, check };
    }),
    issues: issues.map(issue => {
      const copy = issueCopy[issue.id];
      if (!copy) return issue;
      const [title, scope, symptoms, description, check] = copy;
      return {
        ...issue, title, scope, symptoms, description, check,
        system: systems[issue.system] ?? issue.system,
        source: issue.source.split(" · ").map(label => sourceLabels[label] ?? label).join(" · "),
      };
    }),
  };
}

export function suggestBMW(name: string, spec: string, vin = "") {
  const decoded = lookupBMW(vin);
  const text = words(name + " " + spec).replace(/(^| )(bmw|бмв) */gu, " ").trim();
  const tokens = text.split(" ");
  const chassis = generations.find(g => tokens.includes(g.code.toLowerCase()))?.code;
  const engine = engines.find(e => tokens.includes(e.code.toLowerCase()))?.code;
  const year = Number(tokens.find(t => /^20(0[6-9]|1\d|2[0-6])$/.test(t))) || undefined;
  const exact = decoded && catalog.get(variantId({ ...decoded, model: decoded.name.slice(4) }));
  // A passport and manually edited model can disagree. Never silently
  // substitute a different engine or market variant on a conflict.
  const explicitName = words(name).replace(/^(bmw|бмв) */, "");
  const named = variants.find(v => words(v.model) === explicitName);
  if (exact && (!chassis || chassis === exact.chassis) && (!engine || engine === exact.engine)
    && (!named || words(named.model) === words(exact.model))) {
    return { selected: exact, year, search: exact.chassis };
  }
  const query = chassis ?? decoded?.chassis;
  const label = tokens.filter(t => t !== query?.toLowerCase() && t !== engine?.toLowerCase() &&
    t !== String(year) && t !== "бмв" && t !== "lci").join(" ");
  const candidates = variants.filter(v => v.chassis === query && (!engine || v.engine === engine)
    && words(v.model) === label);
  const generation = query ? byChassis.get(query) : undefined;
  const validYear = !year || !generation || (year >= generation.from && year <= (generation.to ?? 2026));
  const selected = !decoded && candidates.length === 1 && validYear ? candidates[0] : undefined;
  const search = query ?? (/\d/.test(label) && variants.some(v => matches(v.model, label)) ? label : "");
  return { selected, year, search };
}
