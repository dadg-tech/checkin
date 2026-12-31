import { checkEstimate, estimateRowKey, estimateTenderQuantity, mechanicQuestions, type EstimateReview, type EstimateRow } from "./estimate.ts";
import { t } from "./i18n.ts";

export interface TenderOffer {
  id: string;
  label: string;
  text: string;
  review: EstimateReview;
}

interface TenderCell {
  amountKopecks: number;
  quantity?: { value: number; unit: string };
}

interface TenderRow {
  key: string;
  label: string;
  cells: Record<string, TenderCell | null>;
  unit?: string;
  minKopecks: number | null;
  spreadKopecks: number;
}

interface TenderMissingWarning {
  offerId: string;
  offerLabel: string;
  missingLabels: string[];
  estimatedExtraKopecks: number;
}

interface TenderComparison {
  offers: TenderOffer[];
  rows: TenderRow[];
  cheapestOfferId: string | null;
  missingWarnings: TenderMissingWarning[];
  questionsByOffer: Record<string, string[]>;
}

export function tenderTotal(review: EstimateReview) {
  return review.quotedKopecks ?? review.totalKopecks;
}

const scopeSuffix = /(?:(?:[\s—–-]+|\s*\()(?:(?<included>с (?:материалами|запчастями|деталями)|под ключ)|(?<excluded>без (?:материалов|запчастей|деталей)|только работа))|(?<added>(?:\s+и\s+|\s*\+\s*)(?:запчасти|материалы|детали)))\)?$/iu;

function grouping(row: EstimateRow) {
  const quantity = estimateTenderQuantity(row);
  const name = quantity?.name ?? row.name;
  const suffix = scopeSuffix.exec(name);
  const base = suffix ? name.slice(0, suffix.index).trim() : name;
  return { name, quantity, operationKey: estimateRowKey(base || name), basis: priceBasis(row, suffix) };
}

function cellPrice(cell: TenderCell, unit: string | undefined) {
  return unit && cell.quantity ? Math.round(cell.amountKopecks / cell.quantity.value) : cell.amountKopecks;
}

function priceBasis(row: EstimateRow, suffix: RegExpExecArray | null) {
  const scope = suffix?.groups;
  if (scope?.included || scope?.added || row.withMaterials === true
    || row.markupFlags?.some(flag => flag.code === "bundled_labor_and_parts")) return "with";
  if (scope?.excluded || row.withMaterials === false) return "without";
  return "unspecified";
}

export type TenderContext = Parameters<typeof checkEstimate> extends [string, ...infer Context] ? Context : never;

export function compareEstimateTender(
  inputs: readonly Omit<TenderOffer, "review">[],
  ...context: TenderContext
): TenderComparison {
  const offers = inputs.map(offer => ({ ...offer, review: checkEstimate(offer.text, ...context) }));
  const result: TenderComparison = {
    offers, rows: [], cheapestOfferId: null, missingWarnings: [], questionsByOffer: {},
  };
  if (offers.length < 2 || offers.length > 3 || new Set(offers.map(offer => offer.id)).size !== offers.length
    || offers.some(({ review }) => !review.rows.some(row => row.amountKopecks > 0) || review.warning || tenderTotal(review) <= 0)) {
    return result;
  }

  const grouped = new Map<string, { label: string; cells: Map<string, TenderCell>; operationKey: string }>();
  for (const offer of offers) {
    for (const row of offer.review.rows) {
      if (row.amountKopecks <= 0) continue;
      const { name, quantity: parsedQuantity, operationKey, basis } = grouping(row);
      const quantity = parsedQuantity && { unit: parsedQuantity.unit, value: parsedQuantity.value };
      const key = JSON.stringify([operationKey, basis]);
      const group = grouped.get(key) ?? { label: name, cells: new Map<string, TenderCell>(), operationKey };
      const previous = group.cells.get(offer.id);
      let combinedQuantity = quantity;
      if (previous) {
        combinedQuantity = quantity && previous.quantity?.unit === quantity.unit
          ? { unit: quantity.unit, value: previous.quantity.value + quantity.value } : undefined;
      }
      group.cells.set(offer.id, {
        amountKopecks: (previous?.amountKopecks ?? 0) + row.amountKopecks,
        quantity: combinedQuantity,
      });
      grouped.set(key, group);
    }
  }
  result.rows = Array.from(grouped, ([key, { label, cells }]) => {
    const values = Array.from(cells.values());
    const firstUnit = values[0]?.quantity?.unit;
    const comparable = values.every(cell => cell.quantity?.unit === firstUnit);
    const prices = comparable ? values.map(cell => cellPrice(cell, firstUnit)) : [];
    const minKopecks = comparable ? Math.min(...prices) : null;
    return {
      key, label, unit: comparable ? firstUnit : undefined, minKopecks,
      spreadKopecks: minKopecks === null ? 0 : Math.max(...prices) - minKopecks,
      cells: Object.fromEntries(offers.map(offer => [offer.id, cells.get(offer.id) ?? null])),
    };
  });

  const lowest = Math.min(...offers.map(offer => tenderTotal(offer.review)));
  const lowestOffers = offers.filter(offer => tenderTotal(offer.review) === lowest);
  result.cheapestOfferId = lowestOffers.length === 1 ? lowestOffers[0]!.id : null;

  const questionEntries = offers.map(offer => {
    const higher = offers.filter(other => tenderTotal(other.review) > tenderTotal(offer.review));
    const offeredKeys = new Set(offer.review.rows.filter(row => row.amountKopecks > 0).map(row => grouping(row).operationKey));
    const missingByOperation = new Map<string, { label: string; amount: number }>();
    for (const row of result.rows) {
      if (row.cells[offer.id] != null) continue;
      const prices = higher.flatMap(other => row.cells[other.id]?.amountKopecks ?? []);
      if (!prices.length) continue;
      // A different price basis for the same operation needs clarification,
      // but its price cannot be counted as missing work.
      const operationKey = grouped.get(row.key)!.operationKey;
      if (offeredKeys.has(operationKey)) continue;
      const amount = Math.min(...prices);
      const current = missingByOperation.get(operationKey);
      if (!current || current.amount > amount) missingByOperation.set(operationKey, { label: row.label, amount });
    }
    const missing = [...missingByOperation.values()];
    const missingLabels = missing.map(item => item.label);
    if (missingLabels.length) {
      const estimatedExtraKopecks = missing.reduce((sum, item) => sum + item.amount, 0);
      result.missingWarnings.push({ offerId: offer.id, offerLabel: offer.label, missingLabels, estimatedExtraKopecks });
    }
    const differenceQuestions = result.rows.flatMap(row => {
      const cell = row.cells[offer.id];
      return cell && row.minKopecks !== null && cellPrice(cell, row.unit) > row.minKopecks
        ? [t("EstimateTender.itemPriceQuestion", { item: row.label })] : [];
    });
    return [offer.id, [
      ...missingLabels.map(item => t("EstimateTender.missingItemQuestion", { item })),
      ...differenceQuestions,
      ...mechanicQuestions(offer.review),
    ]];
  });
  result.questionsByOffer = Object.fromEntries(questionEntries);
  return result;
}
