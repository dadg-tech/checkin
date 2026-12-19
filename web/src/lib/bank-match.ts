import { t } from "./i18n.ts";
import type { BankEntry, BankHistory, BankSource, ExpenseCategory } from "@shared/types";
import { matchMerchant } from "./bank-merchant.ts";
import { cleanMerchant } from "./bank-notice.ts";
import type { BankCandidate, BankRow, BankStatement } from "./bank-types.ts";
import { daysBetweenIsoDates } from "./date.ts";

export const receiptDateWindow = 2;

export function shiftBankDate(date: string, days: number): string {
  const value = new Date(date + "T00:00:00Z");
  value.setUTCDate(value.getUTCDate() + days);
  return value.toISOString().slice(0, 10);
}

const mccCategory = new Map<string, ExpenseCategory>([
  ["5541", "fuel"], ["5542", "fuel"], ["5552", "fuel"],
  ["7523", "parking"], ["4784", "parking"], ["7542", "wash"],
  ["5013", "service"], ["5531", "service"], ["5532", "service"], ["5533", "service"],
  ["7531", "service"], ["7534", "service"], ["7535", "service"], ["7538", "service"], ["7549", "service"],
  ["9222", "other"],
]);

function label(value: string): string {
  return value.toUpperCase().replaceAll("Ё", "Е").replace(/[^\p{L}\p{N}]+/gu, " ").trim();
}

function hint(value: string): ExpenseCategory | undefined {
  const words = label(value);
  if (/(^| )(АЗС|AZS|ТОПЛИВО|БЕНЗИН|ЗАПРАВКИ|ЗАПРАВКА|ЭЗС)( |$)/.test(words)) return "fuel";
  if (/АВТОМОЙК|ДЕТЕЙЛИНГ|CAR WASH|(^| )МОЙКА( |$)/.test(words)) return "wash";
  if (/ШТРАФ|ГИС ГМП|(^| )(МАДИ|MADI|TRAFFIC FINE|FINES?)( |$)/.test(words)) return "other";
  if (/ПАРКОВК|ПАРКИНГ|ПЛАТНЫЕ ДОРОГИ|ПЛАТНАЯ ДОРОГА|PARKING|ЦКАД|ЗСД|МСД|АВТОДОР|ТРАНСПОНДЕР|(^| )(TOLL|WHSD|TSKAD)( |$)/.test(words)) return "parking";
  if (/АВТОЗАПЧАСТ|АВТОСЕРВИС|АВТОРЕМОНТ|ШИНОМОНТАЖ|АВТОШИН|^СТО$/.test(words)) return "service";
  if (/ОСАГО|КАСКО|АВТОСТРАХОВ/.test(words)) return "insurance";
}

async function fingerprint(data: string): Promise<string> {
  const hash = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(data));
  return Array.from(new Uint8Array(hash), (n) => n.toString(16).padStart(2, "0")).join("");
}

