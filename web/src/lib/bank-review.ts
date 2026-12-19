import type { BankEntry, BankHistory, BankItem, BankReconciliation, BankSource, ExpenseCategory } from "@shared/types";
import { cleanMerchant, isNoticeMerchant } from "./bank-notice.ts";
import type { BankCandidate, BankStatement } from "./bank-types.ts";
import { matchBankStatement, receiptDateWindow, shiftBankDate } from "./bank-match.ts";
import { currentMonthIso, daysBetweenIsoDates, formatMonthRu } from "./date.ts";

export const bankNames: Record<BankSource, string> = {
  sber: "Сбер", tbank: "Т-Банк", alfa: "Альфа-Банк", vtb: "ВТБ", ozon: "Озон Банк",
  yandex_pay: "Яндекс Пэй", raiffeisen: "Райффайзен", notice: "Уведомление",
};

function detectBankFormat(file: File, data: Uint8Array): "pdf" | "xlsx" | "csv" | null {
  if (data.byteLength >= 5 && data[0] === 0x25 && data[1] === 0x50 && data[2] === 0x44 && data[3] === 0x46 && data[4] === 0x2d) {
    return "pdf";
  }
  if (data.byteLength >= 4 && data[0] === 0x50 && data[1] === 0x4b && data[2] === 0x03 && data[3] === 0x04) {
    return "xlsx";
  }
  switch (file.name.split(".").at(-1)?.toLowerCase()) {
    case "pdf": return "pdf";
    case "xlsx": return "xlsx";
    case "csv": case "txt": return "csv";
  }
  const hasNull = data.subarray(0, Math.min(data.byteLength, 2048)).includes(0);
  if (!hasNull && data.byteLength > 0) return "csv";
  return null;
}

export async function readBankFile(file: File): Promise<BankStatement> {
  if (file.size > 10 * 1024 * 1024) throw new Error("Файл больше 10 МБ. Скачайте выписку за один месяц и загрузите снова.");
  const data = new Uint8Array(await file.arrayBuffer());
  switch (detectBankFormat(file, data)) {
    case "csv": return (await import("./bank-csv.ts")).parseBankCsv(data);
    case "xlsx": return (await import("./bank-xlsx.ts")).parseBankXlsx(data);
    case "pdf": return (await import("./bank-pdf.ts")).parseBankPdf(data);
    default: throw new Error("Не удалось распознать формат выписки. Скачайте исходный файл из приложения банка без изменений.");
  }
}

export type BankChoice = {
  selected: boolean;
  link: boolean;
  category?: ExpenseCategory;
  merchant: string;
  remember: boolean;
};

export type ReviewRow = BankChoice & { candidate: BankCandidate; index: number };

export function statementRange({ bank, rows }: BankStatement, month?: string) {
  if (month) {
    rows = rows.filter((row) => row.date.startsWith(month));
    if (!rows.length) throw new Error(`В выписке нет покупок за ${formatMonthRu(month).toLowerCase()}. Выберите другой файл.`);
  }
  if (!rows.length) throw new Error("В выписке не нашлось завершённых покупок в рублях.");
  let from = rows[0]!.date;
  let to = from;
  for (const { date } of rows) {
    if (date < from) from = date;
    if (date > to) to = date;
  }
  if (bank === "notice") return { from, to };
  const end = new Date(Date.UTC(Number(to.slice(0, 4)), Number(to.slice(5, 7)), 0));
  return {
    from: [from.slice(0, 7) + "-01", shiftBankDate(from, -receiptDateWindow)].sort()[0]!,
    to: [end.toISOString().slice(0, 10), shiftBankDate(to, receiptDateWindow)].sort()[1]!,
  };
}

