import { t } from "./i18n.ts";
import type { PartCandidate } from "@shared/types";
import { formatDateRu } from "./date.ts";
import { currencies } from "./exchange.ts";
import { formatOdometerKm } from "./money.ts";
import type { RecurrenceMatch } from "./recurrence.ts";

export interface MasterBriefInput {
  carName: string;
  carSpec?: string;
  vin?: string;
  plate?: string;
  odometerKm?: number | null;
  symptoms: { note: string; date: string; odometerKm: number | null }[];
  questions?: string;
  tasks?: { title: string; dueDate?: string | null; dueOdometerKm?: number | null }[];
  warranties?: { title: string; endDate: string; endKm?: number | null }[];
  recurrences: { symptomNote: string; matches: RecurrenceMatch[] }[];
  parts: Pick<PartCandidate, "name" | "manufacturer" | "sku" | "zone" | "side" | "axle">[];
  stoUrl?: string;
}

const plateLookalikes = ["AА", "BВ", "EЕ", "KК", "MМ", "HН", "OО", "PР", "CС", "TТ", "YУ", "XХ"];
const identifierSeparator = String.raw`[^\p{L}\p{N}]*`;
const email = /(?<![\p{L}\p{N}._%+-])[\p{L}\p{N}._%+-]+@(?:[\p{L}\p{N}-]+\.)+(?:xn--[\p{L}\p{N}-]+|\p{L}{2,})(?![\p{L}\p{N}-])/giu;
const currency = String.raw`(?:(?:US|CA|AU|A|MX|R|HK|NZ)\$|CN¥|${currencies.join("|")}|د\.إ\.?|zł|Br|Fr\.?|грн\.?|руб(?:лей|ля|ль|\.)?|р\.|\p{Sc})`;
const hasCurrency = new RegExp(currency, "iu");
const currencyToken = new RegExp(currency, "giu");
const mileage = /(?<![\p{L}\p{N}])\p{Nd}{1,3}(?:\p{Zs}\p{Nd}{3})?\s*(?:км|km|mi|мил(?:я|и|ь|ей|ю|е|ям|ями|ях))(?![\p{L}\p{N}])/giu;
const digitChar = /^\p{Nd}$/u;
const wordChar = /^[\p{L}\p{N}]$/u;
const spaceSepChar = /^\p{Zs}$/u;
const whitespaceChar = /^\s$/u;

function nextChar(value: string, index: number): { ch: string; end: number } | undefined {
  const cp = value.codePointAt(index);
  if (cp === undefined) return undefined;
  const ch = String.fromCodePoint(cp);
  return { ch, end: index + ch.length };
}

function prevChar(value: string, index: number): { ch: string; start: number } | undefined {
  if (index <= 0) return undefined;
  const lo = value.charCodeAt(index - 1);
  if (lo >= 0xdc00 && lo <= 0xdfff && index >= 2) {
    const hi = value.charCodeAt(index - 2);
    if (hi >= 0xd800 && hi <= 0xdbff) {
      return { ch: value.slice(index - 2, index), start: index - 2 };
    }
  }
  return { ch: value.slice(index - 1, index), start: index - 1 };
}

function isSign(ch: string): boolean {
  return ch === "+" || ch === "−" || ch === "-";
}

function atLeftBoundary(value: string, index: number): boolean {
  const prev = prevChar(value, index);
  return prev === undefined || !wordChar.test(prev.ch);
}

function atRightBoundary(value: string, index: number): boolean {
  const next = nextChar(value, index);
  return next === undefined || !wordChar.test(next.ch);
}

function scanDigitsForward(value: string, start: number): { count: number; end: number } {
  let pos = start;
  let count = 0;
  while (pos < value.length) {
    const next = nextChar(value, pos);
    if (!next || !digitChar.test(next.ch)) break;
    count++;
    pos = next.end;
  }
  return { count, end: pos };
}

function scanDigitsBackward(value: string, limit: number, end: number): { count: number; start: number } {
  let pos = end;
  let count = 0;
  while (pos > limit) {
    const prev = prevChar(value, pos);
    if (!prev || prev.start < limit || !digitChar.test(prev.ch)) break;
    count++;
    pos = prev.start;
  }
  return { count, start: pos };
}

