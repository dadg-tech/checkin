import type { CreateExpenseRequest, Expense } from "@shared/types";

/** Recreates a just-deleted expense, including EV charging metadata. */
export function expenseRestoreRequest(deleted: Expense, currency: string): CreateExpenseRequest {
  return {
    ledgerCurrency: deleted.ledgerCurrency ?? currency,
    exchange: deleted.exchange,
    category: deleted.category,
    amountKopecks: deleted.amountKopecks,
    date: deleted.date,
    liters: deleted.liters,
    odometerKm: deleted.odometerKm,
    comment: deleted.comment,
    source: deleted.source,
    datePrecision: deleted.datePrecision,
    subcategory: deleted.subcategory,
    isFullTank: deleted.isFullTank,
    tankStatus: deleted.tankStatus,
    missedPrevious: deleted.missedPrevious,
    externalTransactionId: deleted.externalTransactionId,
    ofdFiscalKey: deleted.ofdFiscalKey,
    energyWh: deleted.energyWh,
    chargingType: deleted.chargingType,
    batterySohPct: deleted.batterySohPct,
    lineItems: deleted.lineItems,
    refundOfExpenseId: deleted.refundOfExpenseId,
    refundReason: deleted.refundReason,
    links: deleted.links,
    tripId: deleted.tripId,
  };
}
