import type { ExpenseSummaryPeriod, MaintenanceItem, ServiceBookResponse } from "@shared/types";
import type { createCarApi } from "./api.ts";
import { getCategoryMeta } from "./categories.ts";
import { formatDateRu, formatMonthRu, shiftMonth } from "./date.ts";
import { buildForecast } from "./forecast.ts";
import { formatConsumption, formatOdometerKm, formatWrappableKopecks as money } from "./money.ts";

// Explicit allowlist of reads. No mutation, attachment or passport API is exposed.
export type AssistantReads = Pick<ReturnType<typeof createCarApi>,
  "getServiceBook" | "getSummary" | "getWarranties" | "getMaintenance" |
  "getOdometer" | "getCar" | "getParts">;

export interface GarageAnswer {
  source: string;
  text: string;
  links?: { title: string; url: string }[];
  estimateText?: string;
}

const date = (value: string) => formatDateRu(value, 0);
const lower = (value: string) => value.toLowerCase().replaceAll("ё", "е");
const km = (value: number | null) => value == null ? "" : " · " + formatOdometerKm(value);
const amount = (value: number | null) => value == null ? "" : " · " + money(value);
const housingCard = /корпус\p{L}*\s+(?:маслян\p{L}*\s+)?фильтр\p{L}*/u;
const nonEngineFilter = /(?:акпп|мкпп|кпп|трансмис|салон|воздуш|топлив)/u;
const isHousingCard = (i: { title: string; symptoms: string; description: string }) =>
  housingCard.test(lower([i.title, i.symptoms, i.description].join(" ")));
const isHousingWork = (title: string) => {
  const normalized = lower(title);
  return housingCard.test(normalized) && !nonEngineFilter.test(normalized);
};

function redactIdentifiers(text: string, identifiers: string[]) {
  let result = text;
  for (const raw of identifiers) {
    const compact = raw.replace(/[\s-]+/g, "");
    if (!compact) continue;
    const pattern = [...compact].map(ch => ch.replace(/[.*+?^$(){}|[\]\\]/g, "\\$&")).join("[\\s-]*");
    result = result.replace(new RegExp(pattern, "gi"), "[скрыто]");
  }
  return result;
}
const terms = ["масл", "свеч", "фильтр", "диск", "колод", "рычаг", "антифриз", "стойк", "амортиз",
  "рейк", "ремн", "помп", "цеп", "сайлент", "проклад", "акпп", "дворник", "фар", "пружин", "подшипник", "подушк", "пневм", "инжектор", "генератор", "стартер", "печк", "сальник", "кондиционер", "турбин", "радиатор", "шины", "резин", "щетк"];

function findTerms(q: string) {
  const keys = terms.filter(word => q.includes(word));
  if (/акб|аккум/.test(q)) keys.push("акб");
  if (keys.length === 0) {
    // Match unfamiliar part names instead of presenting unrelated repairs.
    const raw = q.match(/(?:менял[аи]?|ставил[аи]?|замена|гарантия на|артикул)\s+([а-яa-z]{4,})/u)?.[1];
    if (raw && !/^(?:последн|впервые|недавно|раньше|было|были|прошл|меня|машин)/.test(raw)) keys.push(raw.slice(0, 5));
  }
  return (value: string) => {
    const text = lower(value).replace(/аккум/g, "акб");
    return keys.every(key => text.includes(key));
  };
}

function list(rows: string[], empty: string) {
  if (!rows.length) return empty;
  return rows.slice(0, 5).join("\n") + (rows.length > 5 ? "\nЕщё записей — " + (rows.length - 5) : "");
}

function workLine(item: ServiceBookResponse["works"][number], title = item.title) {
  return title + " · " + date(item.doneDate) + km(item.odometerKm) + amount(item.amountKopecks);
}

function dueLine(item: MaintenanceItem) {
  const deadlines = [item.dueDate && date(item.dueDate), item.dueOdometerKm != null && formatOdometerKm(item.dueOdometerKm)]
    .filter(Boolean).join(" или ");
  const overdue = item.status === "overdue" ? " · просрочено" : "";
  return item.title + " — " + (deadlines || "срок не указан") + overdue;
}

