import { z } from "zod";
import type { PartPosition } from "@shared/types";
import { formatDateRu, isValidIsoDate, todayIso } from "./date.ts";
import { matchesPart, partPositionKey } from "./parts.ts";
import { zoneIds, zoneNames } from "./service-map.ts";

export interface CatalogQuery {
  position: PartPosition;
  sku: string;
  manufacturer: string;
}

export interface PartsCatalog {
  search(query: CatalogQuery, signal: AbortSignal): Promise<unknown>;
}

// Neither the BMW guide nor a seller's quote documents part fitment.
export const partsCatalog: PartsCatalog | null = null;

// Only independently documented facts for this car, never sent to the catalog.
export interface VehicleFacts {
  document?: string;
  model?: string;
  trim?: string;
  productionDate?: string;
  options?: Record<string, boolean>;
}

const line = (max: number) => z.string().trim().min(1).max(max).regex(/^[^\p{Cc}]+$/u);
const position = z.object({
  zone: z.enum(zoneIds), name: line(120),
  side: z.enum(["left", "right"]).optional(),
  axle: z.enum(["front", "rear"]).optional(),
});
const search = z.object({ position, sku: z.string().max(80), manufacturer: z.string().max(80) });
const catalogEntry = z.strictObject({
  kind: z.enum(["original", "analog"]),
  sku: line(80),
  manufacturer: line(80),
  source: line(240),
  asOf: z.iso.date().refine(date => date <= todayIso()),
  fitment: z.strictObject({
    zone: position.shape.zone,
    name: position.shape.name,
    side: z.enum(["left", "right", "any"]),
    axle: z.enum(["front", "rear", "any"]),
    model: line(120),
    trim: line(120),
    from: z.iso.date(),
    until: z.iso.date(),
    options: z.record(z.string().regex(/^[A-Z0-9-]{1,20}$/), z.boolean()),
    // Any other requirement still needing manual verification blocks confirmation.
    checks: z.array(line(160)),
  }).refine(rule => rule.from <= rule.until),
});

export type CatalogEntry = z.infer<typeof catalogEntry>;
export interface CatalogResult extends Omit<CatalogEntry, "fitment"> {
  restrictions: string[];
  matched: string[];
  missing: string[];
  conflicts: string[];
  status: "verified" | "unverified" | "conflict";
}

function evaluate({ fitment: rule, ...part }: CatalogEntry, selected: PartPosition, car: VehicleFacts): CatalogResult {
  const restrictions: string[] = [], matched: string[] = [], conflicts: string[] = [];
  const missing = [...rule.checks];
  if (car.document?.trim()) matched.push("Документ по машине · " + car.document.trim());
  else missing.push("Документ с параметрами машины");
  function check(label: string, expected: string, matches: boolean | undefined) {
    restrictions.push(label + " · " + expected);
    if (matches === undefined) missing.push(label);
    else if (matches) matched.push(label);
    else conflicts.push(label);
  }
  check("Узел", zoneNames[rule.zone], selected.zone === rule.zone);
  if ((selected.zone === "front" && selected.axle === "rear") || (selected.zone === "rear" && selected.axle === "front")) {
    conflicts.push("Ось не совпадает с выбранной подвеской");
  }
  check("Позиция", rule.name, partPositionKey(selected) === partPositionKey({ ...selected, name: rule.name }));
  if (rule.side !== "any") check("Сторона", rule.side === "left" ? "левая" : "правая", selected.side && selected.side === rule.side);
  if (rule.axle !== "any") check("Ось", rule.axle === "front" ? "передняя" : "задняя", selected.axle && selected.axle === rule.axle);
  check("Модификация", rule.model, car.model ? car.model === rule.model : undefined);
  check("Комплектация", rule.trim, car.trim ? car.trim === rule.trim : undefined);
  const date = car.productionDate;
  check("Дата выпуска", formatDateRu(rule.from, 0) + " — " + formatDateRu(rule.until, 0),
    date && isValidIsoDate(date) && date <= todayIso() ? date >= rule.from && date <= rule.until : undefined);
  for (const [code, required] of Object.entries(rule.options)) {
    const installed = car.options?.[code];
    check("Опция " + code, required ? "требуется" : "исключена",
      typeof installed === "boolean" ? installed === required : undefined);
  }
  return {
    ...part, restrictions, matched, missing, conflicts,
    status: conflicts.length ? "conflict" : missing.length ? "unverified" : "verified",
  };
}

function containsVin(text: string) {
  return /[A-HJ-NPR-Z0-9]{17}/i.test(text.normalize("NFKC").replace(/[^\p{L}\d]/gu, ""));
}

function reconcileEvidence(entries: CatalogEntry[], position: PartPosition, vehicle: VehicleFacts) {
  const groups = new Map<string, CatalogEntry[]>();
  for (const entry of entries) {
    const key = JSON.stringify([entry.manufacturer, entry.sku]);
    const group = groups.get(key) ?? [];
    group.push(entry);
    groups.set(key, group);
  }
  return [...groups.values()].flatMap(records => {
    const group = records.map(entry => evaluate(entry, position, vehicle));
    if (group.length < 2) return group;
    const options = new Map<string, boolean>();
    const contradictions = new Set<string>();
    for (const { fitment } of records) {
      for (const [code, required] of Object.entries(fitment.options)) {
        if (options.has(code) && options.get(code) !== required) contradictions.add(code);
        options.set(code, required);
      }
    }
    if (contradictions.size || group.some(row => row.status === "conflict" || row.kind !== group[0]?.kind)) {
      for (const row of group) {
        if (contradictions.size) row.conflicts.push("Противоречивые требования к опциям " + [...contradictions].join(", "));
        else if (row.status !== "conflict") row.conflicts.push("Противоречивые данные каталога по этому артикулу");
        row.status = "conflict";
      }
    } else {
      // Another source can document an additional requirement for the same part.
      const missing = [...new Set(group.flatMap(row => row.missing))];
      if (!missing.length) return group;
      for (const row of group) {
        row.status = "unverified";
        row.missing = missing;
      }
    }
    return group;
  });
}

export async function searchPartsCatalog(
  catalog: PartsCatalog, query: CatalogQuery, signal: AbortSignal, vehicle: VehicleFacts = {},
): Promise<CatalogResult[]> {
  // Parse an allowlist instead of forwarding structural subtypes such as InstalledPart.
  const input = search.safeParse(query);
  if (!input.success) throw new Error("Проверьте параметры поиска.");
  const { position, sku, manufacturer } = input.data;
  if ([position.name, sku, manufacturer].some(containsVin)) throw new Error("Удалите VIN из запроса к каталогу.");
  try {
    signal.throwIfAborted();
    const response = await catalog.search({ position: { ...position }, sku, manufacturer }, signal);
    signal.throwIfAborted();
    const entries = z.array(catalogEntry).parse(response);
    return reconcileEvidence(entries.filter(entry => matchesPart(entry, sku, manufacturer)), position, vehicle);
  } catch {
    // Adapter exceptions can include a URL, credentials or response body.
    if (signal.aborted) throw new DOMException("Поиск отменён", "AbortError");
    throw new Error("Каталог временно недоступен.");
  }
}
