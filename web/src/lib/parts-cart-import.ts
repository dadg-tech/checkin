import type { CreateExpenseRequest, TireSeason, TireSetDetails } from "@shared/types";
import { todayIso } from "./date.ts";
import { generateIdempotencyKey } from "./draft.ts";
import type { ParsedCartPart } from "./parts-cart-parser.ts";
import { parseTireSizes, stripTireSizes } from "./shop-links.ts";

type Attempt = { key: string; done: boolean };

export function identifyCartItems(items: ParsedCartPart[]) {
  const occurrences = new Map<string, number>();
  return items.map(item => {
    const content = JSON.stringify([item.name, item.manufacturer, item.sku, item.quantity, item.amountKopecks, !!item.priceIsTotal, item.purchaseUrl]);
    const occurrence = (occurrences.get(content) ?? 0) + 1;
    occurrences.set(content, occurrence);
    return { ...item, id: JSON.stringify([content, occurrence]) };
  });
}

export class CartImportAttempts {
  private readonly attempts = new Map<string, Attempt>();

  get(id: string) {
    return this.attempts.get(id);
  }

  start(id: string): Attempt {
    const existing = this.get(id);
    if (existing) return existing;
    const attempt = { key: generateIdempotencyKey(), done: false };
    this.attempts.set(id, attempt);
    return attempt;
  }
}

export function tireCartDetails(item: ParsedCartPart) {
  if (item.zone !== "wheels" && item.store !== "kolesa-darom") return undefined;
  const sizes = parseTireSizes(item.name);
  if (!sizes.length && item.store !== "kolesa-darom") return undefined;
  return {
    model: stripTireSizes(item.name) || item.manufacturer,
    size: sizes.map(size => size.label).join(" / "),
  };
}

export function tireCartTotalKopecks(item: ParsedCartPart): number | null {
  if (item.amountKopecks === null || item.amountKopecks <= 0) return null;
  const qty = item.priceIsTotal ? 1 : Math.max(1, item.quantity);
  const total = item.amountKopecks * qty;
  return Number.isSafeInteger(total) ? total : null;
}

export function hasTireDetails(set: TireSetDetails) {
  return Boolean(set.model || set.size || set.storageLocation || set.purchaseDate || set.purchaseExpenseId || set.lifespanKm);
}

export function prepareTireCartImport(item: ParsedCartPart, season: TireSeason, recordExpense: boolean, keep?: {
  storageLocation?: string;
  purchase?: Pick<TireSetDetails, "purchaseDate" | "purchaseExpenseId" | "lifespanKm">;
}) {
  const details = tireCartDetails(item);
  if (!details) return undefined;
  const date = keep?.purchase?.purchaseDate ?? todayIso();
  const purchaseExpenseId = keep?.purchase?.purchaseExpenseId ?? null;
  const amount = tireCartTotalKopecks(item);
  const expense: CreateExpenseRequest | undefined = recordExpense && !purchaseExpenseId && amount !== null && amount > 0
    ? { category: "tires", amountKopecks: amount, date, comment: item.name }
    : undefined;
  return { season, details: {
    ...details, storageLocation: keep?.storageLocation ?? "", purchaseDate: date, purchaseExpenseId,
    lifespanKm: keep?.purchase?.lifespanKm ?? null,
  }, expense };
}

export class TireCartImportAttempt {
  readonly key = generateIdempotencyKey();
  done = false;
  private setSaved = false;

  readonly purchase: NonNullable<ReturnType<typeof prepareTireCartImport>>;

  constructor(purchase: NonNullable<ReturnType<typeof prepareTireCartImport>>) {
    this.purchase = purchase;
  }

  get expensePending() {
    return this.setSaved && !!this.purchase.expense && !this.done;
  }

  async save(
    createExpense: (body: CreateExpenseRequest, key: string) => Promise<unknown>,
    saveTireSet: (input: { season: TireSeason; details: TireSetDetails }) => Promise<unknown>,
  ) {
    if (this.done) return;
    const { expense, season, details } = this.purchase;
    if (!this.setSaved) {
      await saveTireSet({ season, details });
      this.setSaved = true;
    }
    if (expense) await createExpense(expense, this.key);
    this.done = true;
  }
}
