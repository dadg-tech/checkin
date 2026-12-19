import type { RadarCarInput, RadarFamilyId, RadarTrait } from "@shared/radar/schema.ts";

function normalize(value: string): string {
  return value
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/ё/g, "е")
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
}

interface TextBag {
  tokens: string[];
  padded: string;
}

function textBag(value: string): TextBag {
  const normalized = normalize(value);
  const tokens = normalized ? normalized.split(" ") : [];
  return { tokens, padded: normalized ? ` ${normalized} ` : " " };
}

function hasTerm(bag: TextBag, term: string): boolean {
  const parts = normalize(term).split(" ").filter(Boolean);
  if (!parts.length) return false;
  const phrase = parts.join(" ");
  if (bag.padded.includes(` ${phrase} `)) return true;
  return parts.length > 1 && bag.tokens.includes(parts.join(""));
}

export function matchesRadarTerm(text: string, term: string): boolean {
  return hasTerm(textBag(text), term);
}

function hasAnyTerm(bag: TextBag, terms: readonly string[]): boolean {
  return terms.some((term) => hasTerm(bag, term));
}

function hasPrefix(bag: TextBag, prefix: string): boolean {
  const needle = normalize(prefix);
  return needle.length > 0 && bag.tokens.some((token) => token.startsWith(needle));
}

const BMW_WMI = new Set(["WBA", "WBS", "WBY", "WBX", "5UX", "5YM", "4US", "X4X"]);
const VAG_WMI = new Set(["WVW", "WAU", "TMB", "WP1", "XW8"]);
const MERCEDES_WMI = new Set(["WDB", "WDD", "WDC", "W1K", "W1N", "4JG"]);
const TOYOTA_WMI = new Set(["JTD", "JTE", "JTH", "JTJ", "JTM", "JT1", "SB1", "XW7"]);
const NISSAN_WMI = new Set(["JN1", "JN8", "SJN", "Z8N"]);

const BMW_TOKEN = /^(?:e(?:3\d|4\d|5\d|6\d|7\d|8\d|9[0-3])|f(?:0[1-9]|[1-8]\d|9[0-8])|g(?:0[1-9]|[1-7]\d|8[0-7])|u(?:0[6-9]|1[01]))$/;
const BMW_ENGINE = /^(?:b38|b48|b58|n20|n47|n52|n54|n55|n57|n63|m54|m57|s55|s58|s65)$/;

const VAG_BRANDS = [
  "vw", "volkswagen", "фольксваген", "audi", "ауди", "skoda", "шкода", "seat", "сеат",
  "porsche", "порше",
];
const VAG_MODELS = [
  "tiguan", "touareg", "passat", "golf", "octavia", "kodiaq", "superb", "macan", "cayenne",
  "q5", "q7", "a4", "a6",
];
const VAG_CODES = ["ea888", "ea211", "ea839", "dq200", "dq250", "dq381", "dq500", "dl501"];

const MERCEDES_BRANDS = ["mercedes", "mercedes benz", "мерседес", "mb"];
const MERCEDES_MODELS = ["glc", "gle", "gls", "cls"];
const MERCEDES_CODES = [
  "w204", "w205", "w206", "w212", "w213", "w222", "x253", "w166", "v167",
  "m274", "m264", "m276", "om654", "om642",
];

const TOYOTA_BRANDS = ["toyota", "тойота", "lexus", "лексус"];
const TOYOTA_MODELS = [
  "camry", "камри", "rav4", "rav 4", "рав4", "рав 4", "highlander", "prado", "прадо",
  "land cruiser", "landcruiser", "крузак", "rx300", "rx 300", "rx350", "rx 350",
  "nx200", "nx 200", "es250", "es 250", "gx460", "gx 460", "lx570", "lx 570",
];

const NISSAN_BRANDS = ["nissan", "ниссан", "infiniti", "инфинити"];
const NISSAN_MODELS = [
  "x trail", "xtrail", "qashqai", "кашкай", "murano", "мурано", "teana", "тиана",
  "pathfinder", "patrol", "qx50", "qx60", "qx70", "qx80", "fx35", "fx37",
  "t31", "t32", "j10", "j11", "j32", "l33", "z51", "z52", "r52", "y62",
];

const CHINA_MODELS = [
  "geely", "джили", "monjaro", "монджаро", "tugella", "тугелла", "coolray", "кулрей",
  "preface", "lixiang", "li auto", "li xiang", "лисян", "tank", "танк", "exeed", "эксид",
  "chery", "чери", "omoda", "омода", "tiggo", "voyah", "воя",
];
const CHINA_LI_MODELS = ["l7", "l8", "l9"];
const CHINA_EXEED_MODELS = ["txl", "vx", "rx"];

const EURO_JAPAN_MODELS = [
  "volvo", "вольво", "xc40", "xc60", "xc90", "mazda", "мазда", "cx 5", "cx5", "cx 9", "cx9",
  "land rover", "range rover", "ленд ровер", "рендж ровер", "evoque", "velar",
  "subaru", "субару", "forester", "outback", "honda", "хонда", "cr v", "crv",
  "acura", "акура", "genesis", "дженезис", "gv70", "gv80",
];

const BMW_BRANDS = ["bmw", "бмв", "mini"];
const CHINA_BRANDS = [
  "geely", "джили", "lixiang", "li auto", "li xiang", "лисян", "tank", "танк", "exeed", "эксид",
  "chery", "чери", "cheryexeed", "чериэксид", "omoda", "омода", "voyah", "воя",
];
const EURO_JAPAN_BRANDS = [
  "volvo", "вольво", "mazda", "мазда", "land rover", "range rover", "ленд ровер", "рендж ровер",
  "subaru", "субару", "honda", "хонда", "acura", "акура", "genesis", "дженезис",
];

