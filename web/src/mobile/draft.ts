import type { ExpenseCategory } from "@shared/types";
import { isValidIsoDate } from "../lib/date.ts";
import type { ExpenseDraft } from "../lib/draft.ts";
import { computeFuelAmountKopecks } from "../lib/money.ts";
import { regional, toMetric } from "../lib/regional.ts";

export type ComposeKind = "fuel" | "wash" | "parking" | "insurance" | "service" | "expense" |
  "note" | "odometer" | "issue" | "work" | "reminder" | "park" | "trip";

export const expenseKinds: Partial<Record<ComposeKind, ExpenseCategory>> = {
  fuel: "fuel", wash: "wash", parking: "parking", insurance: "insurance", service: "service", expense: "other",
};

export type ExpenseDictationTarget =
  | { kind: "expense"; carOdometerKm: number; fuelOnly: boolean }
  | { kind: "comment" };

export function applyExpenseDictation(draft: ExpenseDraft, text: string, target: ExpenseDictationTarget): ExpenseDraft {
  if (!text.trim()) return draft;
  const comment = [draft.comment.trim(), text.trim()].filter(Boolean).join(" ");
  if (target.kind === "comment" || !isValidIsoDate(draft.date)) return { ...draft, comment };
  const parsed = parseComposeDraft(text, draft.date, target.carOdometerKm, regional.distance);
  const category = parsed.kind === "work" ? "service" : expenseKinds[parsed.kind];
  if (!category || (target.fuelOnly && category !== "fuel")) return { ...draft, comment };
  return {
    ...draft, category, comment, source: "voice",
    date: parsed.date ?? draft.date,
    amountInput: parsed.amount == null ? draft.amountInput : String(parsed.amount),
    litersInput: parsed.liters == null ? draft.litersInput : String(parsed.liters),
    odometerInput: parsed.odometerKm == null ? draft.odometerInput : String(parsed.odometerKm),
  };
}

interface ComposeDraft {
  kind: ComposeKind;
  amount?: number;
  date?: string;
  odometerKm?: number;
  km?: number;
  minutes?: number;
  liters?: number;
  name?: string;
  fuel?: string;
  station?: string;
}

export function composeReview(draft: ComposeDraft, manual: ComposeKind | null, hasText: boolean, canWriteNonFuel: boolean) {
  if (canWriteNonFuel) return { draft, kind: manual ?? (hasText ? draft.kind : "expense" as const) };
  if (manual && manual !== "fuel") return null;
  if (draft.kind === "fuel") return { draft, kind: "fuel" as const };
  // Do not reinterpret a parsed wash, service or other amount as a fuel payment.
  if (hasText && !manual) return null;
  return { draft: { kind: "fuel" as const }, kind: "fuel" as const };
}

type Measure = "liters" | "km" | "mi" | "hours" | "minutes" | "money" | "other";
interface TimePart { start: number; end: number; unit?: Measure; value: number }
interface Quantity extends TimePart { before: string; after: string; rest: string }

const boundary = '(?![\\p{L}\\p{N}])';
const word = (source: string) => new RegExp(`(?<![\\p{L}\\p{N}])(?:${source})${boundary}`, 'u');
const leading = (source: string) => new RegExp(`^(?:${source})${boundary}`, 'u');
const unit = (source: string) => new RegExp(`^\\s*(?:${source})${boundary}`, 'u');
const numberWords = new Map<string, number>();
for (const [step, forms] of [
  [1, ['ноль|нуль', 'один|одна|одно|одну', 'два|две', 'три', 'четыре', 'пять', 'шесть', 'семь', 'восемь', 'девять', 'десять', 'одиннадцать', 'двенадцать', 'тринадцать', 'четырнадцать', 'пятнадцать', 'шестнадцать', 'семнадцать', 'восемнадцать', 'девятнадцать']],
  [10, [null, null, 'двадцать', 'тридцать', 'сорок', 'пятьдесят', 'шестьдесят', 'семьдесят', 'восемьдесят', 'девяносто']],
  [100, [null, 'сто', 'двести', 'триста', 'четыреста', 'пятьсот', 'шестьсот', 'семьсот', 'восемьсот', 'девятьсот']]
] satisfies [number, (string | null)[]][]) forms.forEach((variants, i) => variants?.split('|').forEach(form => numberWords.set(form, i * step)));
numberWords.set('полтора', 1.5);
numberWords.set('полторы', 1.5);
const scales = new Map([['тысяча', 1e3], ['тысячу', 1e3], ['тысячи', 1e3], ['тысяч', 1e3], ['тыс', 1e3],
  ['миллион', 1e6], ['миллиона', 1e6], ['миллионов', 1e6], ['млн', 1e6]]);