function matchDecimalForward(value: string, index: number, allowDot: boolean, allowComma: boolean): number | undefined {
  const sep = nextChar(value, index);
  if (!sep) return undefined;
  if ((allowDot && sep.ch === ".") || (allowComma && sep.ch === ",")) {
    const dec = scanDigitsForward(value, sep.end);
    if (dec.count >= 1 && dec.count <= 2 && atRightBoundary(value, dec.end)) {
      return dec.end;
    }
  }
  return undefined;
}

function scanGroupedForward(
  value: string,
  start: number,
  isSep: (ch: string) => boolean,
  minDigits: number,
  allowDotDec: boolean,
  allowCommaDec: boolean,
): number | undefined {
  let pos = start;
  let bestEnd: number | undefined;
  while (pos < value.length) {
    const sep = nextChar(value, pos);
    if (!sep || !isSep(sep.ch)) break;
    const digits = scanDigitsForward(value, sep.end);
    if (digits.count < minDigits || digits.count > 3) break;
    pos = digits.end;
    if (digits.count === 3) {
      const decEnd = matchDecimalForward(value, pos, allowDotDec, allowCommaDec);
      if (decEnd !== undefined) bestEnd = decEnd;
      else if (atRightBoundary(value, pos)) bestEnd = pos;
    }
  }
  return bestEnd;
}

function matchAmountForward(value: string, start: number): number | undefined {
  let pos = start;
  const firstChar = nextChar(value, pos);
  if (firstChar && isSign(firstChar.ch)) pos = firstChar.end;
  const first = scanDigitsForward(value, pos);
  if (first.count === 0) return undefined;
  if (first.count <= 3) {
    const sep = nextChar(value, first.end);
    let groupedEnd: number | undefined;
    if (sep?.ch === ",") {
      groupedEnd = scanGroupedForward(value, first.end, (ch) => ch === ",", 2, true, false);
    } else if (sep?.ch === ".") {
      groupedEnd = scanGroupedForward(value, first.end, (ch) => ch === ".", 3, false, true);
    } else if (sep && spaceSepChar.test(sep.ch)) {
      groupedEnd = scanGroupedForward(value, first.end, (ch) => spaceSepChar.test(ch), 3, true, true);
    }
    if (groupedEnd !== undefined) return groupedEnd;
  }
  const decEnd = matchDecimalForward(value, first.end, true, true);
  if (decEnd !== undefined) return decEnd;
  return atRightBoundary(value, first.end) ? first.end : undefined;
}

function withOptionalSign(value: string, limit: number, start: number): number | undefined {
  const prev = prevChar(value, start);
  if (prev && prev.start >= limit && isSign(prev.ch) && atLeftBoundary(value, prev.start)) {
    return prev.start;
  }
  return atLeftBoundary(value, start) ? start : undefined;
}

function scanGroupedBackward(
  value: string,
  limit: number,
  tailStart: number,
  isSep: (ch: string) => boolean,
  minInteriorDigits: number,
): number | undefined {
  let pos = tailStart;
  let bestStart: number | undefined;
  while (pos > limit) {
    const sep = prevChar(value, pos);
    if (!sep || sep.start < limit || !isSep(sep.ch)) break;
    const digits = scanDigitsBackward(value, limit, sep.start);
    if (digits.count === 0 || digits.count > 3) break;
    bestStart = withOptionalSign(value, limit, digits.start) ?? bestStart;
    if (digits.count < minInteriorDigits) break;
    pos = digits.start;
  }
  return bestStart;
}

function matchGroupedIntegerBackward(
  value: string,
  limit: number,
  tail: { count: number; start: number },
  decimalSep: string | null,
): number | undefined {
  if (tail.count !== 3 || tail.start <= limit) return undefined;
  const sep = prevChar(value, tail.start);
  if (!sep || sep.start < limit) return undefined;
  if (sep.ch === "," && decimalSep !== ",") {
    return scanGroupedBackward(value, limit, tail.start, (ch) => ch === ",", 2);
  }
  if (sep.ch === "." && decimalSep !== ".") {
    return scanGroupedBackward(value, limit, tail.start, (ch) => ch === ".", 3);
  }
  if (spaceSepChar.test(sep.ch)) {
    return scanGroupedBackward(value, limit, tail.start, (ch) => spaceSepChar.test(ch), 3);
  }
  return undefined;
}

