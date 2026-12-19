import type { CsvConfirmation, CsvPreviewResponse, Expense } from "@shared/types";
import { z } from "zod";
import { isValidIsoDate } from "./date.ts";
import { convertedMinor, currencies } from "./exchange.ts";

export const journalByteLimit = 8 * 1024 * 1024;
const csvByteLimit = 5 * 1024 * 1024;
const maxRows = 10_000;
const bytes = new TextEncoder();
const currency = z.enum(currencies);
const count = z.number().int().nonnegative();
const line = z.strictObject({
  kind: z.enum(["part", "work", "material", "other"]),
  name: z.string(),
  quantity: z.number().positive(),
  unit: z.string().optional(),
  unitPriceKopecks: count.optional(),
  amountKopecks: count,
});
const entry = z.strictObject({
  date: z.string().refine(isValidIsoDate),
  datePrecision: z.enum(["day", "month"]),
  category: z.enum(["fuel", "service", "wash", "parking", "insurance", "tires", "other"]),
  subcategory: z.string(),
  amountKopecks: count.positive().max(10_000_000_000),
  litersMl: count.positive().max(9_999_999).nullable(),
  odometerKm: count.nullable(),
  tankStatus: z.enum(["full", "partial", "unknown"]),
  missedPrevious: z.boolean(),
  comment: z.string(),
  source: z.enum(["manual", "qr", "photo", "voice", "sber", "tbank", "alfa", "vtb", "ozon", "yandex_pay", "raiffeisen", "notice", "bank"]),
  lineItems: z.array(line).max(100),
  exchange: z.strictObject({ currency, amountMinor: count.positive(), rateMicros: count.positive() }).optional(),
}).refine(row => (!row.exchange || convertedMinor(row.exchange) === row.amountKopecks)
  && (row.datePrecision === "day" || row.date.endsWith("-01"))
  && (row.category === "fuel" || (row.litersMl === null && row.tankStatus === "full" && !row.missedPrevious)));
const payloadSchema = z.strictObject({
  format: z.literal("checkin-owner-expenses"),
  version: z.literal(1),
  currency,
  omitted: z.strictObject({
    otherAuthors: count, refundRows: count, attachments: count, links: count, externalIds: count,
  }),
  entries: z.array(entry).max(maxRows),
});
const envelope = z.strictObject({ payload: z.unknown(), sha256: z.string().regex(/^[0-9a-f]{64}$/) });
export type JournalPayload = z.infer<typeof payloadSchema>;
export class TransferError extends Error {
  readonly reason: "size" | "format" | "checksum" | "currency" | "preview" | "secure";
  constructor(reason: TransferError["reason"]) {
    super(reason);
    this.reason = reason;
  }
}

async function digest(payload: unknown) {
  if (!globalThis.crypto?.subtle) throw new TransferError("secure");
  const hash = await crypto.subtle.digest("SHA-256", bytes.encode(JSON.stringify(payload)));
  return Array.from(new Uint8Array(hash), byte => byte.toString(16).padStart(2, "0")).join("");
}

function validate(payload: unknown): JournalPayload {
  if (!payload || typeof payload !== "object" || !("entries" in payload) || !Array.isArray(payload.entries)) {
    throw new TransferError("format");
  }
  if (payload.entries.length > maxRows ||
      payload.entries.some(row => Array.isArray(row?.lineItems) && row.lineItems.length > 100)) {
    throw new TransferError("size");
  }
  const parsed = payloadSchema.safeParse(payload);
  if (!parsed.success) throw new TransferError("format");
  return parsed.data;
}

export async function packJournal(items: Expense[], ownerId: number, ledger: string) {
  if (!Number.isSafeInteger(ownerId) || ownerId <= 0) throw new TransferError("format");
  const omitted = { otherAuthors: 0, refundRows: 0, attachments: 0, links: 0, externalIds: 0 };
  // Omitting a refund alone would overstate the amount spent on its purchase.
  const refunded = new Set(items.flatMap(e => e.refundOfExpenseId ? [e.refundOfExpenseId] : []));
  const entries = [];
  for (const e of items) {
    if (e.createdBy?.id !== ownerId) { omitted.otherAuthors++; continue; }
    if (e.isRefund || e.refundOfExpenseId != null || e.refundReason || refunded.has(e.id)) {
      omitted.refundRows++;
      continue;
    }
    if ((e.ledgerCurrency || "RUB") !== ledger) throw new TransferError("currency");
    omitted.attachments += e.attachmentCount;
    omitted.links += e.links?.length ?? 0;
    if (e.externalTransactionId) omitted.externalIds++;
    entries.push({
      date: e.date,
      datePrecision: e.datePrecision ?? "day",
      category: e.category,
      subcategory: e.subcategory ?? "",
      amountKopecks: e.amountKopecks,
      litersMl: e.liters == null ? null : Math.round(e.liters * 1000),
      odometerKm: e.odometerKm,
      tankStatus: e.tankStatus || (e.category !== "fuel" || e.isFullTank ? "full" : "partial"),
      missedPrevious: e.missedPrevious,
      comment: e.comment,
      source: e.source,
      lineItems: e.lineItems ?? [],
      ...(e.exchange ? { exchange: e.exchange } : {}),
    });
    if (entries.length > maxRows) throw new TransferError("size");
  }
  const payload = validate({ format: "checkin-owner-expenses", version: 1, currency: ledger, omitted, entries });
  const file = new File([JSON.stringify({ payload, sha256: await digest(payload) })], "checkin-journal-v1.json", { type: "application/json" });
  if (file.size > journalByteLimit) throw new TransferError("size");
  if (payload.entries.length) journalCsv(payload);
  return { file, payload };
}

