import { t } from "./i18n.ts";
import type { BmwClubReport, InstalledPart, ServiceLog, Warranty } from "@shared/types";
import { daysBetweenIsoDates, formatDateRu } from "./date.ts";
import { currentCurrency, formatOdometerKm, formatWrappableKopecks as money, parseRublesToKopecks } from "./money.ts";
import { matchOperation, suggestOperation } from "./operations.ts";
import { estimateMarkupFlags, type EstimateMarkupFlag } from "./estimate-markup.ts";
import { skuKey } from "./parts.ts";

type Work = Pick<ServiceLog, "id" | "title" | "doneDate" | "odometerKm" | "amountKopecks" | "kind">
  & { expenseId?: number | null; operation?: string };
type Part = Pick<InstalledPart, "name" | "manufacturer" | "sku" | "amountKopecks" | "doneDate">;

const estimateQuantity = Symbol("estimateQuantity");

interface EstimateQuantity {
  name: string;
  value: number;
  unit: string;
}

export interface EstimateRow {
  line: number;
  name: string;
  amountKopecks: number;
  withMaterials?: boolean;
  duplicateOf?: number;
  previous?: Work;
  recent?: boolean;
  warranty?: Warranty;
  part?: Part;
  calculatedKopecks?: number;
  inferredColumns?: boolean;
  [estimateQuantity]?: EstimateQuantity;
  markupFlags?: EstimateMarkupFlag[];
}

export interface EstimateReview {
  rows: EstimateRow[];
  totalKopecks: number;
  quotedKopecks: number | null;
  quotedLine?: number;
  quotedArithmeticLine?: number;
  skipped: number[];
  warning?: string;
}

export const estimateTextLimit = 20_000;
const maxRows = 100;

function hasArithmeticIssue(row: EstimateRow) {
  return row.inferredColumns || (row.calculatedKopecks != null && row.calculatedKopecks !== row.amountKopecks);
}

export function estimateArithmeticLines(review: EstimateReview): number[] {
  const lines = review.rows.filter(hasArithmeticIssue).map(row => row.line);
  if (review.quotedArithmeticLine !== undefined) lines.push(review.quotedArithmeticLine);
  return lines;
}

const total = /^(?:(?:итого?|всего|сумма|общая стоимость|сумма заказа)(?: к оплате| с ндс| со скидкой| с учетом скидки)?|к оплате|(?:grand |estimate |order )?total(?: due| with (?:vat|discount)| incl\.? vat)?|amount due|balance due)$/iu;
const metadata = /^(?:итог\p{L}*|сумма|к оплате|всего|подытог|ндс|в т\.?\s*ч\.?|(?:предварительная )?смета|заказ(?:чик)?|пробег|дата|тел(?:ефон)?|адрес|инн|клиент|номер|vin|вин|счет|страница|оплачено|гос\.? ?номер|огрн|бик|год выпуска|subtotal|vat|tax|(?:preliminary )?(?:estimate|quote)|work order|invoice|odometer|mileage|date|phone|address|customer|page|paid|licen[cs]e plate)(?:$|[^\p{L}])/iu;
const price = /(?:^|[\s:=—–|])([+−-]?(?:\d{1,3}(?:,\d{3})+(?:\.\d{1,2})?|(?:\d{1,3}(?:\p{Zs}\d{3})+|\d+)(?:[,.]\d{1,2})?))\s*(?:₽|руб(?:лей|ля)?\.?|р\.?|rub)?$/iu;
const multiplier = /(?:^|\s)([+−-]?\d+(?:[,.]\d+)?)\s*(шт\.?|л\.?|ч\.?|н\/?ч|pcs?\.?|units?|l\.?|h\.?|hrs?\.?)?\s*[xх×*]\s*$/iu;

// Quantities can be fractional. Round the line once, in integer kopecks.
function extendedPrice(quantity: string, unit: number): number | null {
  if (!/^\d{1,4}(?:[,.]\d{1,3})?$/.test(quantity)) return null;
  const [whole, fraction = ""] = quantity.replace(",", ".").split(".");
  const scale = 10n ** BigInt(fraction.length);
  const extended = (BigInt(whole + fraction) * BigInt(unit) + scale / 2n) / scale;
  return extended > 0n && extended <= 10_000_000_000n ? Number(extended) : null;
}