async function classify(
  bank: BankSource, input: BankRow, rules: Map<string, ExpenseCategory>, counts: Map<string, number>,
): Promise<BankCandidate> {
  const raw = cleanMerchant(input.merchant);
  const known = matchMerchant(raw);
  const merchant = known?.name ?? (raw.slice(0, 120).trim() || t("bank-match.untitled"));
  const rule = rules.get(label(merchant)) ?? rules.get(label(raw));
  const mcc = mccCategory.get(input.mcc ?? "");
  const suggested = hint(input.categoryHint ?? "") ?? hint(raw);
  const category = rule ?? mcc ?? known?.category ?? suggested;
  const { date, time, amountKopecks, direction } = input;
  const row = { date, time, amountKopecks, merchant, direction };
  const hasReference = input.reference && !/^(?:[.0_-]+|null|none)$/i.test(input.reference);
  const identity = hasReference
    ? ["ref", input.reference]
    : [time?.replace(/^(\d\d:\d\d):00$/, "$1"), label(raw)];
  const key = JSON.stringify([bank, direction, date, amountKopecks, ...identity]);
  // Without a transaction ID a second identical row might still be a second purchase.
  const occurrence = hasReference ? 0 : counts.get(key) ?? 0;
  counts.set(key, occurrence + 1);
  const candidate = { row, category, merchant, fingerprint: await fingerprint(key + "#" + occurrence) };
  if (direction === "refund") return { ...candidate, state: "refund" };
  if (!raw) return { ...candidate, state: "review", reason: t("bank-match.confirmMerchantName") };
  if (occurrence) return { ...candidate, state: "review", reason: t("bank-match.checkDuplicateStatementRow") };
  if (!rule && category && (
    (known && known.category !== category) || (suggested && suggested !== category) ||
    (input.mcc && !mcc && input.mcc !== "0000" && !(category === "insurance" && input.mcc === "6300"))
  )) {
    return { ...candidate, state: "review", reason: t("bank-match.checkMerchantCategory") };
  }
  if (!rule && category === "insurance" && suggested !== "insurance") {
    return { ...candidate, state: "review", reason: t("bank-match.isThisVehicleInsurance") };
  }
  if (category) return { ...candidate, state: "new" };
  if (bank === "notice" || /автоуслуги|автомобиль|авто и мото/i.test(input.categoryHint ?? "")) {
    return { ...candidate, state: "review", reason: t("bank-match.selectACategory") };
  }
  return { ...candidate, state: "other" };
}

// Match refunds in chronological order even when the bank exports the newest payment first.
function flagRefunds(rows: BankCandidate[]) {
  if (!rows.some((c) => c.state === "refund")) return;
  const purchases = new Map<string, BankCandidate[]>();
  const clock = (c: BankCandidate) => c.row.time ?? (c.state === "refund" ? "24" : "");
  const sorted = rows.filter((c) => c.state !== "duplicate").sort((a, b) =>
    a.row.date.localeCompare(b.row.date) || clock(a).localeCompare(clock(b)) ||
    Number(a.state === "refund") - Number(b.state === "refund"));
  for (const candidate of sorted) {
    const seller = label(candidate.merchant);
    const charges = purchases.get(seller) ?? [];
    if (candidate.state !== "refund") {
      charges.push(candidate);
      purchases.set(seller, charges);
      continue;
    }
    const amount = candidate.row.amountKopecks;
    const recent = (c: BankCandidate) => (daysBetweenIsoDates(c.row.date, candidate.row.date) ?? Infinity) <= 31;
    let index = charges.findLastIndex((c) => c.row.amountKopecks === amount && recent(c));
    if (index < 0) index = charges.findLastIndex((c) => c.row.amountKopecks > amount && recent(c));
    const debit = charges[index];
    if (!debit) continue;
    charges.splice(index, 1);
    const partial = debit.row.amountKopecks !== candidate.row.amountKopecks;
    if (debit.state === "new" || debit.state === "review" || debit.autoLink) {
      debit.state = "review";
      debit.autoLink = false;
      debit.reason = partial ? t("bank-match.possiblePartialRefundCheckTheTotal") : t("bank-match.possibleRefund");
    }
    candidate.reason = t("bank-match.possibleRefundForDate", { date: debit.row.date });
  }
}

