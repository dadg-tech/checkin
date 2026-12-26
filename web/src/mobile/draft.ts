/* Local parser for Russian record drafts. No state or network access. */

export type ComposeKind = "fuel" | "wash" | "parking" | "insurance" | "service" | "expense" |
  "note" | "odometer" | "issue" | "work" | "reminder" | "park" | "trip";

interface ComposeDraft {
  kind: ComposeKind;
  amount?: number;
  km?: number;
  minutes?: number;
  liters?: number;
  name?: string;
  fuel?: string;
  station?: string;
}

type Measure = "liters" | "km" | "hours" | "minutes" | "money" | "other";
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
  ['liters', unit('литр(?:а|ов)?|л\\.?')],
  ['km', unit('километр(?:а|ов)?|км\\.?')],
  ['hours', unit('час(?:а|ов)?|ч\\.?')],
  ['minutes', unit('минут(?:а|у)?|мин\\.?')],
  ['money', unit('₽|руб(?:ль|ля|лей|\\.)?|р\\.?')],
  ['other', unit('коп(?:ейка|ейки|еек|\\.)?|месяц(?:а|ев)?|день|дня|дней|недел(?:я|ю|и|ь)|год(?:а)?|лет|сут(?:ки|ок)|штук[аи]?|шт\\.?|колес[ао]?|процент(?:а|ов)?|%|\\$|€|доллар(?:а|ов)?|евро')]
];
const amountCue = /(?:^|[^\p{L}\p{N}])(?:за|на|сумма|заплатил[аи]?|потратил[аи]?|обошл[ао]сь|стоимость|стоит|стоил[аои]?)\s*[:=]?\s*$/u;
const budgetCue = /(?:^|[^\p{L}\p{N}])(?:с\s+)?бюджет(?:ом)?(?:\s+в)?\s*[:=—-]?\s*$/u;
const intervalCue = /(?:^|[^\p{L}\p{N}])(?:через|каждые|интервал)\s*[:=]?\s*$/u;
const shorthand = leading('мойка|автомойка|парковка|стоянка|страховка|страхование|осаго|каско|сервис|то|ремонт|расход(?:ы)?|трата');
const rateCue = /(?:^|[^\p{L}\p{N}])(?:по|цена|тариф)(?:\s+за\s+(?:литр|час|минуту))?\s*[:=]?\s*$/u;
const rateUnit = /^\s*(?:\/\s*|за\s+(?:(?:1|один|одну)\s+)?)(?:литр|л|час|ч|минуту|мин)(?![\p{L}\p{N}])/u;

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
    const ambiguous = /(?:\d\s*[-–—/:]|[-+−]|(?:^|\s)(?:от|до|или|между)\s*)$/u.test(before) ||
      /^\s*(?:[-–—/:]\s*\d|(?:или|до)\s+(?:\d|[\p{L}]))/u.test(rest);
    if (Number.isFinite(value) && !ambiguous && !/\p{L}$/u.test(before) &&
        (measure || !/^\p{L}/u.test(after))) {
      result.push({ value, start, end: end + unitLength, before, after, rest, unit: measure?.[0] });
    }
    i = j;
  }
  return result;
}

function unique(values: Quantity[]) {
  const first = values[0]?.value;
  return values.every(n => n.value === first) ? first : undefined;
}
const fuelWords = word('азс|заправк[аиуе]|заправил(?:ся|ась|ись|а|и)?|заправлен[ао]?|бензин(?:а|ом)?|дизел(?:ь|я|ем)|дт|топливо');
const washWords = word('автомойк[аиуе]|мойк[аиуе]|помыл[аи]?|вымыл[аи]?');
const parkStart = word('припарковал(?:ся|ась|ись)|запарковал(?:ся|ась|ись)|поставил[аи]?\\s+(?:машину|авто)|начал[аи]?\\s+парковку');
const parkingWords = word('парковк[аиуе]|стоянк[аиуе]');
const paymentWords = word('платеж|оплат[аиу]|оплатил[аи]?|заплатил[аи]?|списали|стоимость');
const insuranceWords = word('осаго|каско|страховк[аиуе]|страхов[а-я]+\\s+полис|застраховал[аи]?');
const workWords = word('поменял[аи]?|заменил[аи]?|заменить|замена|починил[аи]?|отремонтировал[аи]?|устранил[аи]?|ремонт|сервис|обслуживание|техобслуживание|шиномонтаж');
const completedWork = word('поменял[аи]?|заменил[аи]?|починил[аи]?|отремонтировал[аи]?|устранил[аи]?');
const maintenance = /^ТО(?:[-–]\d+)?(?![\p{L}\p{N}])/u;
const issueWords = word('стук(?:и)?|скрип(?:ит|ят|ы)?|вибраци[яию]|шум(?:ит)?|теч[еь]т?|загорел[ао]сь|не\\s+заводится|тянет\\s+(?:вправо|влево)|неисправност[ьи]');
const expenseWords = word('расход[ы]?|трата|покупк[аи]|купил[аи]?|потратил[аи]?|заплатил[аи]?|оплатил[аи]?|списали');
const trip = leading('(?:(?:начать|начали|новая|создай)\\s+)?поездк[ау]|поехал[аи]?|ед(?:ем|у)|отправил(?:ся|ась|ись)');
const reminder = leading('напомни(?:те)?(?:\\s+мне)?|(?:(?:поставь|создай|добавь)\\s+)?напоминание');
const odometer = leading('(?:(?:запиши|обнови|зафиксируй|укажи)\\s+)?(?:текущий\\s+)?(?:пробег|(?:на\\s+)?одометр(?:е)?)');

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

