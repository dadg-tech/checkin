import type { ExpenseRecord, ImportRow } from "./types";

export const expenseDate = (item?: ExpenseRecord | null) =>
  item?.datePrecision === "month" ? String(item.date).slice(0, 7) : item?.date;
export const refundLabel = (item?: ExpenseRecord | null) =>
  item?.refundOfExpenseId ? "Возврат к расходу №" + item.refundOfExpenseId : "";
export const fmt = (v: unknown) => Number(v).toLocaleString("ru-RU");
export const km = (v: unknown) => (v == null ? "" : fmt(v) + " км");
export const date = (v: unknown) =>
  v ? String(v).slice(0, 10).split("-").reverse().join(".") : "";
export const join = (...v: unknown[]) => v.filter(Boolean).join(" · ");
export function money(v: unknown, currency = "RUB") {
  if (v == null) return "";
  const s = String(v);
  if (!/^-?\d+$/.test(s)) return "";
  const digits = s.replace(/^-/, "").padStart(3, "0");
  return (
    (s.startsWith("-") ? "−" : "") +
    BigInt(digits.slice(0, -2)).toLocaleString("ru-RU") +
    (digits.endsWith("00") ? "" : "," + digits.slice(-2)) +
    (currency === "RUB" ? " ₽" : " " + currency)
  );
}
export function bytes(n: unknown) {
  const value = Number(n);
  if (!Number.isFinite(value) || value < 0) return "";
  if (value < 1024) return fmt(value) + " Б";
  if (value < 1024 * 1024)
    return (value / 1024).toFixed(1).replace(".", ",") + " КБ";
  return (value / (1024 * 1024)).toFixed(1).replace(".", ",") + " МБ";
}
export function dateValid(value: string) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const time = Date.parse(value + "T00:00:00Z");
  if (!Number.isFinite(time)) return false;
  return new Date(time).toISOString().slice(0, 10) === value;
}

export function todayString() {
  const d = new Date();
  const pad = (n: number) => String(n).padStart(2, "0");
  return d.getFullYear() + "-" + pad(d.getMonth() + 1) + "-" + pad(d.getDate());
}

export function positiveInt(value: unknown, min: number, max: number) {
  const s = String(value ?? "").trim();
  if (!/^\d+$/.test(s)) return null;
  const n = Number(s);
  if (!Number.isSafeInteger(n) || n < min || n > max) return null;
  return n;
}

export function rublesToKopecks(raw: unknown) {
  const s = String(raw ?? "")
    .trim()
    .replace(",", ".");
  const m = /^(\d+)(?:\.(\d{1,2}))?$/.exec(s);
  if (!m) return null;
  const frac = (m[2] || "").padEnd(2, "0");
  try {
    const value = BigInt(m[1] ?? "") * 100n + BigInt(frac);
    return value > 0n ? value : null;
  } catch {
    return null;
  }
}

export function kopecksString(raw: unknown) {
  if (raw == null) return "";
  const s = String(raw).trim();
  return /^\d+$/.test(s) ? s : "";
}

export function kopecksToRubles(raw: unknown) {
  const s = kopecksString(raw).padStart(3, "0");
  if (!s) return "";
  return s.slice(0, -2) + "." + s.slice(-2);
}

export function amountValue(item: ExpenseRecord) {
  const raw = item && (item.amountKopecks ?? item.amount);
  return money(raw);
}

export function rawStatus(row?: ImportRow | null) {
  return String(
    row?.status ?? row?.outcome ?? (row?.error ? "invalid" : ""),
  ).toLowerCase();
}

export function summaryValue(
  data: Record<string, unknown> | null | undefined,
  key: string,
) {
  const n = Number(data?.[key]);
  return Number.isFinite(n) ? n : 0;
}

export function formatChangeValue(value: unknown) {
  if (value == null || value === "") return "—";
  if (typeof value === "boolean") return value ? "Да" : "Нет";
  if (typeof value === "object") {
    try {
      return JSON.stringify(value);
    } catch {
      return "[данные]";
    }
  }
  const text = String(value);
  return /^\d{4}-\d{2}-\d{2}/.test(text) ? date(text) : text;
}
export function safeAttachmentUrl(
  value: unknown,
  prefix: string | undefined,
): string | undefined {
  if (
    prefix &&
    typeof value === "string" &&
    value.startsWith(prefix) &&
    /^cap_[a-zA-Z0-9_-]+$/.test(value.slice(prefix.length))
  )
    return value;
}

export function errorMessage(error: unknown, fallback: string): string {
  const message = (error as { message?: string } | null | undefined)?.message;
  return message || fallback;
}