function matchAmountBackward(value: string, limit: number, end: number): number | undefined {
  const tail = scanDigitsBackward(value, limit, end);
  if (tail.count === 0) return undefined;
  if (tail.count <= 2 && tail.start > limit) {
    const sep = prevChar(value, tail.start);
    if (sep && sep.start >= limit && (sep.ch === "." || sep.ch === ",")) {
      const intTail = scanDigitsBackward(value, limit, sep.start);
      if (intTail.count > 0) {
        const groupedStart = matchGroupedIntegerBackward(value, limit, intTail, sep.ch);
        if (groupedStart !== undefined) return groupedStart;
        const plainStart = withOptionalSign(value, limit, intTail.start);
        if (plainStart !== undefined) return plainStart;
      }
    }
  }
  const groupedStart = matchGroupedIntegerBackward(value, limit, tail, null);
  if (groupedStart !== undefined) return groupedStart;
  return withOptionalSign(value, limit, tail.start);
}

function redactSegmentPrices(segment: string): string {
  let out = "";
  let cursor = 0;
  for (const match of segment.matchAll(currencyToken)) {
    const cStart = match.index ?? 0;
    const cEnd = cStart + match[0].length;
    if (cStart < cursor) continue;
    // A sentence can start immediately after an optional dot. Only "р." requires it.
    let suffixEnd = cEnd;
    if (!atRightBoundary(segment, suffixEnd) && match[0].endsWith(".") && !/^р\.$/iu.test(match[0])) {
      suffixEnd--;
    }
    if (atRightBoundary(segment, suffixEnd)) {
      let numEnd = cStart;
      while (numEnd > cursor) {
        const prev = prevChar(segment, numEnd);
        if (!prev || prev.start < cursor || !whitespaceChar.test(prev.ch)) break;
        numEnd = prev.start;
      }
      const amtStart = matchAmountBackward(segment, cursor, numEnd);
      if (amtStart !== undefined) {
        out += `${segment.slice(cursor, amtStart)}…`;
        cursor = suffixEnd;
        continue;
      }
    }
    if (atLeftBoundary(segment, cStart)) {
      let numStart = cEnd;
      while (numStart < segment.length) {
        const next = nextChar(segment, numStart);
        if (!next || !whitespaceChar.test(next.ch)) break;
        numStart = next.end;
      }
      const amtEnd = matchAmountForward(segment, numStart);
      if (amtEnd !== undefined) {
        out += `${segment.slice(cursor, cStart)}…`;
        cursor = amtEnd;
      }
    }
  }
  return out + segment.slice(cursor);
}

