import type { EstimateReview, EstimateRow } from "./estimate.ts";
import { daysBetweenIsoDates, formatDateRu } from "./date.ts";
import { formatOdometerKm, formatWrappableKopecks } from "./money.ts";

export interface AdvisorCar {
  name: string;
  spec?: string;
  odometerKm?: number | null;
}

const vin = /\b[A-HJ-NPR-Z0-9]{17}\b/gi;
// Cyrillic and Latin lookalikes used on Russian plates. Keep this off work titles.
const plate = /(?:^|[\s,])[АВЕКМНОРСТУХABEKMHOPCTYX]\s?\d{3}\s?[АВЕКМНОРСТУХABEKMHOPCTYX]{2}\s?\d{2,3}\b/gi;

function plain(value: string) {
  return value.replaceAll("\u00A0", " ").replace(/[ \t]+/g, " ").trim();
}

function publicCarText(value: string) {
  return plain(value.replace(vin, " ").replace(plate, " "));
}

function rubles(kopecks: number) {
  return formatWrappableKopecks(kopecks).replaceAll("\u00A0", " ");
}

function km(value: number) {
  return formatOdometerKm(value).replaceAll("\u00A0", " ");
}

// Four months is still soon enough that a fluid or wear item should not be sold again.
const repeatWindowDays = 183;

function ago(days: number) {
  if (days < 1) return "сегодня";
  if (days === 1) return "вчера";
  if (days < 14) return `${days} дн. назад`;
  if (days < 45) {
    const weeks = Math.max(1, Math.round(days / 7));
    return weeks === 1 ? "неделю назад" : `${weeks} нед. назад`;
  }
  const months = Math.max(1, Math.round(days / 30.4375));
  if (months < 12) return `${months} мес. назад`;
  const years = Math.max(1, Math.round(months / 12));
  return years === 1 ? "год назад" : `${years} г. назад`;
}

function historyLines(rows: readonly EstimateRow[], today: string) {
  const seen = new Set<number>();
  const lines: string[] = [];
  for (const row of rows) {
    const work = row.previous;
    if (!work || seen.has(work.id)) continue;
    const days = daysBetweenIsoDates(work.doneDate, today);
    if (days == null || days < 0) continue;
    seen.add(work.id);
    const distance = work.odometerKm == null ? "" : `, ${km(work.odometerKm)}`;
    const again = days <= repeatWindowDays ? " — повторно не нужно" : "";
    lines.push(`${work.title} — меняли ${ago(days)}${distance}${again}`);
  }
  return lines;
}

function warrantyLines(rows: readonly EstimateRow[], today: string) {
  const seen = new Set<string>();
  const lines: string[] = [];
  for (const row of rows) {
    const warranty = row.warranty;
    if (!warranty || warranty.expired || warranty.endDate < today || seen.has(warranty.id)) continue;
    seen.add(warranty.id);
    const distance = warranty.endKm == null ? "" : ` или до ${km(warranty.endKm)}`;
    lines.push(`«${warranty.title}» до ${formatDateRu(warranty.endDate, 0)}${distance}`);
  }
  return lines;
}

function questions(review: EstimateReview) {
  const lines: string[] = [];
  if (review.quotedKopecks != null && review.rows.length > 0 && review.totalKopecks !== review.quotedKopecks) {
    lines.push("Что объясняет разницу между суммой позиций и итогом?");
  }
  for (const row of review.rows) {
    if (lines.length >= 4) break;
    if (row.duplicateOf) lines.push(`Чем отличаются «${row.name}» и строка ${row.duplicateOf}?`);
    if (lines.length >= 4) break;
    if (row.calculatedKopecks != null && row.calculatedKopecks !== row.amountKopecks) {
      lines.push(`Как получилась сумма «${row.name}» с учётом скидки?`);
    }
  }
  return lines.slice(0, 4);
}

function block(title: string, lines: readonly string[]) {
  if (!lines.length) return "";
  return [title, ...lines.map(line => `• ${line}`)].join("\n");
}

export function formatAdvisorMessage(input: {
  car: AdvisorCar;
  review: EstimateReview;
  today: string;
}): string {
  const works = input.review.rows.filter(row => row.amountKopecks > 0);
  const flags = questions(input.review);
  if (!works.length && !flags.length) return "";

  const name = publicCarText(input.car.name);
  const spec = publicCarText(input.car.spec ?? "");
  const car = [name, spec && spec !== name ? spec : ""].filter(Boolean).join(", ");
  const reading = input.car.odometerKm && input.car.odometerKm > 0 ? `Пробег ${km(input.car.odometerKm)}` : "";
  const header = [car, reading].filter(Boolean).join("\n");

  const listed = works.map(row => `${row.name} — ${rubles(row.amountKopecks)}`);
  const agreed = input.review.quotedKopecks ?? (works.length ? input.review.totalKopecks : null);
  const worksBlock = listed.length
    ? ["Хотим сделать:", ...listed.map(line => `• ${line}`), agreed != null && agreed > 0 ? `Итого ${rubles(agreed)}` : ""]
      .filter(Boolean).join("\n")
    : "";

  return [
    header,
    "Добрый день!",
    worksBlock,
    block("По журналу этой машины:", historyLines(works, input.today)),
    block("Ещё действует гарантия:", warrantyLines(works, input.today)),
    block("Просьба уточнить:", flags),
  ].filter(Boolean).join("\n\n");
}