export async function openJournal(file: Blob, ledger: string) {
  if (file.size > journalByteLimit) throw new TransferError("size");
  let parsed: unknown;
  try {
    parsed = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(await file.arrayBuffer()));
  } catch {
    throw new TransferError("format");
  }
  const archive = envelope.safeParse(parsed);
  if (!archive.success) throw new TransferError("format");
  if (await digest(archive.data.payload) !== archive.data.sha256) throw new TransferError("checksum");
  const payload = validate(archive.data.payload);
  if (!payload.entries.length) throw new TransferError("format");
  if (payload.currency !== ledger) throw new TransferError("currency");
  return { payload, csv: journalCsv(payload) };
}

function encoded(text: string) {
  return "text: " + text.replaceAll("\\", "\\\\").replaceAll("\r", "\\r").replaceAll("\0", "\\0");
}

// CSV is an internal request body only. Its fixed header never accepts source
// car, author, bank, refund, attachment or relationship identifiers.
function journalCsv(payload: JournalPayload) {
  const header = ["date", "category", "amount_" + payload.currency.toLowerCase(), "liters", "odometer_km",
    "comment", "source", "missed_previous", "checkin_comment_v1", "date_precision", "tank_status",
    "subcategory", "line_items", "checkin_details_v1", "exchange_currency", "exchange_amount_minor", "exchange_rate_micros"];
  const lines = payload.entries.map(row => [
    row.date, row.category, (row.amountKopecks / 100).toFixed(2),
    row.litersMl === null ? "" : (row.litersMl / 1000).toFixed(3), row.odometerKm,
    encoded(row.comment), row.source, row.missedPrevious, "escaped", row.datePrecision, row.tankStatus,
    encoded(row.subcategory), JSON.stringify(row.lineItems), "escaped",
    row.exchange?.currency, row.exchange?.amountMinor, row.exchange?.rateMicros,
  ].map(value => '"' + String(value ?? "").replaceAll('"', '""') + '"').join(","));
  const csv = new File([[header.join(","), ...lines].join("\n")], "checkin-journal.csv", { type: "text/csv" });
  if (csv.size > csvByteLimit) throw new TransferError("size");
  return csv;
}

export function checkPreview(preview: CsvPreviewResponse, payload: JournalPayload, carId: number) {
  if (preview.carId !== carId || !preview.token || preview.headerErrors.length || preview.invalid || preview.needsUnits ||
      preview.total !== payload.entries.length || preview.rows.length > payload.entries.length ||
      preview.ready + preview.duplicates + preview.possible !== preview.total) throw new TransferError("preview");
  const decisions: CsvConfirmation["decisions"] = {};
  let ready = 0;
  let amount = 0;
  // The CSV API returns the first eight rows and every exception. Only
  // comments and subcategories can contain literal line breaks in this CSV.
  const samples = new Map(preview.rows.map(row => [row.row, row]));
  if (samples.size !== preview.rows.length) throw new TransferError("preview");
  let lineNumber = 2;
  for (const [index, entry] of payload.entries.entries()) {
    const row = samples.get(lineNumber);
    samples.delete(lineNumber);
    lineNumber += 1 + (entry.comment.match(/\n/g)?.length ?? 0) + (entry.subcategory.match(/\n/g)?.length ?? 0);
    if (!row) {
      if (index < 8) throw new TransferError("preview");
      ready++;
      amount += entry.amountKopecks;
      continue;
    }
    const v = row.values;
    if (!v || row.status === "invalid" || v.date !== entry.date || v.amountKopecks !== entry.amountKopecks ||
        v.category !== entry.category || v.comment !== entry.comment || (v.subcategory ?? "") !== entry.subcategory ||
        v.tankStatus !== entry.tankStatus || v.datePrecision !== entry.datePrecision || v.missedPrevious !== entry.missedPrevious ||
        (v.litersMl ?? null) !== entry.litersMl || (v.odometerKm ?? 0) !== (entry.odometerKm ?? 0) ||
        v.externalTransactionId || v.refundOfExpenseId || v.refundReason) throw new TransferError("preview");
    if (row.matchRow) throw new TransferError("preview");
    if (row.status === "possible") {
      if (!row.match) throw new TransferError("preview");
      decisions[row.row] = "skip";
    }
    if (row.status === "ready") {
      ready++;
      amount += v.amountKopecks;
    }
  }
  if (samples.size || amount !== preview.totalKopecks || ready !== preview.ready || Object.keys(decisions).length !== preview.possible) {
    throw new TransferError("preview");
  }
  return decisions;
}
