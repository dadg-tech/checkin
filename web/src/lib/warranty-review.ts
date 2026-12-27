import type { Warranty, WarrantyTarget } from "@shared/types";

export function warrantySourceKey(target: WarrantyTarget) {
  return "expenseId" in target ? "expense-" + target.expenseId : "log-" + target.serviceLogId;
}

export function documentsWithoutWarranty<T extends { target: WarrantyTarget; count: number }>(
  records: readonly T[], warranties: readonly WarrantyTarget[],
) {
  const linked = new Set(warranties.map(warrantySourceKey));
  return records.filter(record => record.count > 0 && !linked.has(warrantySourceKey(record.target)));
}

export function warrantyFollowUp(item: Pick<Warranty, "expired" | "dueSoon" | "attachmentCount">) {
  if (item.expired) return null;
  if (item.dueSoon) return item.attachmentCount ? "reviewTerms" : "findReceipt";
  return item.attachmentCount ? null : "attachReceipt";
}

export function suggestedWarrantyMonths(text: string) {
  const lines = text.split(/\r?\n/).filter(line => /гаранти|warrant/i.test(line));
  if (lines.length !== 1) return null;
  const match = /^(?:гарантия|warranty)\s*[:—-]?\s*(\d{1,2})\s*(мес(?:яц(?:а|ев)?)?|months?|год(?:а)?|лет|years?)\.?$/i.exec(lines[0]!.trim());
  if (!match) return null;
  const months = Number(match[1]) * (/^(год|лет|year)/i.test(match[2]!) ? 12 : 1);
  return [1, 3, 6, 12, 24, 36].includes(months) ? months : null;
}
