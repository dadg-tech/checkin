import type { RecallCampaign } from "../../../shared/recalls/schema.ts";
import type { RadarCarInput } from "@shared/radar/schema.ts";
import type { lookupBMW } from "./bmw-catalog.ts";
import { bmwEngineFamily, matchesBmwEngine } from "./bmw-engine-code.ts";
import { detectRadarFamily, matchesRadarTerm } from "./radar-router.ts";
import type { Language } from "./i18n.ts";

type CatalogModule = { default: unknown };
const catalogLoaders = {
  bmw: [
    () => import("../../../shared/recalls/bmw.json", { with: { type: "json" } }),
    () => import("../../../shared/bmw/issues.json", { with: { type: "json" } }),
  ],
  geely: [() => import("../../../shared/recalls/geely.json", { with: { type: "json" } })],
  chery: [() => import("../../../shared/recalls/chery.json", { with: { type: "json" } })],
  exeed: [() => import("../../../shared/recalls/exeed.json", { with: { type: "json" } })],
  tank: [() => import("../../../shared/recalls/tank.json", { with: { type: "json" } })],
  lixiang: [() => import("../../../shared/recalls/lixiang.json", { with: { type: "json" } })],
  vag: [() => import("../../../shared/recalls/vag.json", { with: { type: "json" } })],
  mercedes: [() => import("../../../shared/recalls/mercedes.json", { with: { type: "json" } })],
  toyota: [() => import("../../../shared/recalls/toyota.json", { with: { type: "json" } })],
} satisfies Record<string, Array<() => Promise<CatalogModule>>>;

type Catalog = keyof typeof catalogLoaders;
type RecallCar = Pick<RadarCarInput, "name" | "spec" | "bodyCode" | "vin"> & {
  engine?: string;
  productionDate?: string;
};
const chinaBrands: [Catalog, string[]][] = [
  ["exeed", ["exeed", "эксид", "чериэксид", "cheryexeed"]],
  ["chery", ["chery", "чери", "omoda", "омода"]],
  ["geely", ["geely", "джили"]],
  ["tank", ["tank", "танк"]],
  ["lixiang", ["lixiang", "li xiang", "li auto", "лисян"]],
];

export function recallCatalog(car: RecallCar, bmw = true): Catalog | undefined {
  const family = detectRadarFamily(car);
  if (family === "bmw") return bmw ? family : undefined;
  if (family === "vag" || family === "mercedes" || family === "toyota") return family;
  if (family !== "china") return;
  const text = `${car.name} ${car.spec ?? ""}`;
  return chinaBrands.find(([, aliases]) => aliases.some((alias) => matchesRadarTerm(text, alias)))?.[0];
}

export async function loadRecallCatalog(catalog: Catalog, language: Language = "ru"): Promise<RecallCampaign[]> {
  const [modules, translations] = await Promise.all([
    Promise.all(catalogLoaders[catalog].map((load) => load())),
    language === "en" ? import("./locales/recalls.en.json", { with: { type: "json" } }) : undefined,
  ]);
  const campaigns = modules.flatMap((module) => module.default as RecallCampaign[]);
  if (!translations) return campaigns;
  const english: Record<string, Pick<RecallCampaign, "title" | "scope" | "check"> & Partial<Pick<RecallCampaign, "campaignCode" | "source">>> = translations.default;
  return campaigns.map(campaign => ({ ...campaign, ...english[`R5Parts.${campaign.id}`] }));
}

