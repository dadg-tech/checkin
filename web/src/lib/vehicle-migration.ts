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
const categories = new Set(["service", "parking", "wash", "insurance", "tires", "other"]);
const knownCosts = new Map([
  ["maintenance", "service"], ["repair", "service"], ["service", "service"],
  ["parking", "parking"], ["wash", "wash"], ["insurance", "insurance"], ["tires", "tires"],
]);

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

export function migrateVehicleCsv(text: string, options: MigrationOptions): MigrationResult {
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
  const result = (): MigrationResult => ({
    csv: failed ? null : rows.join("\r\n") + "\r\n", diagnostics, count: Math.max(0, rows.length - 1), totalMinor,
  });
  if (!isCurrency(options.currency) || !["km","mi"].includes(options.distance) ||
      !["l","us-gal","imp-gal"].includes(options.volume) || !["mdy","dmy","ymd"].includes(options.dateOrder) ||
      ![".",","].includes(options.decimal) || ![",",";","\t"].includes(options.delimiter) ||
      !["fuelio","lubelogger-fuel","lubelogger-service","lubelogger-repair","lubelogger-upgrade"].includes(options.source)) {
    error("invalid-options");
    return result();
  }
  const encoder = new TextEncoder();
  if (text.length > maxBytes || encoder.encode(text).length > maxBytes || /[\0\uFFFD]/.test(text)) {
    error("invalid-size-or-encoding");
    return result();
  }
  rows.push("date,category,amount_" + options.currency.toLowerCase() + ",liters,odometer_km,comment,is_full_tank,missed_previous,tank_status");
  const fuelio = options.source === "fuelio";
  let section = fuelio ? "" : options.source === "lubelogger-fuel" ? "log" : "costs";
  const seen = new Set<string>();
  const costNames = new Map<string,string>();
  let header: string[] = [];
  let vehicle = false;
  let transactions = 0;
  const handled = new Set([
    "date", "odometer", "fuelconsumed", "cost", "isfilltofull", "missedfuelup", "notes", "description",
    "price", "full", "missed", "costtitle", "odo", "costtypeid", "istemplate", "tanknumber",
    "remindodo", "repeatodo", "repeatmonths", "idr", "flag", "read", "reminddate",
  ]);
  const unitLabels = new Map([
    ["odo (mi)", "mi"], ["odo (km)", "km"], ["fuel (us gallons)", "us-gal"],
    ["fuel (uk gallons)", "imp-gal"], ["fuel (imperial gallons)", "imp-gal"],
    ["fuel (liters)", "l"], ["fuel (litres)", "l"], ["fuel (l)", "l"],
  ]);
  try {
    for (const cells of csvRecords(text.replace(/^\uFEFF/, ""), options.delimiter)) {
      record++;
      if (record > 12000) { error("too-many-records"); break; }
      if (fuelio && cells[0]?.startsWith("##") && cells.slice(1).every(cell => !cell)) {
        if (section && !header.length) { error("missing-header"); break; }
        section = cells[0].slice(2).trim().toLowerCase();
        if (!["vehicle","log","costcategories","costs"].includes(section) || seen.has(section)) {
          error("unsupported-or-repeated-section"); break;
        }
        seen.add(section);
        header = [];
        continue;
      }
      if (!section) { error("expected-fuelio-section"); break; }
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
        const required = section === "vehicle" ? ["name"] :
          section === "costcategories" ? ["costtypeid","name"] :
          fuel ? ["date","odometer","fuelconsumed",fuelio ? "price" : "cost"] :
          fuelio ? ["date","cost","costtypeid"] : ["date","description","cost"];
        if (!header.every(Boolean) || new Set(header).size !== header.length || required.some(k => !header.includes(k))) {
          error("invalid-header"); break;
        }
        if (header.some(h => /currency|^ccy(?:code)?$|^валют/u.test(h.normalize("NFKC").toLowerCase().replace(/[\s_.-]+/gu, "")))) {
          error("explicit-source-currency"); break;
        }
        if (header.includes("startingsoc") || header.includes("endingsoc")) { error("electric-vehicle"); break; }
        if (failed) break;
        continue;
      }
      if (cells.length !== header.length) { error("column-count"); continue; }
      const get = (name: string) => cells[header.indexOf(name)] ?? "";
      if (section === "vehicle") {
        if (vehicle || (get("tankcount") && get("tankcount") !== "1")) { error("multiple-vehicles-or-tanks"); break; }
        vehicle = true;
        const format = get("importcsvdateformat").toLowerCase().replace(/[^ymd]/g, "").replace(/(.)\1+/g, "$1");
        if (format && format !== options.dateOrder) { error("date-order-mismatch"); break; }
        warn("vehicle-metadata-excluded");
        continue;
      }
      if (section === "costcategories") {
        const id = get("costtypeid");
        if (!id || !get("name") || costNames.has(id)) error("invalid-category-table");
        else costNames.set(id, get("name"));
        continue;
      }
      if (++transactions > 10000) { error("too-many-transactions"); break; }
      if (fuelio && !vehicle) { error("missing-vehicle"); break; }
      if (get("tanknumber") && get("tanknumber") !== "1") { error("multiple-vehicles-or-tanks"); continue; }
      if (get("istemplate") && flag(get("istemplate")) !== "0") { error("recurring-template"); continue; }
      const date = dateValue(get("date"), options.dateOrder);
      if (!date) { error("invalid-date"); continue; }
      const rawCost = get(fuel && fuelio ? "price" : "cost");
      const minor = scaled(rawCost, options.decimal, 100n);
      if (!minor || minor > 10_000_000_000 || /[.,]\d\d\d/.test(rawCost)) { error("invalid-total-cost"); continue; }
      const odo = get(fuelio && !fuel ? "odo" : "odometer");
      const km = options.distance === "mi" ? scaled(odo, options.decimal, 1609344n, 1000000n) : scaled(odo, options.decimal, 1n);
      if (odo && (km === null || km > 9999999)) { error("invalid-odometer"); continue; }
      if (!km) warn("odometer-omitted");
      let liters = "", full = "", missed = "", category = "service";
      if (fuel) {
        category = "fuel";
        const multiplier = {l: 1000000000n, "us-gal": 3785411784n, "imp-gal": 4546090000n}[options.volume];
        const ml = scaled(get("fuelconsumed"), options.decimal, multiplier, 1000000n);
        if (!ml || ml > 9999999) { error("invalid-volume"); continue; }
        liters = (ml / 1000).toFixed(3);
        const f = flag(get(fuelio ? "full" : "isfilltofull"));
        const m = flag(get(fuelio ? "missed" : "missedfuelup"));
        if (f === null || m === null) { error("invalid-fuel-flags"); continue; }
        full = f;
        missed = m;
      } else if (fuelio) {
        const name = costNames.get(get("costtypeid"));
        if (!name) { error("missing-category"); continue; }
        const custom = options.categoryMap && Object.hasOwn(options.categoryMap, name) ? options.categoryMap[name] : undefined;
        category = custom ?? knownCosts.get(name.toLowerCase()) ?? "";
        if (!categories.has(category)) { error("unmapped-category", name); continue; }
      }
      const title = get(fuelio ? "costtitle" : "description");
      const comment = [title, get("notes")].filter(Boolean).join(" — ");
      if (Array.from(comment).length > 500) { error("comment-too-long"); continue; }
      if (header.some((h,i) => !handled.has(h) && cells[i] && !(h === "fueltype" && cells[i] === "0"))) warn("metadata-excluded");
      if (!fuel && ["flag","remindodo","repeatodo","repeatmonths","idr","reminddate"].some(k => get(k) && get(k)!=="0")) warn("reminders-excluded");
      rows.push([date,category,(minor / 100).toFixed(2),liters,km || "",'"'+comment.replaceAll('"','""')+'"',full,missed,fuel && !full ? "unknown" : ""].join(","));
      totalMinor += minor;
    }
  } catch {
    error("invalid-csv");
  }
  if (section && !header.length) error("missing-header");
  if (!failed && !transactions) error("no-transactions");
  if (!failed && encoder.encode(rows.join("\r\n") + "\r\n").length > maxBytes) error("output-too-large");
  return result();
}