function expensePeriod(q: string, today: string): { month: string; period: ExpenseSummaryPeriod; label: string } {
  const current = today.slice(0, 7);
  const last = /прошл|предыдущ/.test(q);
  const explicit = q.match(/(?<!\d)20\d\d(?:-(?:0[1-9]|1[0-2]))?(?!\d)/)?.[0];
  if (/все время|весь период/.test(q)) return { month: current, period: "all", label: "За всё время" };
  const named = ["январ", "феврал", "март", "апрел", "мае", "июн", "июл", "август", "сентябр", "октябр", "ноябр", "декабр"]
    .findIndex(stem => q.includes(stem) || (stem === "мае" && /(?:^| )ма[йя](?:[ ?.]|$)/.test(q)));
  if (named >= 0) {
    const year = explicit?.slice(0, 4) ?? String(Number(current.slice(0, 4)) - (named + 1 > Number(current.slice(5)) ? 1 : 0));
    const month = year + "-" + String(named + 1).padStart(2, "0");
    return { month, period: "month", label: formatMonthRu(month) };
  }
  if (explicit?.length === 4 || (!explicit && /год/.test(q))) {
    const year = explicit ?? shiftMonth(current, last ? -12 : 0).slice(0, 4);
    return { month: year + "-01", period: "year", label: year + " год" };
  }
  const month = explicit ?? shiftMonth(current, last ? -1 : 0);
  return { month, period: "month", label: formatMonthRu(month) };
}

async function guideAnswer(q: string, filterLeak: boolean, api: AssistantReads, signal: AbortSignal): Promise<GarageAnswer | null> {
  const [{ car, works }, { applies, issues, suggestBMW }] = await Promise.all([
    api.getServiceBook(signal), import("./bmw-guide.ts"),
  ]);
  const { selected, year } = suggestBMW(car.name, car.spec, car.vin);
  const source = "Справочник BMW";
  if (!selected) {
    if (filterLeak) return null;
    return { source, text: "Не удалось однозначно определить модификацию. Уточните модель, кузов и двигатель в паспорте или выберите их в справочнике BMW." };
  }
  const keywords = ["антифриз", "свист", "теч", "масл", "шум", "стук", "вибрац", "рывк", "перегрев"].filter(k => q.includes(k));
  const overview = !filterLeak && !keywords.length;
  const candidates = issues.filter(i => applies(i, selected, year));
  const found = overview ? candidates : candidates.filter(i => filterLeak
    ? isHousingCard(i)
    : keywords.some(k => lower([i.symptoms, i.title, i.description].join(" ")).includes(k))).slice(0, 3);
  const model = [selected.chassis, selected.model, selected.engine, year].filter(Boolean).join(" · ");
  if (!found.length) return { source, text: model + "\nВ справочнике нет подходящих материалов. Это не исключает неисправность." };

  const notes = found.filter(i => !i.official);
  const official = found.filter(i => i.official);
  const cardText = (i: typeof found[number]) => "• " + i.title + ". " + i.check + " " + i.scope;
  const sections = [model];
  if (notes.length) sections.push(["Заметки по двигателю", ...notes.map(cardText)].join("\n"));
  if (official.length) sections.push(["Официальные кампании и бюллетени", ...official.map(cardText)].join("\n"));
  if (!overview && found.some(isHousingCard)) {
    const rows = works.filter(item => isHousingWork(item.title))
      .map(item => workLine(item, redactIdentifiers(item.title, [car.vin, car.plate])));
    if (rows.length) sections.push("Сервисная книжка\n" + list(rows, ""));
  }
  if (official.length) sections.push("Это возможные случаи. Применимость кампаний к машине проверяют по VIN у BMW.");
  return {
    source,
    text: sections.join("\n\n"),
    links: [...new Map([...notes, ...official].map(i => [i.url, { title: i.source, url: i.url }])).values()],
  };
}