// Preserve a non-unit multiplier through both estimate review and visit
// suggestions. A price for two pairs or several hours is not a unit price.
function multipliedName(prefix: string, units: RegExpExecArray) {
  const name = prefix.slice(0, units.index).trim();
  const factor = units[0].slice(0, -1).trim();
  return factor !== "1" && suggestOperation(name) ? name + " " + factor : name;
}

function quantityUnit(value = "") {
  const unit = value.toLowerCase().replace(/\.$/u, "");
  if (/^(?:л|l)$/.test(unit)) return t("estimate.l");
  if (/^(?:ч|h|hrs?)$/.test(unit)) return t("estimate.h");
  if (/^н\/?ч$/.test(unit)) return t("estimate.laborH");
  return t("estimate.pcs");
}

function multiplierQuantity(prefix: string, units: RegExpExecArray): EstimateQuantity {
  return {
    name: prefix.slice(0, units.index).trim(),
    value: Number(units[1]!.replace(",", ".")),
    unit: quantityUnit(units[2]),
  };
}

export function estimateTenderQuantity(row: EstimateRow): EstimateQuantity | undefined {
  if (row[estimateQuantity]) return row[estimateQuantity];
  const count = /\s+(\d{1,4}(?:[.,]\d{1,3})?)\s*(?:шт\.?|штук[аи]?|ед\.?|pcs?\.?|units?)$/iu.exec(row.name);
  if (!count) return;
  const value = Number(count[1]!.replace(",", "."));
  if (value > 0) return { name: row.name.slice(0, count.index), value, unit: quantityUnit() };
}

function parseEstimatePrice(value: string) {
  return parseRublesToKopecks(/^[+−-]?\d{1,3}(?:,\d{3})+(?:\.\d{1,2})?$/u.test(value)
    ? value.replaceAll(",", "") : value);
}

function parseRow(raw: string, line: number): EstimateRow | null {
  const value = raw.replace(/^(?:\d{1,3}[.)]|[•*])\s*/u, "").trim()
    .replace(/^(скидка|discount)(?=$|[\s:−-])[\s:−-]*/iu, "$1 ")
    .replace(/(\d\s*(?:шт\.?|л\.?|ч\.?|н\/?ч|pcs?\.?|units?|l\.?|h\.?|hrs?\.?)?\s*[xх×*])(?=\d)/iu, "$1 ");
  const match = price.exec(value);
  if (!match) return null;
  let name = value.slice(0, match.index).trim().replace(/[:—–=|]+$/u, "").trim();
  if (/\s-$/u.test(name)) name = name.slice(0, -1).trim();
  const amount = parseEstimatePrice(match[1]!);
  if (amount === null) {
    return /^0+(?:[.,]0{1,2})?$/u.test(match[1]!) && total.test(normalizeLabel(name))
      ? { line, name, amountKopecks: 0 } : null;
  }
  if (!/\p{L}/u.test(name)) return null;
  if (/^скидка(?:$|[\s:])/iu.test(name)) return { line, name: "Скидка", amountKopecks: -amount };
  if (/^discount(?:$|[\s:])/iu.test(name)) return { line, name, amountKopecks: -amount };

  // A filter code such as HU 816 X ends in a letter, not a quantity of 816.
  const articleSuffix = /(?:фильтр|арт\.|артикул|sku|\bfilter\b)/iu.test(name) && /\b[a-z]{1,3}\s+\d{3,5}\s*x$/iu.test(name);
  const units = articleSuffix ? null : multiplier.exec(name);
  if (units) {
    // A single ASCII space can be the only trace of a PDF column break.
    // Prefer a plausible unit/total pair (500 950), but keep grouped prices
    // like 1 200 intact. An inference is always shown for manual review.
    const pair = /^(\d{1,3}) (\d{3}(?:[.,]\d{1,2})?)$/u.exec(match[1]!);
    if (pair) {
      const each = parseRublesToKopecks(pair[1]!);
      const printed = parseRublesToKopecks(pair[2]!);
      const expected = each && extendedPrice(units[1]!, each);
      if (expected && printed && (expected === printed || pair[1]!.length === 3)) {
        return {
          line, name: multipliedName(name, units), amountKopecks: printed,
          calculatedKopecks: expected, inferredColumns: true, [estimateQuantity]: multiplierQuantity(name, units),
        };
      }
    }
    const extended = extendedPrice(units[1]!, amount);
    if (!extended) return null;
    return { line, name: multipliedName(name, units), amountKopecks: extended, [estimateQuantity]: multiplierQuantity(name, units) };
  }
  // With a printed line total, never multiply that total by the quantity again.
  const unit = price.exec(name);
  if (unit) {
    const prefix = name.slice(0, unit.index);
    const qty = multiplier.exec(prefix);
    const priceEach = parseEstimatePrice(unit[1]!);
    if (qty && !priceEach) return null;
    if (qty && priceEach) {
      const expected = extendedPrice(qty[1]!, priceEach);
      if (!expected) return null;
      return {
        line, name: multipliedName(prefix, qty), amountKopecks: amount,
        calculatedKopecks: expected, [estimateQuantity]: multiplierQuantity(prefix, qty),
      };
    }
  }
  return { line, name, amountKopecks: amount };
}