export async function prepareReview(statement: BankStatement, history: BankHistory, month?: string) {
  // Match the full file first so a refund in the next month still flags the purchase.
  const candidates = (await matchBankStatement(statement, history))
    .filter(({ row }) => !month || row.date.startsWith(month));
  const rows: ReviewRow[] = candidates.map((candidate, index) => ({
    candidate, index, selected: candidate.state === "new" || candidate.autoLink === true, link: !!candidate.existing,
    category: candidate.category, merchant: candidate.merchant, remember: false,
  }));
  const months = new Set(rows.map(({ candidate }) => candidate.row.date.slice(0, 7)));
  const seen = new Map(candidates.map((candidate) => [candidate.fingerprint, candidate]));
  const existing = new Map<string, string>();
  const remaining = new Map<number, BankEntry>();
  for (const entry of history.entries) {
    if (months.has(entry.date.slice(0, 7))) remaining.set(entry.expenseId, entry);
  }
  for (const entry of history.entries) {
    if (!entry.fingerprint) continue;
    const candidate = seen.get(entry.fingerprint);
    if (!candidate) continue;
    remaining.delete(entry.expenseId);
    const { row } = candidate;
    if (entry.bank !== statement.bank || row.direction !== "debit") continue;
    const gap = Math.abs(daysBetweenIsoDates(entry.date, row.date) ?? Infinity);
    if ((gap === 0 || (entry.receipt && gap <= receiptDateWindow)) && entry.amountKopecks === row.amountKopecks) {
      existing.set(row.date.slice(0, 7), entry.fingerprint);
    } else {
      // The fingerprint belongs to the original payment. A later edit must
      // stay visible for review without offering to import that payment again.
      candidate.state = "changed";
      candidate.existing = entry;
      candidate.reason = "Дата или сумма в журнале изменилась. Проверьте запись перед сверкой.";
    }
  }
  for (const { existing } of candidates) if (existing) remaining.delete(existing.expenseId);
  return {
    bank: statement.bank, skipped: statement.skipped, warnings: statement.warnings,
    rows, months: [...months].sort().reverse(), remaining: [...remaining.values()],
    existing, revisions: history.monthRevisions,
  };
}

export type BankReview = Awaited<ReturnType<typeof prepareReview>>;

export function reconciliationForMonth(review: BankReview, month: string, items: BankItem[]): BankReconciliation | undefined {
  if (!review.months.includes(month) || month > currentMonthIso() || review.bank === "notice" || review.warnings.length) return;
  if (review.rows.some(({ candidate }) => candidate.state === "changed" && candidate.row.date.startsWith(month))) return;
  const revision = review.revisions?.[month] ?? 0;
  if (items.length) return { month, revision };
  const existingFingerprint = review.existing.get(month);
  if (existingFingerprint) return { month, revision, existingFingerprint };
}

export function summarizeSelection(bank: BankSource, rows: ReviewRow[]) {
  const items: BankItem[] = [];
  let amount = 0;
  let linked = 0;
  let error = "";
  for (const { selected, candidate, link, merchant, category, remember } of rows) {
    if (!selected || candidate.state === "duplicate" || candidate.state === "changed" || candidate.row.direction !== "debit") continue;
    const existing = link ? candidate.existing : undefined;
    const chosen = existing?.category ?? category;
    const seller = cleanMerchant(merchant);
    if (!chosen || !seller || (bank === "notice" && !isNoticeMerchant(seller))) {
      error = "Укажите продавца и категорию для всех выбранных покупок.";
      continue;
    }
    const { date, time, amountKopecks } = candidate.row;
    if (existing) linked++;
    else amount += amountKopecks;
    items.push({
      bank, fingerprint: candidate.fingerprint, date, time, amountKopecks,
      merchant: seller, category: chosen,
      ...(existing ? { linkExpenseId: existing.expenseId } : {}),
      ...(remember ? { remember: true } : {}),
    });
  }
  if (items.length > 500) error = "За один раз можно сохранить до 500 операций. Выберите один месяц или меньше покупок.";
  return { items, amount, linked, error };
}