export function matchRecallCampaigns(campaigns: readonly RecallCampaign[], car: RecallCar, decoded?: ReturnType<typeof lookupBMW>) {
  if (!campaigns.length) return [];
  const family = detectRadarFamily(car);
  const isBmw = family === "bmw";
  const text = [car.name, car.spec, car.bodyCode].filter(Boolean).join(" ");
  const chassis = car.bodyCode?.trim() || text.match(/\b[EFGU]\d{2}\b/i)?.[0] || decoded?.chassis;
  const bmwTrim = /\b(?:\d{3}(?:[ide]x?|li|ld)?|[XZM][1-8])\b/i;
  const modelText = decoded && !bmwTrim.test(text) ? `${text} ${decoded.name}` : text;
  const model = family === "mercedes"
    ? modelText.replace(/\b(GLE|GLS)\s*(\d{2,3})(?:\s*(S))?\b/gi, (_, series, trim, suffix) =>
      [series, trim, suffix].filter(Boolean).join(" "))
    : modelText;
  const years = new Set(text.match(/\b(?:19|20)\d{2}\b/g));
  const profileYear = years.size === 1 ? Number([...years][0]) : undefined;
  const explicitModelYear = text.match(/\bMY\s*((?:19|20)\d{2})\b/i)?.[1];
  const productionDate = car.productionDate?.trim().match(/^(?:19|20)\d{2}(?:-\d{2}(?:-\d{2})?)?$/)?.[0];
  const productionYear = productionDate ? Number(productionDate.slice(0, 4)) : undefined;
  const matchesAny = (terms?: readonly string[], value = model) =>
    terms?.some((term) => matchesRadarTerm(value, term)) ?? false;

  const textEngine = isBmw
    ? text.split(/[^a-z0-9]+/i).find((token) => bmwEngineFamily(token) || /^XB1G$/i.test(token))
    : undefined;
  const engine = car.engine?.trim() || textEngine || decoded?.engine;
  const matchesEngine = (terms?: readonly string[]) => terms?.some((term) => engine
    ? matchesRadarTerm(engine, term) || (isBmw && matchesBmwEngine(engine, term))
    : matchesRadarTerm(text, term)) ?? false;

  return campaigns.filter((campaign) => {
    const ranges = campaign.modelRanges ?? [campaign];
    const matchesRange = ranges.some((range) => {
      if (range.models?.length && !matchesAny(range.models)) return false;
      const since = range.since ?? campaign.since ?? 0;
      const until = range.until ?? campaign.until ?? Infinity;

      let year = campaign.market === "US"
        ? (explicitModelYear ? Number(explicitModelYear) : profileYear)
        : productionYear ?? profileYear;
      const productionSince = range.productionSince ?? campaign.productionSince;
      const productionUntil = range.productionUntil ?? campaign.productionUntil;
      if (productionSince || productionUntil) {
        const date = productionDate ?? (!explicitModelYear && profileYear !== undefined &&
          (profileYear < since || profileYear > until) ? String(profileYear) : undefined);
        if (date && ((productionSince && date < productionSince.slice(0, date.length)) ||
          (productionUntil && date > productionUntil.slice(0, date.length)))) return false;
        // The profile's plain year may describe the build. A known production
        // date (or a year matching the production window) covers that case.
        if (!explicitModelYear && date && Number(date.slice(0, 4)) === profileYear) year = undefined;
      }
      return year === undefined || (since <= year && year <= until);
    });
    return matchesRange &&
      (!campaign.chassis.length || matchesAny(campaign.chassis, isBmw ? chassis ?? text : text)) &&
      (!campaign.engines.length || matchesEngine(campaign.engines)) &&
      !matchesAny(campaign.excludeModels) &&
      !matchesEngine(campaign.excludeEngines) &&
      (!campaign.drive || matchesAny([campaign.drive, "xDrive", "AWD", "4WD", "4x4"]));
  });
}

export function recallCheckId(campaign: RecallCampaign): string {
  // The two BMW EGR repair bulletins belong to the same NHTSA campaign.
  if (campaign.market === "US" && campaign.campaignCode === "21V-907") return "us-bmw-21v907";
  return campaign.id;
}

export function hasFreeRecallRepair(campaign: RecallCampaign): boolean {
  return campaign.kind === "recall" && campaign.freeAtDealer;
}
