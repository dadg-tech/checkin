import type { InstalledPart, ServiceZone } from "@shared/types";
import { todayIso } from "./date.ts";
import { checkEstimate, estimateArithmeticLines, estimateRowKey, type EstimateReview, type EstimateRow } from "./estimate.ts";
import { partPositionKey, skuKey } from "./parts.ts";

export function parseOrder(text: string): EstimateReview {
  return checkEstimate(text, [], [], todayIso());
}

interface RowGroup {
  name: string;
  amountKopecks: number;
  lines: number[];
}

// Two identical names have no stable ordering across documents. Compare their
// subtotals, retaining line numbers so a repeated charge remains visible.
function groupRows(rows: EstimateRow[], codes: Map<string, Set<string>>) {
  const groups = new Map<string, RowGroup>();
  for (const row of rows) {
    const part = suggestPart(row);
    const subject = estimateRowKey(part?.name ?? row.name);
    const sku = part ? skuKey(part.sku) : "";
    if (sku) {
      const seen = codes.get(subject) ?? new Set<string>();
      seen.add(sku);
      codes.set(subject, seen);
    }
    const key = sku ? subject + "/" + sku : subject;
    const group = groups.get(key) ?? { name: row.name, amountKopecks: 0, lines: [] };
    group.lines.push(row.line);
    group.amountKopecks += row.amountKopecks;
    groups.set(key, group);
  }
  return groups;
}

// A garage may add the SKU only at checkout. Match a bare label to a full
// one if there is a single code and neither document lists both separately.
function alignArticles(agreed: Map<string, RowGroup>, actual: Map<string, RowGroup>, codes: Map<string, Set<string>>) {
  for (const [label, values] of codes) {
    if (values.size !== 1) continue;
    const key = label + "/" + [...values][0];
    if (agreed.has(label) === actual.has(label) || agreed.has(key) === actual.has(key)) continue;
    const document = agreed.has(key) ? agreed : actual;
    if (!document.has(label)) {
      document.set(label, document.get(key)!);
      document.delete(key);
    }
  }
}

function documentTotal(review: EstimateReview | null) {
  return review?.quotedKopecks ?? (review && !review.warning ? review.totalKopecks : null);
}

export function uncertainOrderTotal(review: EstimateReview | null) {
  return !!review && (!!review.warning || review.skipped.length > 0 ||
    estimateArithmeticLines(review).length > 0);
}

export function compareOrder(estimateText: string, orderText: string, paidKopecks: number | null) {
  const estimate = estimateText.trim() ? parseOrder(estimateText) : null;
  const order = orderText.trim() ? parseOrder(orderText) : null;
  const estimated = documentTotal(estimate);
  const ordered = documentTotal(order);
  const actual = ordered ?? paidKopecks;
  const codes = new Map<string, Set<string>>();
  const agreedRows = groupRows(estimate?.rows ?? [], codes);
  const actualRows = groupRows(order?.rows ?? [], codes);
  alignArticles(agreedRows, actualRows, codes);
  // A payment or an OCR total on its own says nothing about omitted items.
  const keys = (agreedRows.size || estimate?.quotedKopecks === 0) && actualRows.size
    ? new Set([...actualRows.keys(), ...agreedRows.keys()]) : [];
  const rows = Array.from(keys, key => {
    const before = agreedRows.get(key);
    const after = actualRows.get(key);
    const delta = (after?.amountKopecks ?? 0) - (before?.amountKopecks ?? 0);
    return { key, before, after, delta };
  });
  return {
    estimate, order, estimated, ordered, rows,
    provisional: uncertainOrderTotal(estimate) || uncertainOrderTotal(order),
    difference: estimated !== null && actual !== null ? actual - estimated : null,
    paymentDifference: ordered !== null && paidKopecks !== null ? paidKopecks - ordered : null,
  };
}

