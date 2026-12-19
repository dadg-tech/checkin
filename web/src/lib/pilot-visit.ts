import type { Expense, PilotOption, PilotPayment, PilotRequest } from "@shared/types";
import { parseRublesToKopecks } from "./money.ts";

export interface VisitCost {
  service: number;
  shops: Map<number, number>;
  external: number;
}

// Use only the server's chosen lines. A delivery is charged once per shop
// offer. An omitted amount cannot stand in for an explicitly free delivery.
export function visitCost(request: PilotRequest, option: PilotOption): VisitCost | null {
  const offer = request.offers.find(row => row.id === option.offerId);
  if (!offer || offer.unavailable) return null;
  const shops = new Map<number, number>();
  const service = option.mode === "pass" ? 0
    : option.mode === "turnkey" ? offer.turnkeyKopecks : offer.laborKopecks;
  if (service == null || (option.mode === "pass" ? !request.passId : service <= 0)) return null;
  if (option.mode === "basket" || option.mode === "original") {
    const missing = new Set(request.needs.flatMap((need, index) => need.quantity > (need.fromStock ?? 0) ? [index] : []));
    for (const part of option.purchases ?? []) {
      const shop = request.offers.find(row => row.id === part.offerId && row.partner.kind === "shop");
      if (!shop || shop.unavailable || shop.slot > offer.slot || shop.deliveryKopecks == null || !part.compatible ||
          !(part.priceKopecks > 0) || !missing.delete(part.index)) return null;
      shops.set(part.offerId, (shops.get(part.offerId) ?? shop.deliveryKopecks) + part.priceKopecks);
    }
    if (missing.size) return null;
  }
  const external = [...shops.values()].reduce((sum, amount) => sum + amount, 0);
  return service + external === option.totalKopecks ? { service, shops, external } : null;
}

export interface PaymentDraft {
  expenseId?: number;
  amount: string;
}

export function visitPayments(rows: PaymentDraft[], available: Pick<Expense, "id" | "amountKopecks" | "date">[], date: string) {
  const payments: PilotPayment[] = [];
  let linked = 0;
  let created = 0;
  for (const row of rows) {
    const amountKopecks = parseRublesToKopecks(row.amount);
    if (!amountKopecks) return null;
    const payment: PilotPayment = { amountKopecks };
    if (row.expenseId) {
      const expense = available.find(item => item.id === row.expenseId);
      if (expense?.amountKopecks !== amountKopecks || payments.some(p => p.expenseId === row.expenseId)) return null;
      linked += amountKopecks;
      payment.expenseId = row.expenseId;
    } else {
      created += amountKopecks;
      const count = available.filter(e => e.amountKopecks === amountKopecks && e.date === date).length;
      if (count) payment.expectedMatches = count;
    }
    payments.push(payment);
  }
  return { payments, linked, created };
}