export async function matchBankStatement(statement: BankStatement, history: BankHistory): Promise<BankCandidate[]> {
  const rules = new Map(Object.entries(history.rules).map(([key, category]) => [label(key), category]));
  const counts = new Map<string, number>();
  const rows = await Promise.all(statement.rows.map((row) => classify(statement.bank, row, rules, counts)));
  const seen = new Set<string>();
  const linked = new Set<number>();
  const byDate = new Map<string, Map<number, BankEntry>>();
  const sellers = new Map<number, string>();
  for (const entry of history.entries) {
    if (entry.fingerprint) seen.add(entry.fingerprint);
    if (entry.bank && (entry.bank === "notice") === (statement.bank === "notice")) linked.add(entry.expenseId);
    const day = byDate.get(entry.date) ?? new Map<number, BankEntry>();
    day.set(entry.expenseId, entry);
    const name = entry.merchant || entry.comment;
    const seller = label(matchMerchant(name)?.name ?? entry.merchant ?? "");
    if (seller || !sellers.has(entry.expenseId)) sellers.set(entry.expenseId, seller);
    byDate.set(entry.date, day);
  }
  const eligible = new Set<BankCandidate>();
  const exactReceiptLinks = new Set<BankCandidate>();
  for (const candidate of rows) {
    if (seen.has(candidate.fingerprint)) {
      candidate.state = "duplicate";
      candidate.reason = t("bank-match.transactionAlreadyRecorded");
      continue;
    }
    seen.add(candidate.fingerprint);
    if (candidate.state === "refund") continue;
    if (candidate.state === "new") eligible.add(candidate);

    const { row, category, merchant } = candidate;
    const sellerName = label(merchant);
    const day = byDate.get(row.date);
    if (!day) continue;
    const sameSeller: BankEntry[] = [];
    const equal: BankEntry[] = [];
    let possible = false;
    for (const entry of day.values()) {
      if (row.time && entry.time && !row.time.startsWith(entry.time) && !entry.time.startsWith(row.time)) continue;
      const name = sellers.get(entry.expenseId);
      const seller = name === sellerName || label(entry.comment) === sellerName;
      const unknownNotice = statement.bank === "notice" && !category && !name && !entry.comment &&
        entry.amountKopecks === row.amountKopecks;
      if (!seller && !unknownNotice && category !== entry.category) {
        if (row.amountKopecks === entry.amountKopecks) possible = true;
        continue;
      }
      possible = true;
      if (entry.amountKopecks !== row.amountKopecks || linked.has(entry.expenseId)) continue;
      if (name && !seller) continue;
      equal.push(entry);
      if (seller) sameSeller.push(entry);
    }
    const matches = sameSeller.length ? sameSeller : equal;
    if (matches.length === 1) {
      const entry = matches[0]!;
      linked.add(entry.expenseId);
      if (statement.bank !== "notice" && entry.receipt && category === entry.category && candidate.state === "new") {
        exactReceiptLinks.add(candidate);
      }
      candidate.state = "matched";
      candidate.existing = entry;
      candidate.category ??= entry.category;
      candidate.reason = t("bank-match.anExpenseForThisAmountAlreadyExists");
    } else if (possible) {
      candidate.state = "review";
      candidate.reason = matches.length > 1 ? t("bank-match.severalSimilarEntries") : t("bank-match.aSimilarExpenseExistsOnThisDate");
    }
  }
  if (statement.bank !== "notice") {
    const proposals = new Map<BankCandidate, BankEntry[]>();
    const claims = new Map<number, number>();
    for (const candidate of eligible) {
      const { row, category, merchant } = candidate;
      const matches = [];
      for (let offset = -receiptDateWindow; offset <= receiptDateWindow; offset++) {
        const day = byDate.get(shiftBankDate(row.date, offset));
        for (const entry of day?.values() ?? []) {
          if (!entry.receipt || entry.category !== category || entry.amountKopecks !== row.amountKopecks) continue;
          const seller = sellers.get(entry.expenseId);
          if (seller && seller !== label(merchant)) continue;
          matches.push(entry);
          claims.set(entry.expenseId, (claims.get(entry.expenseId) ?? 0) + 1);
        }
      }
      if (candidate.state === "new" || exactReceiptLinks.has(candidate)) proposals.set(candidate, matches);
    }
    for (const [candidate, matches] of proposals) {
      if (!matches.length) continue;
      const [entry] = matches;
      if (matches.length !== 1 || !entry || claims.get(entry.expenseId) !== 1 ||
          (linked.has(entry.expenseId) && candidate.existing?.expenseId !== entry.expenseId)) {
        candidate.state = "review";
        candidate.existing = undefined;
        candidate.reason = t("bank-match.severalTransactionsOrExpensesCouldMatch");
        continue;
      }
      candidate.state = "matched";
      candidate.existing = entry;
      candidate.autoLink = true;
      candidate.reason = candidate.row.date === entry.date
        ? t("bank-match.yourLogHasAReceiptForThisAmount")
        : t("bank-match.yourLogHasAReceiptForThisAmount2");
    }
  }
  flagRefunds(rows);
  return rows;
}
