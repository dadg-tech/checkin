import { isValidIsoDate } from "./date.ts";
import { currentCurrency, parseOdometerKm, parseRublesToKopecks } from "./money.ts";
import { parseOrder } from "./work-order.ts";

const orderHeader = /^(?:заказ[-‐‑–—\s]*наряд|наряд|заказ)(?!\p{L})/iu;
const dateHeader = /^(?:дата(?:\s+(?:оплаты|визита|наряда|заказа|работ|обслуживания|выдачи))?|оплачено|от)\s*[:–—-]?\s*(?=\d)/iu;
const dateToken = /(?<!\d)(?:\d{4}-\d{2}-\d{2}|\d{1,2}\.\d{1,2}\.\d{4})(?!\d)/gu;
const paidAmount = /^оплачено\s*[:–—]?\s*((?:\d{1,3}(?:\p{Zs}\d{3})+|\d+)(?:[.,]\d{1,2})?)\s*(?:₽|руб(?:лей|ля)?\.?|р\.?|rub)?$/iu;
const mileageHeader = /^(?:пробег|одометр|показания одометра)(?!\p{L})/iu;
const mileage = /^(?:\s+(?:при при[её]мке|автомобиля|тс))?\s*(?:,?\s*км\.?)?\s*(?:[:–—]|-\s)?\s*(\d{1,7}|\d{1,3}(?:\s\d{3}){1,2})\s*(?:км\.?)?$/iu;

function isoDate(raw: string) {
  if (!raw.includes(".")) return raw;
  const [day, month, year] = raw.split(".");
  return year + "-" + month!.padStart(2, "0") + "-" + day!.padStart(2, "0");
}

// Keep document headers out of the list of paid jobs. In particular, a
// labelled odometer reading can look exactly like a job priced in roubles.
export function readLastOrder(raw: string, today: string, ledgerCurrency = currentCurrency()) {
  const dates = new Set<string>();
  const readings = new Set<number>();
  const paid = new Map<number, string>();
  const lines: string[] = [];
  for (const line of raw.split(/\r?\n|;|[ \t](?=(?:пробег|одометр)(?!\p{L}))/iu)) {
    const value = line.trim();
    const label = mileageHeader.exec(value);
    if (label) {
      const match = mileage.exec(value.slice(label[0].length));
      const km = match && parseOdometerKm(match[1]!);
      if (km) readings.add(km);
      continue;
    }
    if (/^оплачено(?!\p{L})/iu.test(value) && !value.match(dateToken)) {
      const printed = paidAmount.exec(value)?.[1];
      const amount = printed && parseRublesToKopecks(printed);
      if (printed && amount) {
        paid.set(amount, "Итого " + printed);
      } else {
        // Keep ambiguous payment details visible for manual verification.
        lines.push(line);
      }
      continue;
    }
    if (orderHeader.test(value) || dateHeader.test(value) || /^\d{1,2}\.\d{1,2}\.\d{4}$|^\d{4}-\d{2}-\d{2}$/u.test(value)) {
      for (const token of value.match(dateToken) ?? []) dates.add(isoDate(token));
      continue;
    }
    lines.push(line);
  }
  if (paid.size) {
    const printed = parseOrder(lines.join("\n")).quotedKopecks;
    if (printed != null) paid.delete(printed);
    lines.push(...paid.values());
  }
  const text = lines.join("\n").trim();
  const parsed = parseOrder(text);
  const amount = parsed.quotedKopecks ?? (!parsed.warning && !parsed.skipped.length ? parsed.totalKopecks : null);
  const [date] = dates;
  return {
    text,
    amountKopecks: ledgerCurrency === "RUB" && amount && amount > 0 ? amount : null,
    date: dates.size === 1 && date && isValidIsoDate(date) && date <= today ? date : "",
    odometerKm: readings.size === 1 ? [...readings][0]! : null,
  };
}
