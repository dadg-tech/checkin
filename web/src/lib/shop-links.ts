import type { ServiceZone, TireSeason } from "@shared/types";
import { zoneIds } from "./service-map.ts";

export const AUTODOC_VIN_CATALOG_URL = "https://www.autodoc.ru/catalogs/original";

const vin = /[a-hj-npr-z0-9]{17}/i;
const malformedEscape = /%(?![\da-f]{2})/i;
const lineBreak = /[\r\n]|%0[ad]/i;

export function containsVin(input: string): boolean {
  return hasUnsafeEncoding(input, false);
}

function hasUnsafeEncoding(input: string, isUrl: boolean): boolean {
  let value = input;
  for (let pass = 0; pass <= 3; pass++) {
    if (malformedEscape.test(value) || (isUrl && lineBreak.test(value)) || vin.test(value.replace(/[\s-]/g, ""))) return true;
    if (!value.includes("%") || pass === 3) break;
    value = value.replace(/%([\da-f]{2})/gi, (_, hex: string) => String.fromCharCode(Number.parseInt(hex, 16)));
  }
  return false;
}

export function buildAutodocPartUrl({ sku, brand }: { sku: string; brand?: string }): string | undefined {
  const article = sku.trim();
  const maker = brand?.trim();
  if (!article || containsVin(article)) return undefined;
  const url = new URL("https://www.autodoc.ru/price");
  url.searchParams.set("article", article);
  if (maker && !containsVin(maker)) url.searchParams.set("brand", maker);
  return url.href;
}

export interface ParsedTireSize {
  width: number;
  height: number;
  diameter: number;
  axle?: "front" | "rear";
  label: string;
}

const tireSizePattern = /(?<!\d)(\d{3})(?:\s*\/\s*|\s+)(\d{2})(?:\s*z?[rр]\s*|\s+)(\d{2})(?!\d)/gi;

export function stripTireSizes(value: string): string {
  return value.replace(tireSizePattern, "").replace(/\s+/g, " ").trim();
}

export function parseTireSizes(rawSize: string): ParsedTireSize[] {
  const sizes: ParsedTireSize[] = [];
  function readAxle(text: string) {
    if (/перед[а-яё]*|\bfront\b/i.test(text)) return "front";
    if (/зад[а-яё]*|\brear\b/i.test(text)) return "rear";
  }

  const matches = [...rawSize.matchAll(tireSizePattern)];
  const separator = /[/,+;]/;
  const firstMatch = matches[0];
  const lastMatch = matches.at(-1);
  const suffixLabels = firstMatch && lastMatch && !readAxle(rawSize.slice(0, firstMatch.index))
    && !!readAxle(rawSize.slice(lastMatch.index + lastMatch[0].length));
  for (const [index, match] of matches.entries()) {
    const width = Number(match[1]);
    const height = Number(match[2]);
    const diameter = Number(match[3]);
    if (width === 0 || height === 0 || diameter === 0) continue;
    const previous = matches[index - 1];
    const prefix = rawSize.slice(previous ? previous.index + previous[0].length : 0, match.index);
    const suffix = rawSize.slice(match.index + match[0].length, matches[index + 1]?.index);
    const leading = !previous || separator.test(prefix) || !suffixLabels
      ? readAxle(prefix.split(separator).at(-1) ?? "") : undefined;
    const trailing = !matches[index + 1] || separator.test(suffix) || suffixLabels
      ? readAxle(suffix.split(separator)[0] ?? "") : undefined;
    const axle = leading ?? trailing;
    sizes.push({ width, height, diameter, ...(axle && { axle }), label: `${width}/${height} R${diameter}` });
  }
  const [first, second] = sizes;
  if (sizes.length === 2 && first && second) {
    first.axle ??= second.axle === "front" ? "rear" : "front";
    second.axle ??= first.axle === "front" ? "rear" : "front";
  }
  return sizes;
}

export function parseShopUrl(value: string): URL | undefined {
  if (!/^https:\/\/[^/]/i.test(value) || /[\s\\]/.test(value) || hasUnsafeEncoding(value, true)) return undefined;
  try {
    const url = new URL(value);
    return url.hostname && !url.username && !url.password && url.port !== "0" ? url : undefined;
  } catch {
    return undefined;
  }
}

function wrapCpa(target: string, template?: string): string {
  const token = "{url}";
  if (!template || template.split(token).length !== 2) return target;
  const authority = /^https:\/\/[^/?#]+/i.exec(template)?.[0];
  if (!authority || authority.includes(token)) return target;
  const url = parseShopUrl(template.replace(token, encodeURIComponent(target)));
  return url?.href ?? target;
}

export function buildKolesaDaromTireUrl(size: ParsedTireSize, season: TireSeason, cpaTemplate?: string): string {
  const url = new URL("https://www.kolesa-darom.ru/catalog/avto/shiny/");
  url.search = new URLSearchParams({
    width: String(size.width), height: String(size.height), diameter: String(size.diameter), season,
  }).toString();
  return wrapCpa(url.href, cpaTemplate);
}

export function buildKolesaDaromServiceUrl(cpaTemplate?: string): string {
  return wrapCpa("https://www.kolesa-darom.ru/service/shinomontazh/", cpaTemplate);
}

export type PartsTab = "parts" | "tires";

export function parsePartsStartParam(start: string | null) {
  const match = /^c([1-9]\d*)-(parts|tires)(?:-([a-z]+)|-s([1-9]\d*))?$/.exec(start ?? "");
  if (!match) return undefined;
  const carId = Number(match[1]);
  const zone = zoneIds.find(value => value === match[3]);
  const supplyId = Number(match[4]);
  if (!Number.isSafeInteger(carId) || (match[3] && !zone)) return undefined;
  if (match[4] && (match[2] !== "parts" || !Number.isSafeInteger(supplyId))) return undefined;
  return { carId, tab: match[2] as PartsTab, zone, ...(match[4] && { supplyId }) };
}

export function buildPartsAppHref({ carId, tab, zone, supplyId }: {
  carId?: number; tab?: PartsTab; zone?: ServiceZone; supplyId?: number;
}, partsAppUrl?: string): string {
  const local = new URL("https://checkin.invalid/parts/");
  const configured = partsAppUrl ? parseShopUrl(partsAppUrl) : undefined;
  const url = configured ?? local;
  const validCar = carId !== undefined && Number.isSafeInteger(carId) && carId > 0;
  const restock = validCar && !zone && tab !== "tires" && supplyId !== undefined && Number.isSafeInteger(supplyId) && supplyId > 0;
  url.searchParams.delete("supply");
  if (configured?.hostname === "t.me") {
    for (const key of ["car", "tab", "zone"]) url.searchParams.delete(key);
    const focus = zone ? `-${zone}` : restock ? `-s${supplyId}` : "";
    if (validCar) url.searchParams.set("startapp", `c${carId}-${tab ?? "parts"}${focus}`);
    return url.href;
  }
  if (validCar) url.searchParams.set("car", String(carId));
  if (tab) url.searchParams.set("tab", tab);
  if (zone) url.searchParams.set("zone", zone);
  if (restock) {
    url.searchParams.delete("zone");
    url.searchParams.set("supply", String(supplyId));
  }
  return configured ? url.href : url.pathname + url.search;
}