// Read the minimum necessary sections on demand. Never serialize API objects
// into the optional provider request. For example, VIN only selects a local variant.
export async function garageAnswer(
  question: string, api: AssistantReads, today: string, signal: AbortSignal, estimate?: string, bmw = true,
): Promise<GarageAnswer> {
  const q = lower(question);
  const matches = findTerms(q);
  if (/смет|заказ.наряд/.test(q) || /\n.+\d\s*₽?\s*$/m.test(q)) {
    const lines = question.split("\n");
    if (lines.length > 1 && /смет|заказ.наряд/.test(lower(lines[0]!)) && !/\d/.test(lines[0]!)) lines.shift();
    const raw = lines.join("\n").trim();
    if (!/\d/.test(raw)) {
      return { source: "Проверка сметы", text: estimate || "Добавьте фото, PDF или список работ с ценами в разделе проверки сметы.", estimateText: "" };
    }
    const [{ works }, warranties, parts, { checkEstimate, formatEstimateReview }] = await Promise.all([
      api.getServiceBook(signal), api.getWarranties(signal), api.getParts(signal), import("./estimate.ts"),
    ]);
    return { source: "Смета · работы и гарантии", text: formatEstimateReview(checkEstimate(raw, works, warranties.items, today, parts.items)), estimateText: raw };
  }
  if (/гарант/.test(q)) {
    const { items } = await api.getWarranties(signal);
    const rows = items.filter(i => matches(i.title) && (!/действ|актив|на гарант/.test(q) || !i.expired))
      .sort((a,b) => Number(a.expired)-Number(b.expired) || a.endDate.localeCompare(b.endDate))
      .map(i => i.title + " — " + (i.expired ? "истекла" : "действует") + " · до " + date(i.endDate) +
        (i.endKm == null ? "" : " или " + formatOdometerKm(i.endKm)));
    return { source: "Гарантии", text: list(rows, "Подходящих гарантий в гараже нет.") };
  }
  const filterLeak = /(?:у|около|возле|под|на)\s+(?:масляно\p{L}*\s+)?фильтр/u.test(q) && /мокр|теч/.test(q);
  if (bmw && (filterLeak || /слаб|боляч|неисправ|симптом|антифриз.*уход|уходит (?:масл|антифриз)|свист|теч[ьи]|стук|вибраци|перегрев/.test(q))) {
    const guided = await guideAnswer(q, filterLeak, api, signal);
    if (guided) return guided;
  }
  if (/артикул|запчаст|детал|ставил/.test(q)) {
    const { items } = await api.getParts(signal);
    const rows = items.filter(i => matches(i.name)).sort((a, b) => b.doneDate.localeCompare(a.doneDate))
      .map(i => i.name + " · " + i.sku + " · " + date(i.doneDate) + km(i.odometerKm) + amount(i.amountKopecks));
    return { source: "История деталей", text: list(rows, "Нет записей о таких деталях.") };
  }
  if (/отлож|отклады|резерв|прогноз|бюджет|предстоящ.*расход|понадобится|сколько.*(?:готовить|нужно|заложить)/.test(q)) {
    const [plan, readings] = await Promise.all([api.getMaintenance(signal), api.getOdometer(signal)]);
    const summer = /до лета/.test(q);
    const months = summer ? 12 : /полгод|6\s*мес|шесть/.test(q) ? 6 : /12|год/.test(q) ? 12 : 3;
    const forecast = buildForecast(plan.items, readings.items, today, months);
    const target = summer ? String(Number(today.slice(0,4)) + (today.slice(5) >= "06-01" ? 1 : 0)) + "-06-01" : "";
    const entries = summer ? forecast.entries.filter(e => e.date < target) : forecast.entries;
    const total = entries.reduce((sum,e) => sum + (e.amountKopecks ?? 0), 0);
    const source = summer ? "Прогноз до 1 июня " + target.slice(0,4) : "Прогноз на " + months + " мес.";
    const lines = entries.map(e => date(e.date) + " · " + e.title + (e.amountKopecks == null ? " · без цены" : amount(e.amountKopecks)));
    const note = forecast.missingTarget.length || forecast.unscheduled.length || forecast.calendarOnly.length || entries.some(e => e.amountKopecks == null) ? "\nЧасть цен или сроков неизвестна. Оценка неполная." : "";
    const sum = entries.some(e => e.amountKopecks != null)
      ? "ТО и документы по известным ценам — " + money(total) + (summer ? "." : ". Резерв в месяц — " + money(forecast.monthlyReserveKopecks) + ".") + "\n"
      : "";
    return { source, text: sum + list(lines, "На этот период нет дел с известным сроком.") + note };
  }
  if (/расход топлива|расход бензина|л\/100|литров на 100/.test(q) && !/потрат/.test(q)) {
    const { fuelStats } = await api.getCar(signal);
    const value = fuelStats.avgLitersPer100Km;
    return { source: "Заправки", text: value == null ? "Для расчёта расхода не хватает данных заправок." : "Средний расход — " + formatConsumption(value) + "." };
  }
  if (/потрат|трат[ыа]|расход|ушло|содержани/.test(q)) {
    const { month, period, label } = expensePeriod(q, today);
    const summary = await api.getSummary(month, period, signal);
    const rows = summary.byCategory.filter(c => c.count > 0).map(c => getCategoryMeta(c.category).label + " · " + money(c.totalKopecks));
    return {
      source: "Расходы · " + label,
      text: summary.entryCount ? ["Всего " + money(summary.totalKopecks) + km(summary.distanceKm), ...rows].join("\n") : "За этот период расходы не записаны.",
    };
  }
  const limit = q.match(/до\s*(\d[\d \u00a0]{0,9}?)\s*(тыс|т\.\s*км|км|[кk](?=[\s?.,!]|$)|(?=[?.,!]|$))/);
  if (limit || /предстоит|когда (?:менять|нужно|делать|то)|следующ|ближайш|просроч|план|пора|что (с |по )?(то|машин)|^(то|обслуживание)[? ]*$/.test(q)) {
    const { items, odometerKm } = await api.getMaintenance(signal);
    const target = limit ? Number(limit[1]!.replace(/\s/g,"")) * (["км",""].includes(limit[2]!) ? 1 : 1000) : null;
    if (target != null && target > 9_999_999) return { source: "План ТО", text: "Уточните пробег в километрах." };
    if (target != null && target < odometerKm) return { source: "План ТО", text: "Текущий пробег уже выше этого значения — " + formatOdometerKm(odometerKm) + "." };
    const filtered = items.filter(i => matches(i.title) && (!/просроч/.test(q) || i.status === "overdue") &&
      (target == null || i.dueOdometerKm != null && i.dueOdometerKm <= target));
    if (target != null) filtered.sort((a,b) => a.dueOdometerKm! - b.dueOdometerKm!);
    return {
      source: target == null ? "План ТО и документов" : "Следующие сроки до " + formatOdometerKm(target),
      text: list(filtered.map(dueLine), "Нет подходящих дел в плане.") +
        (target != null ? "\nУчитываются только ближайшие сроки по пробегу. Календарные сроки могут наступить раньше." : ""),
    };
  }
  if (/пробег/.test(q) && !/менял|замен|делал/.test(q)) {
    const car = await api.getCar(signal);
    return { source: "Одометр", text: car.odometerUpdatedAt ? formatOdometerKm(car.odometerKm) + " · " + date(car.odometerUpdatedAt.slice(0,10)) : "Добавьте первый замер пробега." };
  }
  if (/менял|замен|делал|работ|ремонт|истори|последн/.test(q) || !matches("")) {
    const { works } = await api.getServiceBook(signal);
    const rows = works.filter(i => matches(i.title)).map(i => workLine(i));
    return { source: "Сервисная книжка", text: list(rows, "В истории нет работ с таким названием.") };
  }
  return { source: "Помощник", text: "Попробуйте спросить о сроках ТО, расходах, пробеге, гарантиях, запчастях или слабых местах BMW." };
}
