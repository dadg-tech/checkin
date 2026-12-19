const settingsKey = "checkin.region.v1";
export const regions = ["auto", "en-US", "en-GB", "ru-RU", "de-DE", "fr-FR", "en-CA", "en-AU"] as const;
export type RegionalPreferences = {
  region: typeof regions[number];
  distance: "km" | "mi";
  volume: "l" | "us" | "uk";
  economy: "l100" | "mpg-us" | "mpg-uk" | "km-l";
};

export function readRegional(read: () => string | null): RegionalPreferences {
  let data: Partial<RegionalPreferences> = {};
  try {
    data = JSON.parse(read() ?? "{}") ?? {};
  } catch {
    // Storage may be blocked or contain an older schema.
  }
  return {
    region: data.region && regions.includes(data.region) ? data.region : "auto",
    distance: data.distance === "mi" ? "mi" : "km",
    volume: data.volume === "us" || data.volume === "uk" ? data.volume : "l",
    economy: data.economy === "mpg-us" || data.economy === "mpg-uk" || data.economy === "km-l" ? data.economy : "l100",
  };
}

export const regional = readRegional(() => localStorage.getItem(settingsKey));

export function regionalLocale(language: string, region = regional.region): string {
  return region === "auto" ? (language === "en" ? "en-GB" : "ru-RU") : region;
}

export function saveRegional(next: RegionalPreferences) {
  localStorage.setItem(settingsKey, JSON.stringify(next));
  window.location.reload();
}

export const kmPerMile = 1.609344;
export const litersPerUnit = { l: 1, us: 3.785411784, uk: 4.54609 };
export const distanceFactor = regional.distance === "mi" ? kmPerMile : 1;
export const volumeFactor = litersPerUnit[regional.volume];

export function consumptionValue(l100: number, unit = regional.economy): number | null {
  if (!Number.isFinite(l100) || l100 < 0) return null;
  if (unit === "l100") return l100;
  if (!l100) return null;
  const kmPerLiter = 100 / l100;
  if (unit === "km-l") return kmPerLiter;
  return kmPerLiter * litersPerUnit[unit === "mpg-us" ? "us" : "uk"] / kmPerMile;
}

export type Reading = "mi" | "km" | "l" | "us" | "uk";

// Apply these separators only at the UI boundary. Stored draft values and pump
// quantities use canonical decimal points regardless of the selected region.
export function readingFormat(locale: string) {
  const parts = new Intl.NumberFormat(locale).formatToParts(12345.6);
  const decimal = parts.find(part => part.type === "decimal")?.value ?? ".";
  const group = parts.find(part => part.type === "group")?.value.trim();

  function normalize(raw: string, unit: Reading) {
    const text = raw.trim().replace(/[\u00a0\u202f]/g, " ");
    if (!text) return "";
    // On space-grouping keyboards a dot is an unambiguous alternative decimal.
    const separator = !group && !text.includes(decimal) ? "." : decimal;
    const pieces = text.split(separator);
    if (pieces.length > 2) return "invalid";
    const [whole = "", fraction] = pieces;
    const delimiter = whole.includes(" ") ? " " : group;
    const groups = delimiter ? whole.split(delimiter) : [whole];
    if (groups.length > 1 && (!/^[1-9]\d{0,2}$/.test(groups[0]!) ||
        groups.slice(1).some(part => !/^\d{3}$/.test(part)))) return "invalid";
    const digits = groups.join("");
    if (!/^\d{1,10}$/.test(digits)) return "invalid";
    if (fraction === undefined) return digits;
    if (unit === "km" || !/^\d+$/.test(fraction) || fraction.length > (unit === "l" ? 3 : 4)) return "invalid";
    return digits + "." + fraction;
  }
  return { decimal, normalize };
}

// Drafts and imports always contain whole kilometers and thousandths of a liter.
export function toMetric(raw: string, unit: Reading): string {
  if (unit === "km" || unit === "l" || raw === "") return raw;
  const normalized = raw.trim().replace(/[\s\u00A0\u202F]+/g, "").replace(",", ".");
  if (!/^\d{1,10}(?:\.\d{0,4})?$/.test(normalized)) return "invalid";
  const number = Number(normalized);
  return unit === "mi" ? String(Math.round(number * kmPerMile)) : String(Math.round(number * litersPerUnit[unit] * 1000) / 1000);
}

export function fromMetric(metric: string, unit: Reading): string {
  if (unit === "km" || unit === "l" || !metric) return metric;
  const n = Number(metric.replace(/\s+/g, "").replace(",", "."));
  if (!Number.isFinite(n)) return "";
  return String(unit === "mi" ? Math.round(n / kmPerMile * 10) / 10 : Math.round(n / litersPerUnit[unit] * 10000) / 10000);
}