export function suggestWork(title: string, candidates: readonly { id: number; title: string }[]) {
  const full = estimateRowKey(title);
  const matches = candidates.filter(item => estimateRowKey(item.title) === full);
  if (matches.length) return matches.length === 1 ? matches[0]!.id : undefined;
  // "Замена масла" can advance "Масло", but inspecting a part is not replacing it.
  if (!/^замена\s/iu.test(title.trim())) return;
  const subject = estimateRowKey(title, true);
  const items = candidates.filter(item => estimateRowKey(item.title) === subject);
  return items.length === 1 ? items[0]!.id : undefined;
}

export function suggestZone(name: string): ServiceZone | undefined {
  const title = name.toLowerCase().replaceAll("ё", "е");
  if (/тормоз|колод(?:к|ок)|суппорт/u.test(title)) return "brakes";
  if (/кпп|коробк|трансмисс|вариатор|сцеплен|\b(?:atf|cvt|dsg)\b/u.test(title)) return "transmission";
  if (/аккумулятор|генератор|стартер|проводк|электри|ламп/u.test(title)) return "electrical";
  if (/шиномонтаж|(?:^|\s)(?:шин[ауы]|колес|балансиров)/u.test(title)) return "wheels";
  if (/кузов|бампер|капот|крыл[ао]|покраск/u.test(title)) return "body";
  if (/подвеск|рычаг|стойк|пружин|амортизатор|ступиц/u.test(title)) {
    if (title.includes("передн") !== title.includes("задн")) return title.includes("передн") ? "front" : "rear";
  }
  if (/двигател|двс|моторн|свеч|маслян|антифриз|грм|^(?:замена масла|масло)$/u.test(title)) return "engine";
}

const labor = /(?:^|\s)(?:замена|работ[аы]|ремонт|снятие|монтаж|установка|диагностика|проверка)(?:\s|$)/iu;
const article = /(?:^|[\s(,])(?:арт\.?|артикул|sku)[\s:№#-]+/iu;
const code = /^(?:[a-z][a-z-]{1,20} )?(?:[a-z]{1,3} )?[\p{L}\d][\p{L}\d./-]*(?: [a-z])?$/iu;

export function suggestPart(row: EstimateRow, history: readonly InstalledPart[] = []) {
  if (row.amountKopecks <= 0 || labor.test(row.name)) return null;
  const title = row.name.trim().replace(/\t+/gu, " ").replace(/\)$/u, "");
  const marker = article.exec(title);
  const suffix = /[\s(](?:[A-Z][A-Za-z-]{1,20}\s+)?(?:[A-Z]{1,3}\s+)?[\p{L}\d./-]*\d[\p{L}\d./-]*(?:\s+[A-Za-z])?$/u.exec(title);
  const match = marker ?? suffix;
  if (!match) return null;
  const name = title.slice(0, match.index).replace(/\s+/gu, " ").replace(/[ ,(—-]+$/u, "");
  const sku = title.slice(match.index + (marker?.[0].length ?? 1)).trim();
  if (!/\p{L}/u.test(name) || !code.test(sku.replace(/\s+/gu, " ")) || sku.length > 80 || !/\d/u.test(sku)) return null;
  // Without a marker, exclude common fluid grades, tire sizes and quantities.
  if (!marker && (sku.replace(/\D/g, "").length < 3 || /^\d{1,5}$|(?:^|\s)\d+(?:w-?|\/\d+r)\d+$/iu.test(sku))) return null;

  const key = estimateRowKey(name);
  const known = history.filter(part => estimateRowKey(part.name) === key);
  const previous = known[0];
  // Reuse the actual position label (including word order) used by partHistories.
  if (previous && known.every(part => partPositionKey(part) === partPositionKey(previous))) {
    return {
      name: previous.name.trim().replace(/\s+/gu, " "), sku, zone: previous.zone,
      ...(previous.side && { side: previous.side }),
      ...(previous.axle && { axle: previous.axle }),
    };
  }
  return { name, sku, zone: suggestZone(name) };
}
