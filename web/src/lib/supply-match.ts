import type { PartCandidateInput, ServiceZone, Supply } from "@shared/types";

const consumables = [
  ["oil-filter", /масл(?:ян|ен)|oil\s+filter/, "Масляный фильтр"],
  ["air-filter", /воздушн|air\s+filter/, "Воздушный фильтр"],
  ["cabin-filter", /салонн|cabin\s+filter|pollen\s+filter/, "Салонный фильтр"],
  ["fuel-filter", /топливн|fuel\s+filter/, "Топливный фильтр"],
  ["transmission-fluid", /трансмисс|акпп|мкпп|\batf\b|transmission|gearbox/, "Трансмиссионная жидкость"],
  ["brake-fluid", /тормозн[а-я]*\s+жидк|brake\s+fluid|\bdot[\s-]?[345]\b/, "Тормозная жидкость"],
  ["steering-fluid", /гур|power\s+steering/, "Жидкость ГУР"],
  ["oil", /масл|\boil\b/, "Моторное масло"],
  ["filter", /фильтр|\bfilters?\b/, "Фильтр"],
  ["spark-plug", /свеч|spark\s*plugs?/, "Свечи зажигания"],
  ["brake-pad", /колод[ко]|brake\s+pads?/, "Тормозные колодки"],
  ["brake-disc", /диск|\b(?:discs?|rotors?)\b/, "Тормозные диски"],
  ["coolant", /антифриз|охлаждающ|coolant|antifreeze/, "Антифриз"],
  ["wiper", /щет[ко]|дворник|wiper/, "Щётки стеклоочистителя"],
  ["battery", /акб|аккумулятор|batter(?:y|ies)/, "Аккумулятор"],
  ["belt", /ремен|ремн|\bbelts?\b/, "Ремень"],
  ["bulb", /ламп|bulbs?/, "Лампы"],
  ["washer-fluid", /омыва|незамерзай|washer\s+fluid/, "Жидкость омывателя"],
] as const;

function normalize(value: string): string {
  return value.toLowerCase().replaceAll("ё", "е");
}

function consumableType(value: string) {
  return consumables.find(([, pattern]) => pattern.test(value))?.[0];
}

function workConsumables(title: string) {
  const types = new Set(normalize(title).split(/[,;+/&]|\s+(?:и|с|and|with)\s+/u).map(consumableType));
  return consumables.filter(([type]) => types.has(type));
}

function matchesType(requested: string, actual: string): boolean {
  return requested === actual || (requested === "filter" && actual.endsWith("-filter"));
}

export function missingConsumablesForWork(title: string, available: readonly Supply[]) {
  const stocked = available.flatMap(supply => {
    const type = consumableType(normalize(supply.name));
    return supply.quantity > 0 && type ? [type] : [];
  });
  const requested = workConsumables(title);
  if (requested.length === 0) {
    return matchSuppliesForWork(title, available).length ? [] : [{ type: "work", name: title }];
  }
  return requested.flatMap(([type, , name]) =>
    stocked.some(actual => matchesType(type, actual)) ? [] : [{ type, name }]);
}

function words(value: string) {
  return value.match(/[a-zа-я]{4,}/gu) ?? [];
}

export function matchSuppliesForWork(title: string, available: readonly Supply[]): Supply[] {
  const subject = normalize(title);
  const types = workConsumables(title);
  const tokens = new Set(words(subject));
  return available.filter((supply) => {
    if (supply.quantity <= 0) return false;
    const name = normalize(supply.name);
    const supplyType = consumableType(name);
    if (types.length && supplyType) {
      return types.some(([type]) => matchesType(type, supplyType));
    }
    return words(name).some((word) => tokens.has(word));
  });
}

export function inferZoneFromWork(title: string, fallback: ServiceZone = "engine"): ServiceZone {
  const value = normalize(title);
  if (/шин|колес|(?:лит|колесн)[а-я]*\s+диск|\b(?:tyres?|tires?|wheels?|rims?)\b/.test(value)) return "wheels";
  if (/тормоз|колод[ко]|диск|суппорт|\b(?:brakes?|rotors?|calipers?)\b/.test(value)) return "brakes";
  if (/коробк|кпп|трансмисс|сцеплен|transmission|gearbox|clutch|\batf\b/.test(value)) return "transmission";
  if (/акб|аккумулятор|ламп|генератор|стартер|электр|batter(?:y|ies)|bulb|alternator|starter/.test(value)) return "electrical";
  if (/кузов|дворник|стекл|омыва|щет[ко]|салон|wiper|washer|\bbody\b|cabin/.test(value)) return "body";
  if (/передн|\bfront\b/.test(value)) return "front";
  if (/задн|\brear\b/.test(value)) return "rear";
  return fallback;
}

export function supplyPart(name: string) {
  const match = /(?:^|\s)(?:артикул|sku)\s*:\s*([^,;\n]+)/i.exec(name);
  if (!match) return { name, sku: "" };
  return { name: name.replace(match[0], "").trim() || name, sku: match[1]?.trim() ?? "" };
}

export function supplyNameWithSku(name: string, sku?: string) {
  const label = sku ? `${supplyPart(name).name} SKU: ${sku}` : name;
  return label.length <= 120 ? label : null;
}

export function buildPlanCandidateFromSupply(name: string, zone: ServiceZone): PartCandidateInput {
  const part = supplyPart(name);
  if (part.sku && part.sku.length <= 80) return { ...part, zone, manufacturer: "" };
  const tokens = name.match(/[a-z0-9]+(?:[-._][a-z0-9]+)*/gi) ?? [];
  const sku = tokens.find((token) =>
    token.length >= 4 && token.length <= 80 && /\d/.test(token) &&
    !/^\d+w-?\d+$|^\d+(?:[.,]\d+)?(?:ml|l|kg|g|ah|v|w)$/i.test(token) &&
    (/[a-z]/i.test(token) || /^\d{5,}$/.test(token) || /^\d{3,}[-.]\d{3,}/.test(token)),
  );
  return { name: Array.from(name.trim()).slice(0, 120).join("").trimEnd() || "Расходник",
    zone, sku: sku ?? "Уточнить артикул", manufacturer: "" };
}