// Conservative matches. Axles, locations and fluid types are part of the key.
// Keep operations in the duplicate key so a part and its installation are distinct.
export function estimateRowKey(title: string, subjectOnly = false) {
  const operation = !subjectOnly && suggestOperation(title);
  if (operation) return "op:" + operation;
  const words = title.toLowerCase().replaceAll("ё", "е").match(/[\p{L}\d]+/gu) ?? [];
  const normalized = words.filter(word => !subjectOnly || !/^(?:замена|ремонт|установка|диагностика|работа|по|replace(?:ment)?|repair|installation|diagnostics?|labor|labour|of)$/u.test(word))
    .map(word => word.replace(/^масл[ао]$/u, "масло").replace(/^фильтр[аы]?$/u, "фильтр")
      .replace(/^колод(?:ок|ки)$/u, "колодки").replace(/^свеч(?:и|ей)$/u, "свечи")
      .replace(/^(передн|задн)(?:ие|их)$/u, "$1").replace(/^(тормозн|моторн|маслян|воздушн|салонн)(?:ый|ое|ого|ых|ые)$/u, "$1"));
  // Keep the order of article numbers, even when split by a dash or a space.
  return (/\d/u.test(title) ? normalized : normalized.sort()).join(" ");
}

function normalizeLabel(name: string) {
  return name.toLowerCase().replaceAll("ё", "е").replace(/\s+/gu, " ");
}

export function estimateInputLines(text: string) {
  return text.replace(/([\d₽]),\s+(?=\p{L})/gu, "$1\n").split(/\r?\n|;/u);
}

