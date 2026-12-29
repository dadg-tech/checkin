import { csvRecords } from "./bank-csv.ts";
import { isValidIsoDate } from "./date.ts";
import { isCurrency } from "./exchange.ts";

export interface MigrationOptions {
  source: "fuelio" | "lubelogger-fuel" | "lubelogger-service" | "lubelogger-repair" | "lubelogger-upgrade";
  dateOrder: "ymd" | "mdy" | "dmy";
  decimal: "." | ",";
  delimiter: "," | ";" | "\t";
  distance: "km" | "mi";
  volume: "l" | "us-gal" | "imp-gal";
  currency: string;
  categoryMap?: Record<string, string>;
}

export interface MigrationDiagnostic {
  record: number;
  severity: "warning" | "error";
  code: string;
  categoryName?: string;
}

export interface MigrationResult {
  csv: string | null;
  diagnostics: MigrationDiagnostic[];
  count: number;
  totalMinor: number;
}

const maxBytes = 5 * 1024 * 1024;
const asyncChunkRows = 400;
const categories = new Set(["service", "parking", "wash", "insurance", "tires", "other"]);
const knownCosts = new Map([
  ["maintenance", "service"], ["repair", "service"], ["service", "service"],
  ["parking", "parking"], ["wash", "wash"], ["insurance", "insurance"], ["tires", "tires"],
]);
const handled = new Set([
  "date", "odometer", "fuelconsumed", "cost", "isfilltofull", "missedfuelup", "notes", "description",
  "price", "full", "missed", "costtitle", "odo", "costtypeid", "istemplate", "tanknumber",
  "remindodo", "repeatodo", "repeatmonths", "idr", "flag", "read", "reminddate",
]);
const reminderNames = new Set(["flag", "remindodo", "repeatodo", "repeatmonths", "idr", "reminddate"]);
const unitLabels = new Map([
  ["odo (mi)", "mi"], ["odo (km)", "km"], ["fuel (us gallons)", "us-gal"],
  ["fuel (uk gallons)", "imp-gal"], ["fuel (imperial gallons)", "imp-gal"],
  ["fuel (liters)", "l"], ["fuel (litres)", "l"], ["fuel (l)", "l"],
]);

function utf8Exceeds(text: string, limit: number): boolean {
  if (text.length > limit) return true;
  let bytes = 0;
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if (code <= 0x7f) bytes += 1;
    else if (code <= 0x7ff) bytes += 2;
    else if (code >= 0xd800 && code <= 0xdbff && i + 1 < text.length) {
      const next = text.charCodeAt(i + 1);
      if (next >= 0xdc00 && next <= 0xdfff) {
        bytes += 4;
        i++;
      } else {
        bytes += 3;
      }
    } else {
      bytes += 3;
    }
    if (bytes > limit) return true;
  }
  return false;
}