export function parseComposeDraft(text: string): ComposeDraft {
  const original = text.trim();
  const normalized = original.toLowerCase().replace(/ё/g, 'е');
  const quantities = numbers(normalized);
  const plainAmount = (n: Quantity) => !n.unit && !/^\s*[-‑–]\p{L}/u.test(n.after) &&
    (!clean(n.after) || /^[\s]*[,;]/u.test(n.after));
  const isRate = (n: Quantity) => rateCue.test(n.before) || rateUnit.test(n.rest);
  const cash = quantities.filter(n => n.unit === 'money' && !isRate(n));
  const short = normalized.match(shorthand);
  const writtenAmount = quantities.filter(n => cash.includes(n) || (!isRate(n) && plainAmount(n) &&
    (amountCue.test(n.before) || (short && /^[\s:=—–-]*$/u.test(n.before.slice(short[0].length)) && n.start >= short[0].length))));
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

  if (task) {
    result.kind = 'reminder';
    const after = normalized.slice(task[0].length);
    const schedule = after.search(/(?<![\p{L}])(?:через|каждые|интервал|завтра|послезавтра|сегодня|когда)(?![\p{L}])/u);
    const intervals = quantities.filter(n => n.unit === 'km' && intervalCue.test(n.before));
    const taskTitle = title(task[0].length, schedule < 0 ? undefined : task[0].length + schedule);
    const interval = intervals.length === 1 ? intervals[0] : undefined;
    set('name', !taskTitle && interval && intervalCue.test(after.slice(0, interval.start - task[0].length))
      ? title(interval.end) : taskTitle);
    set('km', unique(intervals));
  } else if (journey) {
    result.kind = 'trip';
    const tail = normalized.slice(journey[0].length);
    const destination = tail.match(/^[\s:—–-]*(?:(?:в|на)\s+)?/u)![0];
    const detail = tail.search(/(?<![\p{L}])(?:с\s+бюджетом|бюджет(?:ом)?|завтра|послезавтра|сегодня|на\s+выходные)(?![\p{L}])/u);
    if (detail < 0 || detail >= destination.length) {
      set('name', title(journey[0].length + destination.length, detail < 0 ? undefined : journey[0].length + detail));
    }
    set('amount', unique(quantities.filter(n => budgetCue.test(n.before) && (!n.unit || n.unit === 'money') && !isRate(n))));
  } else if (meter) {
    result.kind = 'odometer';
    set('km', unique(quantities.filter(n => (!n.unit || n.unit === 'km') &&
      n.start >= meter[0].length && /^[\s:=—–-]*$/u.test(n.before.slice(meter[0].length)) && (n.unit || plainAmount(n)))));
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
      rate.unit === 'money' && rateUnit.test(rate.rest) && rate.end <= n.start &&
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
  } else if (workWords.test(normalized) || maintenance.test(original)) {
    result.kind = completedWork.test(normalized) ? 'work' : 'service';
    const cost = writtenAmount[0];
    set('name', title(0, cost ? cost.before.match(amountCue)?.index ?? cost.start : undefined));
  } else if (issueWords.test(normalized)) {
    result.kind = 'issue';
    set('name', title(0));
  } else if (expenseWords.test(normalized) || cash.length) {
    result.kind = 'expense';
  }

  if (['fuel', 'wash', 'parking', 'insurance', 'service', 'expense', 'work'].includes(result.kind)) set('amount', unique(writtenAmount));
  return result;
}