const EXPLICIT_BRANDS: readonly (readonly [readonly string[], RadarFamilyId])[] = [
  [BMW_BRANDS, "bmw"],
  [VAG_BRANDS, "vag"],
  [MERCEDES_BRANDS, "mercedes"],
  [TOYOTA_BRANDS, "toyota"],
  [NISSAN_BRANDS, "nissan"],
  [CHINA_BRANDS, "china"],
  [EURO_JAPAN_BRANDS, "euro-japan"],
];

export function detectRadarFamily(
  car: Pick<RadarCarInput, "name" | "spec" | "vin" | "bodyCode">,
): RadarFamilyId | null {
  const vin = car.vin?.trim().toUpperCase() ?? "";
  const wmi = vin.length >= 3 ? vin.slice(0, 3) : "";
  if (BMW_WMI.has(wmi)) return "bmw";
  if (VAG_WMI.has(wmi)) return "vag";
  if (MERCEDES_WMI.has(wmi)) return "mercedes";
  if (TOYOTA_WMI.has(wmi)) return "toyota";
  if (NISSAN_WMI.has(wmi)) return "nissan";

  const bag = textBag([car.name, car.spec, car.bodyCode].filter(Boolean).join(" "));

  // Explicit make names always win over ambiguous chassis/model tokens
  // (e.g. Genesis G80, Toyota Q5) across every family.
  for (const [brands, family] of EXPLICIT_BRANDS) {
    if (hasAnyTerm(bag, brands)) return family;
  }

  if (bag.tokens.some((token) => BMW_TOKEN.test(token) || BMW_ENGINE.test(token))) return "bmw";

  if (hasAnyTerm(bag, VAG_MODELS) || hasAnyTerm(bag, VAG_CODES)) return "vag";

  if (hasAnyTerm(bag, MERCEDES_MODELS) || hasAnyTerm(bag, MERCEDES_CODES) ||
      bag.tokens.some((token) => /^(?:gle|gls)\d{2,3}s?$/.test(token))) {
    return "mercedes";
  }

  if (hasAnyTerm(bag, TOYOTA_MODELS)) return "toyota";

  if (hasAnyTerm(bag, NISSAN_MODELS)) return "nissan";

  const hasLiContext = hasAnyTerm(bag, ["li", "li auto", "lixiang", "лисян"]);
  if (hasAnyTerm(bag, CHINA_MODELS) ||
    (hasLiContext && hasAnyTerm(bag, CHINA_LI_MODELS)) ||
    (hasAnyTerm(bag, ["exeed", "эксид"]) && hasAnyTerm(bag, CHINA_EXEED_MODELS))) return "china";

  if (hasAnyTerm(bag, EURO_JAPAN_MODELS)) return "euro-japan";

  return null;
}

export function extractCarTraits(car: Pick<RadarCarInput, "name" | "spec">): Set<RadarTrait> {
  const raw = `${car.name} ${car.spec}`.toLowerCase().replaceAll("ё", "е");
  const normalized = normalize(raw);
  const tokens = normalized ? normalized.split(" ") : [];
  const padded = normalized ? ` ${normalized} ` : " ";
  const bag: TextBag = { tokens, padded };
  const traits = new Set<RadarTrait>();

  const hasRaw = (re: RegExp) => re.test(raw);

  const turbo = hasAnyTerm(bag, ["turbo", "турбо", "tsi", "tfsi", "tgi", "ecoboost", "kompressor", "biturbo"]) ||
    hasRaw(/(?<![\p{L}\p{N}])(?:1[.,]5|2[.,]0|3[.,]0)\s*t(?![\p{L}\p{N}])/u);
  if (turbo) traits.add("turbo");

  const diesel = hasAnyTerm(bag, ["diesel", "дизель", "tdi", "cdi", "d4d", "crdi"]) ||
    hasRaw(/(?<![\p{L}\p{N}])\d{3}d(?![\p{L}\p{N}])/u);
  if (diesel) traits.add("diesel");

  const withoutEcvt = padded.replace(/\be\s+cvt\b/gu, " ");
  const cvtBag: TextBag = { tokens: withoutEcvt.trim() ? withoutEcvt.trim().split(" ") : [], padded: withoutEcvt };
  if (hasAnyTerm(cvtBag, ["cvt", "вариатор", "lineartronic", "multitronic"])) traits.add("cvt");

  if (hasAnyTerm(bag, ["dsg", "dct", "s tronic", "stronic", "pdk", "робот"])) traits.add("dct");

  if (hasAnyTerm(bag, ["акпп", "8at", "6at", "9at", "7g", "9g", "zf8", "aisin", "автомат"])) traits.add("at");

  const explicitFwd = hasAnyTerm(bag, ["fwd", "2wd", "передний", "переднеприводный"]) ||
    tokens.some((token) => token === "fwd" || token === "2wd" || token.startsWith("переднепривод"));
  if (!explicitFwd &&
    hasAnyTerm(bag, ["awd", "4wd", "4x4", "xdrive", "quattro", "4matic", "4motion", "полный"])) {
    traits.add("awd");
  }

  if (hasAnyTerm(bag, ["hybrid", "phev", "erev", "rev", "e cvt", "e-cvt"]) ||
    hasPrefix(bag, "гибрид")) traits.add("hybrid");

  if (hasAnyTerm(bag, ["airmatic", "air"]) || hasPrefix(bag, "пневм")) traits.add("air_suspension");

  if (hasAnyTerm(bag, ["tsi", "tfsi", "gdi", "fsi", "skyactiv", "direct"])) traits.add("direct_injection");

  return traits;
}