export function checkEstimate(
  text: string, logs: readonly Work[], warranties: readonly Warranty[], today: string,
  parts: readonly Part[] = [], ledger = currentCurrency(),
): EstimateReview {
  const result: EstimateReview = { rows: [], totalKopecks: 0, quotedKopecks: null, skipped: [] };
  if (text.length > estimateTextLimit) return { ...result, warning: t("estimate.pasteUpTo20000CharactersAtA") };
  // The document parser recognizes ruble amounts. Never apply an unrelated ledger label.
  if (ledger !== "RUB" && /₽|(?:^|[^a-zа-яё])(?:руб(?:ль|ля|лей)?|rub|rou?bles?)(?![a-zа-яё])/iu.test(text)) {
    return { ...result, warning: t("estimate.thisEstimateUsesRUBEnterConvertedPricesIn") };
  }
  const lastWork = new Map<string, Work>();
  for (const work of logs) {
    if (work.kind === "document" || work.doneDate > today) continue;
    const keys = [estimateRowKey(work.title)];
    if (work.operation) keys.push("op:" + work.operation);
    for (const name of keys) {
      const earlier = lastWork.get(name);
      if (!earlier || earlier.doneDate < work.doneDate) lastWork.set(name, work);
    }
  }
  const active = new Map<string, Warranty>();
  const byWork = new Map<number, Warranty>();
  const byPayment = new Map<number, Warranty>();
  for (const warranty of warranties) {
    if (warranty.expired || warranty.startDate > today || warranty.endDate < today) continue;
    const name = estimateRowKey(warranty.title, true);
    if (name) active.set(name, warranty);
    if ("serviceLogId" in warranty) byWork.set(warranty.serviceLogId, warranty);
    else byPayment.set(warranty.expenseId, warranty);
  }
  const bySku = new Map<string, Part>();
  let maxSkuLength = 0;
  for (const part of parts) {
    const sku = skuKey((part.manufacturer ?? "") + part.sku);
    if (sku.length >= 4 && part.doneDate <= today && (bySku.get(sku)?.doneDate ?? "") < part.doneDate) {
      bySku.set(sku, part);
      maxSkuLength = Math.max(maxSkuLength, sku.length);
    }
  }

  const seen = new Map<string, number>();
  let totalCount = 0;
  for (const [index, raw] of estimateInputLines(text).entries()) {
    const line = index + 1;
    if (!raw.trim()) continue;
    if (raw.length > 500) {
      result.skipped.push(line);
      continue;
    }
    const row = parseRow(raw.trim(), line);
    if (!row || !/\p{L}/u.test(row.name)) {
      result.skipped.push(line);
      continue;
    }
    const label = normalizeLabel(row.name);
    if (total.test(label)) {
      result.quotedKopecks = ++totalCount === 1 ? row.amountKopecks : null;
      if (totalCount === 1) result.quotedLine = line;
      else delete result.quotedLine;
      if (hasArithmeticIssue(row)) result.quotedArithmeticLine ??= row.line;
      continue;
    }
    if (metadata.test(label) || /^(?:работы|запчасти|материалы|labor|labour|parts|materials)$/u.test(label)) {
      result.skipped.push(line);
      continue;
    }
    if (result.rows.length === maxRows) {
      return { rows: [], totalKopecks: 0, quotedKopecks: null, skipped: [], warning: t("estimate.splitTheEstimateIntoGroupsOfUpTo") };
    }
    const name = estimateRowKey(row.name);
    row.withMaterials = matchOperation(row.name)?.withMaterials;
    row.duplicateOf = seen.get(name);
    if (!row.duplicateOf) seen.set(name, line);
    row.previous = lastWork.get(name);
    row.warranty = (row.previous && byWork.get(row.previous.id))
      ?? (row.previous?.expenseId != null ? byPayment.get(row.previous.expenseId) : undefined)
      ?? active.get(estimateRowKey(row.name, true));
    if (row.previous) {
      const elapsed = daysBetweenIsoDates(row.previous.doneDate, today);
      row.recent = elapsed !== null && elapsed >= 0 && elapsed <= 90;
    }
    // Join only whole adjacent tokens. Prefer a full "ATE 12345" over
    // a shorter "12345", but never match an internal substring.
    const words = row.name.split(/\s+/u).map(skuKey);
    let matched = 0;
    for (let i = 0; i < words.length && matched < maxSkuLength; i++) {
      let candidate = "";
      for (let j = i; j < words.length && candidate.length < maxSkuLength; j++) {
        candidate += words[j];
        const part = bySku.get(candidate);
        if (part && candidate.length > matched) {
          row.part = part;
          matched = candidate.length;
        }
      }
    }
    result.rows.push(row);
    result.totalKopecks += row.amountKopecks;
  }
  if (!result.rows.length) result.warning = t("estimate.enterANameAndPriceInRublesOn");
  else if (totalCount > 1) result.warning = t("estimate.multipleTotalsFoundKeepOneTotalLineFor");
  const flagsByLine = new Map<number, EstimateMarkupFlag[]>();
  for (const flag of estimateMarkupFlags(result.rows.map(row => ({ ...row, quantity: row[estimateQuantity]?.value })),
    result.quotedKopecks ?? result.totalKopecks)) {
    const flags = flagsByLine.get(flag.line) ?? [];
    flags.push(flag);
    flagsByLine.set(flag.line, flags);
  }
  for (const row of result.rows) {
    const flags = flagsByLine.get(row.line);
    if (flags) row.markupFlags = flags;
  }
  return result;
}

