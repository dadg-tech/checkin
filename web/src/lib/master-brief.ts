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
const currency = String.raw`(?:(?:US|CA|AU|A|MX|R|HK|NZ)\$|CN¥|د\.إ\.?|zł|Br|Fr\.?|грн\.?|руб(?:лей|ля|ль|\.)?|р\.|\p{Sc}|${currencies.join("|")})`;
const hasCurrency = new RegExp(currency, "iu");
const groupedComma = String.raw`\p{Nd}{1,3}(?:,\p{Nd}{2,3}){0,5},\p{Nd}{3}(?:\.\p{Nd}{1,2})?`;
const groupedDot = String.raw`\p{Nd}{1,3}(?:\.\p{Nd}{3}){1,5}(?:,\p{Nd}{1,2})?`;
const groupedSpace = String.raw`\p{Nd}{1,3}(?:\p{Zs}\p{Nd}{3}){1,5}(?:[.,]\p{Nd}{1,2})?`;
const plain = String.raw`\p{Nd}{1,18}(?:[.,]\p{Nd}{1,2})?`;
const amount = String.raw`[+−-]?(?:${groupedComma}|${groupedDot}|${groupedSpace}|${plain})`;
const price = new RegExp(String.raw`(?<![\p{L}\p{N}])(?:${amount}\s*${currency}|${currency}\s*${amount})(?![\p{L}\p{N}])`, "giu");
const mileage = /(?<![\p{L}\p{N}])\p{Nd}{1,3}(?:\p{Zs}\p{Nd}{3})?\s*(?:км|km|mi|мил(?:я|и|ь|ей|ю|е|ям|ями|ях))(?![\p{L}\p{N}])/giu;

function redactPrices(value: string): string {
  if (!hasCurrency.test(value)) return value;
  let out = "";
  let cursor = 0;
  for (const match of value.matchAll(mileage)) {
    const index = match.index ?? 0;
    out += value.slice(cursor, index).replace(price, "…") + match[0];
    cursor = index + match[0].length;
  }
  return out + value.slice(cursor).replace(price, "…");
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