function redactPrices(value: string): string {
  if (!hasCurrency.test(value)) return value;
  let out = "";
  let cursor = 0;
  for (const match of value.matchAll(mileage)) {
    const index = match.index ?? 0;
    out += redactSegmentPrices(value.slice(cursor, index)) + match[0];
    cursor = index + match[0].length;
  }
  return out + redactSegmentPrices(value.slice(cursor));
}
const privateText = [
  /(?<![\p{L}\p{N}])[A-HJ-NPR-Z0-9]{17}(?![\p{L}\p{N}])/giu,
  /(?<![\p{L}\p{N}])[ABEKMHOPCTYXАВЕКМНОРСТУХ][\s-]*\d{3}[\s-]*[ABEKMHOPCTYXАВЕКМНОРСТУХ]{2}[\s-]*\d{2,3}(?![\p{L}\p{N}])/giu,
  /(?<![\p{L}\p{N}])\+?\(?\d(?:[\s().-]*\d){9,14}(?![\p{L}\p{N}])/gu,
];

function identifierPattern(value: string | undefined, lookalikes: boolean): RegExp | undefined {
  const chars = (value?.match(/[\p{L}\p{N}]/gu) ?? []).map(char => {
    const pair = lookalikes && plateLookalikes.find(pair => pair.includes(char.toUpperCase()));
    return pair ? `[${pair}]` : char;
  });
  return chars.length ? new RegExp(chars.join(identifierSeparator), "giu") : undefined;
}

export function buildMasterBrief(input: MasterBriefInput): string {
  const identifiers = [identifierPattern(input.vin, false), identifierPattern(input.plate, true)];
  const line = (value: string | undefined) => {
    let safe = redactPrices((value ?? "").replace(email, "…"));
    for (const pattern of [...identifiers, ...privateText]) {
      if (pattern) safe = safe.replace(pattern, "…");
    }
    return safe.trim().replace(/\s+/gu, " ");
  };
  const vin = input.vin?.trim();
  const maskedVIN = vin && /^[a-z0-9]{17}$/iu.test(vin)
    ? vin.slice(0, 3) + "••••••••••" + vin.slice(-4)
    : undefined;
  const sections = [[
    [line(input.carName), line(input.carSpec)].filter(Boolean).join(" · "),
    maskedVIN && `VIN: ${maskedVIN}`,
    input.odometerKm != null && t("master-brief.mileageFormatOdometerKm", { formatOdometerKm: formatOdometerKm(input.odometerKm) }),
  ].filter(Boolean).join("\n")];

  const symptoms = input.symptoms.filter(({ note }) => note.trim()).slice(0, 8);
  if (symptoms.length) {
    sections.push([t("master-brief.concernsSymptoms"), ...symptoms.map(({ note, date, odometerKm }) =>
      `• ${line(note)} · ${formatDateRu(date, 0)}${odometerKm == null ? "" : ` · ${formatOdometerKm(odometerKm)}`}`,
    )].join("\n"));
  }

  const questions = (input.questions ?? "").split(/\r?\n/u).map(question => line(question)).filter(Boolean).slice(0, 8);
  if (questions.length) {
    sections.push([t("master-brief.questionsForTheWorkshop"), ...questions.map(note => `• ${note}`)].join("\n"));
  }

  const tasks = (input.tasks ?? []).filter(({ title }) => title.trim()).slice(0, 8);
  if (tasks.length) {
    sections.push([t("master-brief.plannedTasks"), ...tasks.map(({ title, dueDate, dueOdometerKm }) =>
      "• " + [line(title),
        dueDate && t("master-brief.dueDateFormatDateRu", { formatDateRu: formatDateRu(dueDate, 0) }),
        dueOdometerKm == null ? "" : t("master-brief.upToFormatOdometerKm", { formatOdometerKm: formatOdometerKm(dueOdometerKm) }),
      ].filter(Boolean).join(" · "),
    )].join("\n"));
  }

  const warranties = (input.warranties ?? []).filter(({ title }) => title.trim()).slice(0, 8);
  if (warranties.length) {
    sections.push([t("master-brief.activeWarranties"), ...warranties.map(({ title, endDate, endKm }) =>
      "• " + [line(title),
        t("master-brief.warrantyUntilFormatDateRu", { formatDateRu: formatDateRu(endDate, 0) }),
        endKm == null ? "" : t("master-brief.upToFormatOdometerKm", { formatOdometerKm: formatOdometerKm(endKm) }),
      ].filter(Boolean).join(" · "),
    )].join("\n"));
  }

  const matches = new Map<number, RecurrenceMatch>();
  for (const recurrence of input.recurrences) {
    for (const match of recurrence.matches) {
      if (!matches.has(match.logId)) matches.set(match.logId, match);
    }
  }
  if (matches.size) {
    sections.push([t("master-brief.previousWorkOnTheseComponents"), ...Array.from(matches.values(), ({ title, doneDate, activeWarranty }) => {
      const warranty = activeWarranty && [
        t("master-brief.warrantyUntilFormatDateRu", { formatDateRu: formatDateRu(activeWarranty.endDate, 0) }),
        activeWarranty.endKm == null ? "" : t("master-brief.upToFormatOdometerKm", { formatOdometerKm: formatOdometerKm(activeWarranty.endKm) }),
      ].filter(Boolean).join(" / ");
      return "• " + [line(title), formatDateRu(doneDate, 0), warranty].filter(Boolean).join(" · ");
    })].join("\n"));
  }
  if (input.parts.length) {
    sections.push([t("master-brief.partsWeReBringing"), ...input.parts.map((part) =>
      "• " + [line(part.name),
        part.axle && (part.axle === "front" ? t("master-brief.frontAxle") : t("master-brief.rearAxle")),
        part.side && (part.side === "left" ? t("master-brief.left") : t("master-brief.right")),
        line(part.manufacturer), line(part.sku)].filter(Boolean).join(" · "),
    )].join("\n"));
  }
  if (input.stoUrl) sections.push(t("master-brief.detailsAndMediaStoUrl", { stoUrl: input.stoUrl }));
  return sections.filter(Boolean).join("\n\n");
}