export function estimateFindings(row: EstimateRow): string[] {
  const notes = row.markupFlags?.map(flag => flag.message) ?? [];
  if (row.duplicateOf) notes.push(t("estimate.checkForADuplicateOfLineDuplicateOf", { duplicateOf: row.duplicateOf }));
  if (row.inferredColumns) notes.push(t("estimate.theLastNumberWasReadAsTheLine"));
  if (row.calculatedKopecks != null && row.calculatedKopecks !== row.amountKopecks) {
    notes.push(t("estimate.quantityUnitPriceComesToMoneyConfirmThe", { money: money(row.calculatedKopecks) }));
  }
  const warranty = row.warranty;
  if (warranty) {
    const distance = warranty.endKm == null ? "" : t("estimate.orUpToFormatOdometerKm", { formatOdometerKm: formatOdometerKm(warranty.endKm) });
    notes.push(t("estimate.checkTheTermsOfTitleValidUntilFormatDateRu", { title: warranty.title, formatDateRu: formatDateRu(warranty.endDate, 0), distance: distance }));
  }
  const work = row.previous;
  if (work) {
    const distance = work.odometerKm == null ? "" : `, ${formatOdometerKm(work.odometerKm)}`;
    const cost = work.amountKopecks == null ? "" : t("estimate.forMoney", { money: money(work.amountKopecks) });
    notes.push(t("estimate.serviceRecordTitleOnFormatDateRuDistanceCost", { title: work.title, formatDateRu: formatDateRu(work.doneDate, 0), distance: distance, cost: cost }));
    if (row.recent) notes.push(t("estimate.thisWorkWasRecordedInThePast90"));
    if (work.amountKopecks != null && row.amountKopecks > work.amountKopecks) {
      notes.push(t("estimate.costsMoneyMoreCompareWhatTheWorkIncludes", { money: money(row.amountKopecks - work.amountKopecks) }));
    }
  }
  const part = row.part;
  if (part) {
    const cost = part.amountKopecks == null ? "" : t("estimate.forMoney", { money: money(part.amountKopecks) });
    const article = [part.manufacturer, part.sku].filter(Boolean).join(" ");
    notes.push(t("estimate.thisPartNumberWasInstalledBeforeNameArticle", { name: part.name, article: article, formatDateRu: formatDateRu(part.doneDate, 0), cost: cost }));
  }
  return notes;
}

// Prefer a local sample for each cost basis. Never compare a labor-only
// quote with the combined price of labor and materials.
export function estimatePrices(report: BmwClubReport, title: string, selected?: boolean) {
  const operation = matchOperation(title);
  if (!operation || !report.variant) return [];
  const basis = selected ?? operation.withMaterials;
  const matching = report.prices?.filter(p => p.operation === operation.code && p.owners >= 10) ?? [];
  return [false, true].flatMap(withMaterials => {
    if (basis != null && basis !== withMaterials) return [];
    const group = matching.filter(p => p.withMaterials === withMaterials);
    const price = group.find(p => p.city === report.city) ?? group.find(p => !p.city);
    return price ? [price] : [];
  });
}

export function medianDeviation(amount: number, median: number) {
  if (median <= 0) return;
  const percent = Math.round(Math.abs(amount - median) * 100 / median);
  return (percent === 0 ? "" : amount > median ? "+" : "−") + percent + "%";
}

// For an unspecified quote keep the conservative workshop question only
// when the line exceeds every available range, including materials.
export function aboveClubRange(report: BmwClubReport, row: EstimateRow) {
  const prices = estimatePrices(report, row.name, row.withMaterials);
  return prices.length > 0 && (row.withMaterials != null || prices.some(p => p.withMaterials))
    && prices.every(p => p.total.highKopecks > 0 && row.amountKopecks > p.total.highKopecks);
}

export interface WorkshopFinding {
  kind: "scope" | "total" | "duplicate" | "calculation" | "recent" | "warranty" | "price";
  line?: number;
  question: string;
  evidence: string;
}

