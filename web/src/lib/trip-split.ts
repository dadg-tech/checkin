import { t } from "./i18n.ts";
import type { TripPayment, TripSplitReport } from "@shared/types";
import { formatWrappableKopecks as money } from "./money.ts";

export function withoutParticipant(payments: TripPayment[], removed: number): TripPayment[] {
  const shift = (id: number) => id > removed ? id - 1 : id;
  return payments.flatMap(({ expenseId, payer, shares }) => {
    const next = shares.filter((id) => id !== removed).map(shift);
    if (payer === removed || !next.length) return [];
    return [{ expenseId, payer: shift(payer), shares: next }];
  });
}

export function settleTrip({ participants, payments, expenses }: TripSplitReport) {
  const people = participants.map((name) => ({ name, paid: 0, share: 0 }));
  const amounts = new Map(expenses.map((e) => [e.id, e.amountKopecks]));
  let total = 0;
  let gross = 0;
  for (const { expenseId, payer, shares } of payments) {
    const amount = amounts.get(expenseId);
    if (amount === undefined) continue;
    // A small net total can hide unsafe intermediate balances when credits cancel charges.
    gross += Math.abs(amount);
    if (!Number.isSafeInteger(gross)) return null;
    total += amount;
    people[payer - 1]!.paid += amount;
    const base = Math.trunc(amount / shares.length);
    const remainder = Math.abs(amount % shares.length);
    const sign = Math.sign(amount);
    shares.toSorted((a, b) => a - b).forEach((id, i) => {
      people[id - 1]!.share += base + (i < remainder ? sign : 0);
    });
  }

  const balances = people.map(({ name, paid, share }) => ({ name, balance: paid - share }));
  const creditors = balances.filter((p) => p.balance > 0);
  const transfers: { from: string; to: string; amount: number }[] = [];
  let i = 0;
  for (const debtor of balances) {
    while (debtor.balance < 0) {
      const creditor = creditors[i]!;
      const amount = Math.min(creditor.balance, -debtor.balance);
      transfers.push({ from: debtor.name, to: creditor.name, amount });
      debtor.balance += amount;
      creditor.balance -= amount;
      if (!creditor.balance) i++;
    }
  }
  return { people, transfers, total };
}

export function settlementText(trip: string, result: NonNullable<ReturnType<typeof settleTrip>>) {
  return [
    trip,
    t("trip-split.sharedExpensesMoney", { money: money(result.total) }),
    ...result.people.map((p) => t("trip-split.namePaidMoneyShareMoney2", { name: p.name, money: money(p.paid), money2: money(p.share) })),
    "",
    ...result.transfers.map((t) => `${t.from} → ${t.to} · ${money(t.amount)}`),
    ...(!result.transfers.length ? [t("trip-split.everyoneIsSettled")] : []),
  ].join("\n");
}
