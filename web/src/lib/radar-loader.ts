import type { RadarFamilyId, RadarManifestEntry, RadarPack } from "@shared/radar/schema.ts";
// Provided by the build-time radar manifest plugin. Keep the import lazy in
// spirit: only this small module touches the virtual manifest.
import { radarManifest } from "virtual:radar-manifest";

const MAX_FAMILY_PACKS = 2;

const familyCache = new Map<RadarFamilyId, RadarPack>();
let universalCache: RadarPack | undefined;
const inFlight = new Map<string, Promise<RadarPack | undefined>>();

function validPack(value: unknown): value is RadarPack {
  if (!value || typeof value !== "object") return false;
  const pack = value as Partial<RadarPack>;
  return pack.v === 1 && Array.isArray(pack.cards);
}

function readCached(family: RadarFamilyId): RadarPack | undefined {
  if (family === "universal") return universalCache;
  const pack = familyCache.get(family);
  if (!pack) return undefined;
  familyCache.delete(family);
  familyCache.set(family, pack);
  return pack;
}

function writeCached(family: RadarFamilyId, pack: RadarPack) {
  if (family === "universal") {
    universalCache = pack;
    return;
  }
  familyCache.delete(family);
  familyCache.set(family, pack);
  while (familyCache.size > MAX_FAMILY_PACKS) {
    const oldest = familyCache.keys().next().value;
    if (oldest === undefined) break;
    familyCache.delete(oldest);
  }
}

function fetchPack(
  family: RadarFamilyId,
  entry: RadarManifestEntry | undefined,
): Promise<RadarPack | undefined> {
  const cached = readCached(family);
  if (cached) return Promise.resolve(cached);
  if (!entry?.url) return Promise.resolve(undefined);

  const key = `${family}:${entry.hash || entry.url}`;
  const pending = inFlight.get(key);
  if (pending) return pending;

  const request = (async (): Promise<RadarPack | undefined> => {
    try {
      const response = await fetch(entry.url);
      if (response.ok === false) return undefined;
      const data: unknown = await response.json();
      if (!validPack(data)) return undefined;
      const pack: RadarPack = data.family === family ? data : { ...data, family };
      writeCached(family, pack);
      return pack;
    } catch {
      return undefined;
    }
  })().finally(() => {
    inFlight.delete(key);
  });

  inFlight.set(key, request);
  return request;
}

export async function loadRadarPacks(
  family: RadarFamilyId | null,
): Promise<{ primary?: RadarPack; universal?: RadarPack }> {
  const manifestPacks = radarManifest?.packs;
  const primaryEntry = family && family !== "universal" ? manifestPacks?.[family] : undefined;
  const universalEntry = manifestPacks?.universal;

  const [primaryResult, universalResult] = await Promise.allSettled([
    family ? fetchPack(family, primaryEntry) : Promise.resolve(undefined),
    family === "universal" ? Promise.resolve(undefined) : fetchPack("universal", universalEntry),
  ]);
  const primary = primaryResult.status === "fulfilled" ? primaryResult.value : undefined;
  const universal = universalResult.status === "fulfilled" ? universalResult.value : undefined;

  const result: { primary?: RadarPack; universal?: RadarPack } = {};
  if (primary) result.primary = primary;
  if (universal) result.universal = universal;
  return result;
}
