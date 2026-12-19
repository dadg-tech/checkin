import type { EstimateAIItem, WorkOrderLine } from "@shared/types";
import { currentCurrency, kopecksToInputString } from "./money.ts";
import { discOperation, includesBrakePads } from "./operations.ts";
import { readLastOrder } from "./last-order.ts";
import { parseOrder } from "./work-order.ts";

export interface WorkOrderLineDraft {
  name: string;
  amountKopecks: number;
}

/** Already recognized estimate, ready for the work-order confirmation. */
export interface WorkOrderPrefill {
  text: string;
  items: WorkOrderLineDraft[];
  totalKopecks: number | null;
  /** Printed visit date, or "" when the document does not name one. */
  date: string;
  /** Workshop line from the document, or the linked job title. */
  title: string;
  odometerKm: number | null;
  file?: File;
  aiWorks?: WorkOrderLine[];
  aiMetricId?: number;
}

const workshop = /^(?:(?:ооо|ип|ао|зао|пао)\s+)?(?:сто|автосервис|автотехцентр|техцентр|сервисный центр|дилерский центр|дилер)(?!\p{L})/iu;

function workshopTitle(line: string) {
  const trimmed = line.trim();
  // A priced row that happens to start with «сервис» is a job, not a shop name.
  if (!trimmed || /\d/u.test(trimmed) || !workshop.test(trimmed)) return "";
  return trimmed;
}

export function workOrderVisitComment(title: string) {
  const value = title.replace(/\s+/g, " ").trim();
  return value ? value.slice(0, 500) : "Визит на СТО";
}

export function prefillWorkOrderFromEstimate(
  text: string,
  today: string,
  options?: { title?: string; file?: File; currency?: string },
): WorkOrderPrefill {
  const raw = text.replace(/\r\n/g, "\n");
  const lines = raw.split("\n");
  const shop = lines.map(workshopTitle).find(Boolean) ?? "";
  const body = shop ? lines.filter(line => workshopTitle(line) !== shop).join("\n") : raw;
  const currency = options?.currency ?? currentCurrency();
  const read = readLastOrder(body, today, currency);
  const jobs = (read.text || body).trim();
  const review = parseOrder(jobs);
  const items = review.rows.filter(row => row.amountKopecks > 0).map(row => ({
    name: row.name,
    amountKopecks: row.amountKopecks,
  }));
  const summed = review.warning ? null : review.totalKopecks;
  const agreed = read.amountKopecks
    ?? (review.quotedKopecks != null && review.quotedKopecks > 0 ? review.quotedKopecks : null)
    ?? (summed != null && summed > 0 ? summed : null);
  const title = (shop || options?.title || "").replace(/\s+/g, " ").trim().slice(0, 500);
  return {
    text: jobs,
    items: currency === "RUB" ? items : [],
    totalKopecks: currency === "RUB" ? agreed : null,
    date: read.date,
    title,
    odometerKm: read.odometerKm,
    ...(options?.file ? { file: options.file } : {}),
  };
}


function estimateLineName(item: EstimateAIItem) {
  return item.sku ? `${item.name} · ${item.sku}` : item.name;
}

export function estimateAIText(items: EstimateAIItem[], total?: number) {
  const lines = items.map(item => `${estimateLineName(item)} — ${kopecksToInputString(item.amountKopecks)}`);
  if (total != null) lines.push(`Итого ${kopecksToInputString(total)}`);
  return lines.join("\n");
}

export function estimateAIWorks(items: EstimateAIItem[]): WorkOrderLine[] {
  return items.map(item => {
    const amount = item.amountKopecks || null;
    const title = item.kind === "part" ? `Деталь: ${estimateLineName(item)}` : item.name;
    const work: WorkOrderLine = {
      title: Array.from(title).slice(0, 120).join(""),
      amountKopecks: amount,
      zones: item.zone ? [item.zone] : undefined,
    };
    if (item.kind === "part" && item.zone && item.sku && Array.from(item.sku).length <= 80 &&
        Array.from(item.name).length <= 120) {
      work.parts = [{ zone: item.zone, name: item.name, sku: item.sku, purchaseUrl: "", amountKopecks: amount }];
    }
    if (item.kind === "work" && item.operationCode && amount &&
        !(discOperation(item.operationCode) && includesBrakePads(item.name))) {
      work.priceBreakdown = {
        operation: item.operationCode, laborKopecks: amount, materialsKopecks: 0, share: false,
      };
    }
    return work;
  });
}