const units: [Measure, RegExp][] = [
  ['liters', unit('lit(?:er|re)s?|l|литр(?:а|ов)?|л\\.?')],
  ['mi', unit('mi|miles?|миль|мили|миля')],
  ['km', unit('km|kilomet(?:er|re)s?|километр(?:а|ов)?|км\\.?')],
  ['hours', unit('h|hrs?|hours?|час(?:а|ов)?|ч\\.?')],
  ['minutes', unit('mins?|minutes?|минут(?:а|у)?|мин\\.?')],
  ['money', unit('rub|rubles?|₽|руб(?:ль|ля|лей|\\.)?|р\\.?')],
  ['other', unit('days?|years?|weeks?|months?|коп(?:ейка|ейки|еек|\\.)?|месяц(?:а|ев)?|день|дня|дней|недел(?:я|ю|и|ь)|год(?:а)?|лет|сут(?:ки|ок)|штук[аи]?|шт\\.?|колес[ао]?|процент(?:а|ов)?|%|\\$|€|доллар(?:а|ов)?|евро')]
];
const amountCue = /(?:^|[^\p{L}\p{N}])(?:paid|total|spent|cost|for|за|на|сумма|заплатил[аи]?|потратил[аи]?|обошл[ао]сь|стоимость|стоит|стоил[аои]?)\s*[:=]?\s*$/u;
const budgetCue = /(?:^|[^\p{L}\p{N}])(?:(?:с\s+)?бюджет(?:ом)?|budget)(?:\s+в)?\s*[:=—-]?\s*$/u;
const intervalCue = /(?:^|[^\p{L}\p{N}])(?:in|every|через|каждые|интервал)\s*[:=]?\s*$/u;
const mileageCue = /(?:^|[^\p{L}\p{N}])(?:(?:на\s+)?(?:пробег[еа]?|одометр[еа]?)|(?:at\s+)?(?:odometer(?:\s+reading)?|odo|mileage))\s*[:=]?\s*$/u;
const atCue = /(?:^|\s)(?:на|at)\s+$/u;
const partCue = /(?:^|\s)(?:арт\.?|артикул|номер|код|part(?:\s+(?:number|no\.?))?|sku|tel|тел\.?)\s*[:#№-]?\s*$|[#№]\s*$/u;
const rateCue = /(?:^|[^\p{L}\p{N}])(?:по|цена|тариф|price|rate|@)(?:\s+за\s+(?:литр|час|минуту))?\s*[:=]?\s*$/u;
const rateUnit = /^\s*(?:\/\s*|per\s+|за\s+(?:(?:1|один|одну)\s+)?)(?:lit(?:er|re)|l|hour|hr|minute|min|литр|л|час|ч|минуту|мин)(?![\p{L}\p{N}])/u;

function numbers(text: string) {
  const tokens = Array.from(text.matchAll(/\d{1,3}(?:[ \u00a0\u202f]\d{3}(?!\d))+(?:[.,]\d+)?|\d+(?:[.,]\d+)?|[\p{L}]+|[^\s]/gu));
  const result: Quantity[] = [];
  const endOf = (token: RegExpExecArray) => token.index + token[0].length;
  const joined = (i: number) => i === 0 || endOf(tokens[i - 1]!) < tokens[i]!.index;
  for (let i = 0; i < tokens.length; ) {
    const start = tokens[i]!.index;
    let total = 0;
    let maxScale = Infinity;
    let tail: number | undefined;
    let j = i;
    let rank = Infinity;
    let numeric = false;
    while (j < tokens.length && (j === i || joined(j))) {
      const token = tokens[j]![0];
      const scale = scales.get(token);
      if (scale !== undefined && scale < maxScale && (tail === undefined || tail < scale)) {
        total += (tail ?? 1) * scale;
        maxScale = scale;
        tail = undefined;
        rank = Infinity;
        numeric = false;
        j++;
        if (token === 'тыс' && tokens[j]?.[0] === '.' && !joined(j)) j++;
        continue;
      }
      if (/^\d/.test(token)) {
        if (tail !== undefined) break;
        tail = Number(token.replace(/\s/g, '').replace(',', '.'));
        numeric = true;
      } else {
        const value = numberWords.get(token);
        if (value === undefined || numeric) break;
        const nextRank = value >= 100 ? 3 : value >= 20 ? 2 : 1;
        if (nextRank >= rank || (rank === 2 && value >= 10) || (tail !== undefined && value < 1) ||
            (tail !== undefined && !Number.isInteger(value))) break;
        rank = nextRank;
        tail = (tail ?? 0) + value;
      }
      j++;
    }
    if (j === i) { i++; continue; }
    const end = endOf(tokens[j - 1]!);
    const value = total + (tail ?? 0);
    const before = text.slice(0, start);
    const after = text.slice(end);
    const measure = units.find(([, pattern]) => pattern.test(after));
    const unitLength = measure ? after.match(measure[1])![0].length : 0;
    const rest = after.slice(unitLength);
    // A range, bound, clock time, or fraction is not a single field value.
    const ambiguous = /(?:\d\s*[-–—/:]|[-+−]|(?:^|\s)(?:from|to|or|between|от|до|или|между)\s*)$/u.test(before) ||
      /^\s*(?:[-–—/:]\s*\d|(?:or|to|или|до)\s+(?:\d|[\p{L}]))/u.test(rest);
    if (Number.isFinite(value) && !ambiguous && !/\p{L}$/u.test(before) &&
        (measure || !/^\p{L}/u.test(after))) {
      result.push({ value, start, end: end + unitLength, before, after, rest, unit: measure?.[0] });
    }
    i = j;
  }
  return result;
}

function unique(values: Quantity[], read = (n: Quantity) => n.value) {
  const first = values[0] && read(values[0]);
  return values.every(n => read(n) === first) ? first : undefined;
}
const fuelWords = word('fuel|refuel(?:ed|led)?|fill[- ]?up|filled up|gas(?:oline)?|petrol|diesel|азс|заправк[аиуе]|заправил(?:ся|ась|ись|а|и)?|заправлен[ао]?|бензин(?:а|ом)?|дизел(?:ь|я|ем)|дт|топливо');
const washWords = word('(?:car ?)?wash|washed|автомойк[аиуе]|мойк[аиуе]|помыл[аи]?|вымыл[аи]?');
const parkStart = word('parked|припарковал(?:ся|ась|ись)|запарковал(?:ся|ась|ись)|поставил[аи]?\\s+(?:машину|авто)|начал[аи]?\\s+парковку');
const parkingWords = word('parking|парковк[аиуе]|стоянк[аиуе]');
const paymentWords = word('paid|payment|платеж|оплат[аиу]|оплатил[аи]?|заплатил[аи]?|списали|стоимость');
const insuranceWords = word('insurance|страхование|осаго|каско|страховк[аиуе]|страхов[а-я]+\\s+полис|застраховал[аи]?');
const workWords = word('заменить|замена|service|maintenance|repair|oil change|ремонт|сервис|обслуживание|техобслуживание|шиномонтаж');
const completedWork = word('work|changed|replaced|repaired|fixed|поменял[аи]?|заменил[аи]?|починил[аи]?|отремонтировал[аи]?|устранил[аи]?');
const maintenance = /^ТО(?:[-–]\d+)?(?![\p{L}\p{N}])/u;
const issueWords = word('issue|problem|noise|squeak|leak|стук(?:и)?|скрип(?:ит|ят|ы)?|вибраци[яию]|шум(?:ит)?|теч[еь]т?|загорел[ао]сь|не\\s+заводится|тянет\\s+(?:вправо|влево)|неисправност[ьи]');
const expenseWords = word('fine|штраф[аы]?|expense|spent|paid|расход[ы]?|трата|покупк[аи]|купил[аи]?|потратил[аи]?|заплатил[аи]?|оплатил[аи]?|списали');
const trip = leading('(?:start (?:a )?)?trip|(?:(?:начать|начали|новая|создай)\\s+)?поездк[ау]|поехал[аи]?|ед(?:ем|у)|отправил(?:ся|ась|ись)');
const reminder = leading('remind me(?: to)?|reminder|напомни(?:те)?(?:\\s+мне)?|(?:(?:поставь|создай|добавь)\\s+)?напоминание');
const odometer = leading('odometer(?: reading)?|mileage|odo|(?:(?:запиши|обнови|зафиксируй|укажи)\\s+)?(?:текущий\\s+)?(?:пробег|(?:на\\s+)?одометр(?:е)?)');

const grade = /(?<![\p{L}\d])(?:аи[\s‑–-]*|(?:бензин|марка)\s+)(80|92|95|98|100)(?![\p{L}\d])|(?<![\p{L}\d])(80|92|95|98|100)(?:[‑–-](?:й|го|ый|м)|\s+бензин(?:а|ом)?)(?![\p{L}\d])/u;
const stations: [string, RegExp][] = [
  ['Лукойл', word('лукойл[ае]?')], ['Роснефть', word('роснефт[ьи]')],
  ['Газпромнефть', word('газпром[- ]?нефт[ьи]')], ['Газпром', word('газпром[ае]?')],
  ['Газпромнефть', word('газпром[- ]?нефт[ьи]')], ['Газпром', word('газпром[ае]?')],
  ['Татнефть', word('татнефт[ьи]')], ['Башнефть', word('башнефт[ьи]')],
  ['Shell', word('shell|шелл[ае]?')], ['ТНК', word('тнк')]
];

function clean(value: string) {
  return value.replace(/^[\s,:;.!?—–-]+|[\s,:;.!?—–-]+$/g, '');
}

function duration(text: string, quantities: Quantity[]) {
  const parts: TimePart[] = quantities.filter(n => (n.unit === 'hours' || n.unit === 'minutes') &&
    !/(?:^|\s)(?:в|к|по|каждые|через)\s*$/u.test(n.before) && !/^\s+назад(?!\p{L})/u.test(n.rest));
  for (const m of text.matchAll(/(?<![\p{L}\p{N}])полчаса(?![\p{L}\p{N}])|(?:^|\s)на\s+(час|минуту)(?![\p{L}\p{N}])/gu)) {
    const end = m.index + m[0].length;
    parts.push({ start: end - (m[1] || m[0]).length, end, unit: 'minutes', value: m[1] === 'час' ? 60 : m[1] ? 1 : 30 });
  }
  const [hours, minutes] = parts;
  if (hours && !minutes) {
    return { ...hours, minutes: hours.value * (hours.unit === 'hours' ? 60 : 1) };
  }
  if (parts.length === 2 && hours?.unit === 'hours' && minutes?.unit === 'minutes' &&
      /^\s*(?:и\s+)?$/u.test(text.slice(hours.end, minutes.start))) {
    return { start: hours.start, end: minutes.end, minutes: hours.value * 60 + minutes.value };
  }
}

const months = [
  "января|january", "февраля|february", "марта|march", "апреля|april", "мая|may", "июня|june",
  "июля|july", "августа|august", "сентября|september", "октября|october", "ноября|november", "декабря|december",
];
const namedDate = new RegExp("(?<![\\p{L}\\d])([0-3]?\\d)\\s+(" + months.join("|") + ")(?:\\s+((?:19|20)\\d{2}))?" + boundary, "iu");
const numericDate = /(?<![\p{L}\d.-])([0-3]?\d)([./-])(0?[1-9]|1[0-2])(?:\2(\d{4}))?(?![\p{L}\d.-])/u;
const relativeDate = /(?<![\p{L}\d])(позавчера|вчера|сегодня|yesterday|today)(?![\p{L}\d])/iu;

function entryDate(text: string, today: string) {
  const relative = text.match(relativeDate);
  if (relative) {
    const days = /^позавчера$/iu.test(relative[0]) ? 2 : /^(вчера|yesterday)$/iu.test(relative[0]) ? 1 : 0;
    const date = new Date(Date.parse(today) - days * 86_400_000).toISOString().slice(0, 10);
    return { text: text.replace(relative[0], " ").trim(), date };
  }
  const named = text.match(namedDate);
  const match = named ?? text.match(numericDate);
  if (match && !named && match[2] === "." && !match[4]) {
    const before = text.slice(0, match.index).toLowerCase();
    const after = text.slice(match.index! + match[0].length).toLowerCase();
    if (amountCue.test(before) || rateCue.test(before) || atCue.test(before) || rateUnit.test(after) || units.some(([, pattern]) => pattern.test(after))) {
      return { text, date: today };
    }
  }
  if (!match) return { text, date: today };
  const month = named ? months.findIndex(pair => pair.split("|").includes(named[2]!.toLowerCase())) + 1 : Number(match[3]);
  const year = named ? named[3] : match[4];
  const suffix = "-" + String(month).padStart(2, "0") + "-" + match[1]!.padStart(2, "0");
  let date = (year ?? today.slice(0, 4)) + suffix;
  if (!year && date > today) date = String(Number(today.slice(0, 4)) - 1) + suffix;
  // An explicit invalid or future date requires correction in review.
  return { text: text.replace(match[0], " ").trim(), date: date <= today && isValidIsoDate(date) ? date : "" };
}

const plainAmount = (n: Quantity) => !n.unit && !/^\s*[-‑–]\p{L}/u.test(n.after) &&
  (!clean(n.after) || /^\s*[,;]/u.test(n.after));
const isRate = (n: Quantity) => rateCue.test(n.before) || rateUnit.test(n.rest);
const isDistance = (n: Quantity) => n.unit === "km" || n.unit === "mi";
function distance(n: Quantity, fallback: "km" | "mi") {
  return Number(toMetric(String(n.value), n.unit === "mi" || n.unit === "km" ? n.unit : fallback));
}

export function parseComposeDraft(text: string, today: string, carMileage: number, unit: "km" | "mi" = "km"): ComposeDraft {
  const entry = entryDate(text.trim(), today);
  const original = entry.text;
  const normalized = original.toLowerCase().replace(/ё/g, 'е');
  const phoneNumber = /(?:\+?\d[\s-]*)?\(\d{2,4}\)[\s-]*\d{3}[\s-]*\d{2}[\s-]*\d{2}/gu;
  const quantities = numbers(normalized.replace(phoneNumber, phone => " ".repeat(phone.length)));
  const kilometers = (n: Quantity) => distance(n, unit);
  const cash = quantities.filter(n => n.unit === 'money' && !isRate(n));
  const start = normalized.match(parkStart);
  const parking = start || normalized.match(parkingWords);
  const time = parking ? duration(normalized, quantities) : undefined;
  const task = normalized.match(reminder);
  const journey = normalized.match(trip);
  const meter = normalized.match(odometer);
  const result: ComposeDraft = { kind: 'note' };
  const set = <K extends Exclude<keyof ComposeDraft, 'kind'>>(key: K, value: ComposeDraft[K]) => {
    if (value !== undefined && value !== '') result[key] = value;
  };
  const title = (from: number, to?: number) => clean(original.slice(from, to));

  if (leading('note|заметка').test(normalized)) return result;
  if (task) {
    result.kind = 'reminder';
    const after = normalized.slice(task[0].length);
    const schedule = after.search(/(?<![\p{L}])(?:in|every|tomorrow|today|через|каждые|интервал|завтра|послезавтра|сегодня|когда)(?![\p{L}])/u);
    const intervals = quantities.filter(n => isDistance(n) && intervalCue.test(n.before));
    const taskTitle = title(task[0].length, schedule < 0 ? undefined : task[0].length + schedule);
    const interval = intervals.length === 1 ? intervals[0] : undefined;
    set('name', !taskTitle && interval && intervalCue.test(after.slice(0, interval.start - task[0].length))
      ? title(interval.end) : taskTitle);
    set('km', unique(intervals, kilometers));
  } else if (journey) {
    result.kind = 'trip';
    const tail = normalized.slice(journey[0].length);
    const destination = tail.match(/^[\s:—–-]*(?:(?:to|в|на)\s+)?/u)![0];
    const detail = tail.search(/(?<![\p{L}])(?:budget|today|tomorrow|с\s+бюджетом|бюджет(?:ом)?|завтра|послезавтра|сегодня|на\s+выходные)(?![\p{L}])/u);
    if (detail < 0 || detail >= destination.length) {
      set('name', title(journey[0].length + destination.length, detail < 0 ? undefined : journey[0].length + detail));
    }
    set('amount', unique(quantities.filter(n => budgetCue.test(n.before) && (!n.unit || n.unit === 'money') && !isRate(n))));
  } else if (meter) {
    result.kind = 'odometer';
    set('km', unique(quantities.filter(n => (!n.unit || isDistance(n)) &&
      n.start >= meter[0].length && /^[\s:=—–-]*$/u.test(n.before.slice(meter[0].length)) && (n.unit || plainAmount(n))), kilometers));
  } else if (parking && !paymentWords.test(normalized) && !cash.length && (start || time)) {
    result.kind = 'park';
    set('minutes', time?.minutes);
    const from = (parking.index ?? 0) + parking[0].length;
    const place = time && time.start >= from
      ? `${original.slice(from, time.start).replace(/(?:^|\s)на\s*$/iu, '')} ${original.slice(time.end)}`
      : original.slice(from);
    const location = clean(place).replace(/^место\s*:\s*/iu, '');
    const locationHead = location.match(/^(?:на|у|в|около|возле|рядом с|перед|под)\s+([\p{L}]+)/iu)?.[1];
    const timeHead = locationHead && (numberWords.has(locationHead.toLowerCase()) ||
      /^(?:полчаса|час[аов]*|минут[ыу]?|пару|несколько|время|полдень|полночь|выходные|ночь|день)$/iu.test(locationHead));
    if ((locationHead && !timeHead) || /^место\s*:/iu.test(clean(place)) || /^[«"]/u.test(location)) set('name', location);
  } else if (fuelWords.test(normalized)) {
    result.kind = 'fuel';
    set('liters', unique(quantities.filter(n => n.unit === 'liters' && !quantities.some(rate =>
      rateUnit.test(rate.rest) && rate.end <= n.start &&
      /^\s*за\s*$/u.test(normalized.slice(rate.end, n.start))
    ))));
    const fuels = new Set<string>();
    for (const m of normalized.matchAll(new RegExp(grade.source, 'gu'))) fuels.add(`АИ-${m[1] || m[2]}`);
    if (word('дт|дизел(?:ь|я|ем)').test(normalized)) fuels.add('ДТ');
    if (word('газом|lpg|метаном|пропаном').test(normalized)) fuels.add('Газ');
    if (fuels.size === 1) set('fuel', fuels.values().next().value);
    const brands = stations.filter(([, pattern]) => pattern.test(normalized));
    const explicit = original.match(/(?:^|[^\p{L}])АЗС\s+(?:«([^»]+)»|"([^"]+)"|([^,;.!?\n]+))/iu);
    if (brands.length === 1) set('station', brands[0]![0]);
    else if (!brands.length && explicit) set('station', clean(explicit[1] || explicit[2] || explicit[3]?.split(/\s+(?=\d|на |за |залил)/iu)[0] || ''));
  } else if (washWords.test(normalized)) {
    result.kind = 'wash';
  } else if (parking) {
    result.kind = 'parking';
  } else if (insuranceWords.test(normalized)) {
    result.kind = 'insurance';
  } else if (completedWork.test(normalized)) {
    result.kind = 'work';
  } else if (workWords.test(normalized) || maintenance.test(original)) {
    result.kind = 'service';
  } else if (issueWords.test(normalized)) {
    result.kind = 'issue';
    set('name', title(0));
  } else if (expenseWords.test(normalized) || cash.length) {
    result.kind = 'expense';
  }

  if (!['fuel', 'wash', 'parking', 'insurance', 'service', 'expense', 'work'].includes(result.kind)) return result;

  result.date = entry.date;
  const { readings, prices, amount } = paymentFields(quantities, result, carMileage, kilometers);
  set('odometerKm', unique(readings, kilometers));
  set('amount', amount);
  if (result.kind === 'service' || result.kind === 'work') {
    const first = quantities.find(n => readings.includes(n) || prices.includes(n));
    const end = first && (first.before.match(mileageCue)?.index ?? first.before.match(amountCue)?.index ??
      first.before.match(atCue)?.index ?? first.start);
    set('name', title(0, end));
  }
  return result;
}

function paymentFields(quantities: Quantity[], draft: ComposeDraft, carMileage: number, kilometers: (n: Quantity) => number) {
  const work = draft.kind === 'service' || draft.kind === 'work';
  const nearMileage = (n: Quantity) => carMileage > 0 && Math.abs(kilometers(n) - carMileage) <= carMileage * 0.05;
  const readings = quantities.filter(n => {
    if (n.unit) return isDistance(n);
    if (mileageCue.test(n.before)) return true;
    if (!atCue.test(n.before)) return false;
    const afterPayment = quantities.some(other => other.end < n.start && (!other.unit || other.unit === 'money'));
    return nearMileage(n) || (work && (afterPayment || n.value >= 10000));
  });

  // Classify distances and rates before considering any unmarked amount.
  const amounts = quantities.filter(n => !readings.includes(n) && (!n.unit || n.unit === 'money') && !partCue.test(n.before));
  const rates = amounts.filter(n => isRate(n) || (draft.kind === 'fuel' && /(?:^|\s)at\s+$/u.test(n.before)));
  const candidates = amounts.filter(n => !rates.includes(n) &&
    !(draft.kind === 'fuel' && !n.unit && [80, 92, 95, 98, 100].includes(n.value)));
  const explicit = candidates.filter(n => n.unit === 'money');
  // A model year can follow a part or policy. Round values such as 2000 are prices.
  const modelYear = (n: Quantity) => (work || draft.kind === 'insurance') &&
    n.value >= 1990 && n.value <= 2099 && n.value % 50 !== 0;
  // An unmarked number well below the known mileage cannot be a current reading.
  const priceLimit = Math.max(draft.kind === 'insurance' ? 50000 : 10000, carMileage * 0.5);
  const prices = explicit.length ? explicit : candidates.filter(n => {
    if (nearMileage(n) || n.value >= 10_000_000) return false;
    if (amountCue.test(n.before) && !atCue.test(n.before)) return true;
    if (modelYear(n)) return false;
    if (!work && /(?:^|\s)на\s+$/u.test(n.before) && n.value < 10000) return true;
    if (draft.kind === 'work' && atCue.test(n.before)) return false;
    if (candidates.length !== 1 || n.value >= priceLimit) return false;
    if (draft.kind === 'fuel' && n.value <= 100 && !atCue.test(n.before)) return false;
    return plainAmount(n) || readings.some(reading => reading.start > n.end);
  });
  let amount = unique(prices);
  if (draft.kind === 'fuel' && draft.liters && !candidates.length && rates.length === 1) {
    const rate = rates[0]!;
    if (!/(?:hour|minute|час|минут)/u.test(rate.rest) && !nearMileage(rate) && rate.value < 10000) {
      const total = computeFuelAmountKopecks(String(rate.value), String(draft.liters));
      if (total !== null) amount = total / 100;
    }
  }
  return { readings, prices, amount };
}