// Keep local evidence separate from questions copied or sent to an assistant.
export function workshopFindings(review: EstimateReview, report?: BmwClubReport): WorkshopFinding[] {
  if (!review.rows.length) return [];
  const findings: WorkshopFinding[] = [];
  for (const row of review.rows) {
    for (const flag of row.markupFlags ?? []) {
      findings.push({ kind: "scope", line: row.line, question: flag.question, evidence: flag.message });
    }
  }
  if (review.quotedKopecks != null && review.totalKopecks !== review.quotedKopecks) {
    findings.push({
      kind: "total", line: review.quotedLine,
      question: t("estimate.whatExplainsTheDifferenceBetweenTheLineItems"),
      evidence: t("EstimateReview.totals", { quoted: money(review.quotedKopecks), parsed: money(review.totalKopecks) }),
    });
  }
  const byLine = new Map(review.rows.map(row => [row.line, row]));
  for (const row of review.rows) {
    const { line } = row;
    const duplicate = row.duplicateOf && byLine.get(row.duplicateOf);
    if (duplicate) findings.push({
      kind: "duplicate", line,
      question: t("estimate.howDoLinesDuplicateOfAndLineDiffer", { duplicateOf: duplicate.line, line }),
      evidence: t("EstimateReview.similar", { first: money(duplicate.amountKopecks), second: money(row.amountKopecks) }),
    });
    if (row.calculatedKopecks != null && row.calculatedKopecks !== row.amountKopecks) {
      findings.push({
        kind: "calculation", line,
        question: t("estimate.howWasTheTotalOnLineLineCalculated", { line }),
        evidence: t("EstimateReview.calculation", { printed: money(row.amountKopecks), calculated: money(row.calculatedKopecks) }),
      });
    }
    if (row.recent && row.previous) {
      findings.push({
        kind: "recent", line,
        question: t("estimate.lineLineTheWorkWasDoneOnFormatDateRu", { line, formatDateRu: formatDateRu(row.previous.doneDate, 0) }),
        evidence: t("EstimateReview.history", { title: row.previous.title }),
      });
    }
    if (row.warranty) findings.push({
      kind: "warranty", line,
      question: t("estimate.canTheWorkOnLineLineBeCovered", { line }),
      evidence: t("EstimateReview.warranty", { title: row.warranty.title, date: formatDateRu(row.warranty.endDate, 0) }),
    });
    if (report && aboveClubRange(report, row)) {
      findings.push({
        kind: "price", line,
        question: t("estimate.lineLineWhatAdditionalLaborOrMaterialsDoes", { line }),
        evidence: t("EstimateReview.price", { amount: money(row.amountKopecks) }),
      });
    }
  }
  return findings;
}

export function workshopChecklist(findings: WorkshopFinding[]) {
  const general = [t("estimate.whatAreTheSeparateLaborAndMaterialCosts"), t("estimate.whatWorkIsNeededNowAndWhatFindings")];
  return [
    ...findings.map(({ question, evidence }) => ({ question, evidence })),
    ...general.slice(0, Math.max(0, 4 - findings.length)).map(question => ({ question, evidence: "" })),
  ];
}

export function mechanicQuestions(review: EstimateReview, report?: BmwClubReport) {
  if (!review.rows.length) return [];
  return workshopChecklist(workshopFindings(review, report)).slice(0, 4).map(item => item.question);
}

// Keep pasted names, addresses, contact data and unparsed OCR text out of the assistant context.
export function formatEstimateReview(review: EstimateReview): string {
  const lines: string[] = [];
  if (review.warning) lines.push(review.warning);
  if (review.skipped.length) lines.push(t("estimate.linesSkippedLengthCheckTheText", { length: review.skipped.length }));
  if (!review.rows.length) return lines.join("\n");
  lines.push(t("estimate.recognizedLineItemsTotalMoney", { money: money(review.totalKopecks) }));
  if (review.quotedKopecks != null) {
    const diff = review.quotedKopecks - review.totalKopecks;
    const comparison = diff ? t("estimate.differenceMoney", { money: money(diff) }) : t("estimate.theTotalsMatch");
    lines.push(t("estimate.quotedTotalMoney", { money: money(review.quotedKopecks) }) + " " + comparison);
  }
  for (const row of review.rows) {
    const findings = estimateFindings(row);
    if (findings.length) lines.push(t("estimate.lineLineMoney", { line: row.line, money: money(row.amountKopecks) }) + " " + findings.join(" "));
  }
  return [...lines, t("estimate.questionsForTheMechanic"), ...mechanicQuestions(review)].join("\n");
}