function yieldToMain(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

// Units are scaled integers. Round converted distance and volume once, at the destination precision.
function scaled(raw: string, decimal: string, multiplier: bigint, divisor = 1n): number | null {
  if (!/^\d{1,10}([.,]\d{1,8})?$/.test(raw) || raw.includes(decimal === "." ? "," : ".")) return null;
  const [whole, fraction = ""] = raw.split(decimal);
  const denominator = divisor * 10n ** BigInt(fraction.length);
  return Number((BigInt(whole + fraction) * multiplier + denominator / 2n) / denominator);
}

function dateValue(raw: string, order: MigrationOptions["dateOrder"]): string | null {
  const match = /^(\d{1,4})([./-])(\d{1,2})\2(\d{1,4})(?:[ T]\d{1,2}:\d{2}(?::\d{2})?(?: [AP]M)?)?$/i.exec(raw);
  if (!match) return null;
  const fields = [match[1]!, match[3]!, match[4]!];
  const year = fields[order.indexOf("y")]!;
  const month = fields[order.indexOf("m")]!;
  const day = fields[order.indexOf("d")]!;
  if (year.length !== 4 || day.length > 2) return null;
  const iso = [year, month.padStart(2, "0"), day.padStart(2, "0")].join("-");
  return isValidIsoDate(iso) ? iso : null;
}

function flag(raw: string) {
  if (!raw) return "";
  if (/^(1|true)$/i.test(raw)) return "1";
  if (/^(0|false)$/i.test(raw)) return "0";
  return null;
}

function fuelioHeaders(header: string[]): string[] {
  return header.map(field => field.toLowerCase().replace(/\s*\(optional\)$/, ""));
}

function createVehicleCsvMigrator(text: string, options: MigrationOptions) {
  const diagnostics: MigrationDiagnostic[] = [];
  let record = 0;
  let totalMinor = 0;
  let failed = false;
  const rows: string[] = [];
  function error(code: string, categoryName?: string) {
    failed = true;
    diagnostics.push({ record, severity: "error", code, ...(categoryName && { categoryName }) });
  }
  function warn(code: string) {
    diagnostics.push({ record, severity: "warning", code });
  }
  const makeResult = (csv: string | null): MigrationResult => ({
    csv, diagnostics, count: Math.max(0, rows.length - 1), totalMinor,
  });

  if (!isCurrency(options.currency) || !["km","mi"].includes(options.distance) ||
      !["l","us-gal","imp-gal"].includes(options.volume) || !["mdy","dmy","ymd"].includes(options.dateOrder) ||
      ![".",","].includes(options.decimal) || ![",",";","\t"].includes(options.delimiter) ||
      !["fuelio","lubelogger-fuel","lubelogger-service","lubelogger-repair","lubelogger-upgrade"].includes(options.source)) {
    error("invalid-options");
    return { done: true as const, earlyResult: makeResult(null) };
  }
  if (utf8Exceeds(text, maxBytes) || /[\0\uFFFD]/.test(text)) {
    error("invalid-size-or-encoding");
    return { done: true as const, earlyResult: makeResult(null) };
  }

  rows.push("date,category,amount_" + options.currency.toLowerCase() + ",liters,odometer_km,comment,is_full_tank,missed_previous,tank_status");
  const fuelio = options.source === "fuelio";
  let section = fuelio ? "" : options.source === "lubelogger-fuel" ? "log" : "costs";
  const seen = new Set<string>();
  const costNames = new Map<string,string>();
  let header: string[] = [];
  let headerIndex = new Map<string, number>();
  let metadataCols: Array<{ index: number; isFuelType: boolean }> = [];
  let reminderCols: number[] = [];
  let vehicle = false;
  let transactions = 0;

  function processRow(cells: string[]): boolean {
    record++;
    if (record > 12000) { error("too-many-records"); return false; }
    if (fuelio && cells[0]?.startsWith("##") && cells.slice(1).every(cell => !cell)) {
      if (section && !header.length) { error("missing-header"); return false; }
      section = cells[0].slice(2).trim().toLowerCase();
      if (!["vehicle","log","costcategories","costs"].includes(section) || seen.has(section)) {
        error("unsupported-or-repeated-section"); return false;
      }
      seen.add(section);
      header = [];
      headerIndex = new Map();
      metadataCols = [];
      reminderCols = [];
      return true;
    }
    if (!section) { error("expected-fuelio-section"); return false; }
    const fuel = section === "log";
    if (!header.length) {
      header = fuelio ? fuelioHeaders(cells) : cells.map(value => value.toLowerCase());
      if (fuelio && fuel) {
        header = header.map(name => {
          if (name === "data") return "date";
          if (!/^(odo|fuel)\s*\(/.test(name)) return name;
          const distance = name.startsWith("odo");
          if (unitLabels.get(name) !== (distance ? options.distance : options.volume)) error("unit-mismatch");
          return distance ? "odometer" : "fuelconsumed";
        });
      }
      headerIndex = new Map();
      metadataCols = [];
      reminderCols = [];
      for (let i = 0; i < header.length; i++) {
        const col = header[i]!;
        headerIndex.set(col, i);
        if (!handled.has(col)) metadataCols.push({ index: i, isFuelType: col === "fueltype" });
        if (reminderNames.has(col)) reminderCols.push(i);
      }
      const required = section === "vehicle" ? ["name"] :
        section === "costcategories" ? ["costtypeid","name"] :
        fuel ? ["date","odometer","fuelconsumed",fuelio ? "price" : "cost"] :
        fuelio ? ["date","cost","costtypeid"] : ["date","description","cost"];
      if (!header.every(Boolean) || headerIndex.size !== header.length || required.some(k => !headerIndex.has(k))) {
        error("invalid-header"); return false;
      }
      if (header.some(h => /currency|^ccy(?:code)?$|валют/u.test(h.normalize("NFKC").toLowerCase().replace(/[\s_.-]+/gu, "")))) {
        error("explicit-source-currency"); return false;
      }
      if (headerIndex.has("startingsoc") || headerIndex.has("endingsoc")) { error("electric-vehicle"); return false; }
      return !failed;
    }
    if (cells.length !== header.length) { error("column-count"); return true; }
    const get = (name: string) => {
      const idx = headerIndex.get(name);
      return idx === undefined ? "" : (cells[idx] ?? "");
    };
    if (section === "vehicle") {
      if (vehicle || (get("tankcount") && get("tankcount") !== "1")) { error("multiple-vehicles-or-tanks"); return false; }
      vehicle = true;
      const format = get("importcsvdateformat").toLowerCase().replace(/[^ymd]/g, "").replace(/(.)\1+/g, "$1");
      if (format && format !== options.dateOrder) { error("date-order-mismatch"); return false; }
      warn("vehicle-metadata-excluded");
      return true;
    }
    if (section === "costcategories") {
      const id = get("costtypeid");
      if (!id || !get("name") || costNames.has(id)) error("invalid-category-table");
      else costNames.set(id, get("name"));
      return true;
    }
    if (++transactions > 10000) { error("too-many-transactions"); return false; }
    if (fuelio && !vehicle) { error("missing-vehicle"); return false; }
    if (get("tanknumber") && get("tanknumber") !== "1") { error("multiple-vehicles-or-tanks"); return true; }
    if (get("istemplate") && flag(get("istemplate")) !== "0") { error("recurring-template"); return true; }
    const date = dateValue(get("date"), options.dateOrder);
    if (!date) { error("invalid-date"); return true; }
    const rawCost = get(fuel && fuelio ? "price" : "cost");
    const minor = scaled(rawCost, options.decimal, 100n);
    if (!minor || minor > 10_000_000_000 || /[.,]\d\d\d/.test(rawCost)) { error("invalid-total-cost"); return true; }
    const odo = get(fuelio && !fuel ? "odo" : "odometer");
    const km = options.distance === "mi" ? scaled(odo, options.decimal, 1609344n, 1000000n) : scaled(odo, options.decimal, 1n);
    if (odo && (km === null || km > 9999999)) { error("invalid-odometer"); return true; }
    if (!km) warn("odometer-omitted");
    let liters = "", full = "", missed = "", category = "service";
    if (fuel) {
      category = "fuel";
      const multiplier = {l: 1000000000n, "us-gal": 3785411784n, "imp-gal": 4546090000n}[options.volume];
      const ml = scaled(get("fuelconsumed"), options.decimal, multiplier, 1000000n);
      if (!ml || ml > 9999999) { error("invalid-volume"); return true; }
      liters = (ml / 1000).toFixed(3);
      const f = flag(get(fuelio ? "full" : "isfilltofull"));
      const m = flag(get(fuelio ? "missed" : "missedfuelup"));
      if (f === null || m === null) { error("invalid-fuel-flags"); return true; }
      full = f;
      missed = m;
    } else if (fuelio) {
      const name = costNames.get(get("costtypeid"));
      if (!name) { error("missing-category"); return true; }
      const custom = options.categoryMap && Object.hasOwn(options.categoryMap, name) ? options.categoryMap[name] : undefined;
      category = custom ?? knownCosts.get(name.toLowerCase()) ?? "";
      if (!categories.has(category)) { error("unmapped-category", name); return true; }
    }
    const title = get(fuelio ? "costtitle" : "description");
    const comment = [title, get("notes")].filter(Boolean).join(" — ");
    if (Array.from(comment).length > 500) { error("comment-too-long"); return true; }
    if (metadataCols.some(({ index, isFuelType }) => cells[index] && !(isFuelType && cells[index] === "0"))) warn("metadata-excluded");
    if (!fuel && reminderCols.some(index => cells[index] && cells[index] !== "0")) warn("reminders-excluded");
    rows.push([date,category,(minor / 100).toFixed(2),liters,km || "",'"'+comment.replaceAll('"','""')+'"',full,missed,fuel && !full ? "unknown" : ""].join(","));
    totalMinor += minor;
    return true;
  }

  function fail(code: string) {
    error(code);
  }

  function finalize(): MigrationResult {
    if (section && !header.length) error("missing-header");
    if (!failed && !transactions) error("no-transactions");
    if (failed) return makeResult(null);
    const csv = rows.join("\r\n") + "\r\n";
    if (utf8Exceeds(csv, maxBytes)) {
      error("output-too-large");
      return makeResult(null);
    }
    return makeResult(csv);
  }

  const source = text.startsWith("\uFEFF") ? text.slice(1) : text;
  return { done: false as const, source, processRow, fail, finalize };
}

export function migrateVehicleCsv(text: string, options: MigrationOptions): MigrationResult {
  const migrator = createVehicleCsvMigrator(text, options);
  if (migrator.done) return migrator.earlyResult;
  try {
    for (const cells of csvRecords(migrator.source, options.delimiter)) {
      if (!migrator.processRow(cells)) break;
    }
  } catch {
    migrator.fail("invalid-csv");
  }
  return migrator.finalize();
}

export async function migrateVehicleCsvAsync(
  text: string,
  options: MigrationOptions,
  signal?: AbortSignal,
): Promise<MigrationResult | null> {
  if (signal?.aborted) return null;
  const migrator = createVehicleCsvMigrator(text, options);
  if (migrator.done) return migrator.earlyResult;
  let processed = 0;
  try {
    for (const cells of csvRecords(migrator.source, options.delimiter)) {
      if (signal?.aborted) return null;
      if (!migrator.processRow(cells)) break;
      if (++processed % asyncChunkRows === 0) {
        await yieldToMain();
        if (signal?.aborted) return null;
      }
    }
  } catch {
    migrator.fail("invalid-csv");
  }
  if (signal?.aborted) return null;
  return migrator.finalize();
}
