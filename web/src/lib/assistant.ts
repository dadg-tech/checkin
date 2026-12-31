import { t } from "./i18n.ts";
import type { ExpenseSummaryPeriod, MaintenanceItem, ServiceBookResponse } from "@shared/types";
import type { createCarApi } from "./api.ts";
import { getCategoryMeta } from "./categories.ts";
import { formatDateRu, formatMonthRu, shiftMonth } from "./date.ts";
import { buildForecast } from "./forecast.ts";
import { currentCurrency, formatConsumption, formatOdometerKm, formatWrappableKopecks } from "./money.ts";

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
const amount = (value: number | null, currency: string) => value == null ? "" : " · " + formatWrappableKopecks(value, { currency });
const housingCard = /корпус\p{L}*\s+(?:маслян\p{L}*\s+)?фильтр\p{L}*|\b(?:oil )?filter housing\b/u;
const nonEngineFilter = /(?:акпп|мкпп|кпп|трансмис|салон|воздуш|топлив)|\b(?:transmission|cabin|air|fuel)\b/u;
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
    result = result.replace(new RegExp(pattern, "gi"), t("assistant.redacted"));
  }
  return result;
}
const terms = ["масл", "свеч", "фильтр", "диск", "колод", "рычаг", "антифриз", "стойк", "амортиз",
  "рейк", "ремн", "помп", "цеп", "сайлент", "проклад", "акпп", "дворник", "фар", "пружин", "подшипник", "подушк", "пневм", "инжектор", "генератор", "стартер", "печк", "сальник", "кондиционер", "турбин", "радиатор", "шины", "резин", "щетк"];

const englishTerms: [RegExp, RegExp][] = [
  [/\boil\b/, /\boil\b|масл/],
  [/\bfilters?\b/, /\bfilters?\b|фильтр/],
  [/\bbrakes?\b/, /\bbrakes?\b|тормоз/],
  [/\bpads?\b/, /\bpads?\b|колод/],
  [/\b(?:discs?|rotors?)\b/, /\b(?:discs?|rotors?)\b|диск/],
  [/\b(?:coolant|antifreeze)\b/, /\b(?:coolant|antifreeze)\b|антифриз/],
  [/\bbatter(?:y|ies)\b/, /\bbatter(?:y|ies)\b|акб|аккум/],
  [/\bspark plugs?\b/, /\bspark plugs?\b|свеч/],
  [/\b(?:tires?|tyres?)\b/, /\b(?:tires?|tyres?)\b|шин|резин/],
  [/\bwipers?\b/, /\bwipers?\b|дворник|щетк/],
  [/\b(?:shocks?|struts?|shock absorbers?)\b/, /\b(?:shocks?|struts?|shock absorbers?)\b|амортиз|стойк/],
  [/\btransmission\b/, /\btransmission\b|трансмис|акпп|кпп/],
  [/\bfront\b/, /\bfront\b|передн/],
  [/\brear\b/, /\brear\b|задн/],
];

function findTerms(q: string) {
  const keys = terms.filter(word => q.includes(word));
  if (/акб|аккум/.test(q)) keys.push("акб");
  const english = englishTerms.filter(([query]) => query.test(q)).map(([, record]) => record);
  if (keys.length === 0 && english.length === 0) {
    // Match unfamiliar part names instead of presenting unrelated repairs.
    const raw = q.match(/(?:менял[аи]?|ставил[аи]?|замена|гарантия на|артикул)\s+([а-яa-z]{4,})/u)?.[1];
    if (raw && !/^(?:последн|впервые|недавно|раньше|было|были|прошл|меня|машин)/.test(raw)) keys.push(raw.slice(0, 5));
    const subject = q.match(/\b(?:replac(?:e|ed|ement)|warranty (?:on|for)|part number (?:of|for))\s+(?:(?:the|my)\s+)?([a-z]{4,})\b/)?.[1];
    if (subject && !/^(?:last|recently|before|anything|something|parts?)$/.test(subject)) keys.push(subject);
  }
  return (value: string) => {
    const text = lower(value);
    return keys.every(key => text.replace(/аккум/g, "акб").includes(key))
      && english.every(pattern => pattern.test(text));
  };
}

function list(rows: string[], empty: string) {
  if (!rows.length) return empty;
  return rows.slice(0, 5).join("\n") + (rows.length > 5 ? t("assistant.moreRecordsValue", { value: rows.length - 5 }) : "");
}

function workLine(item: ServiceBookResponse["works"][number], currency: string, title = item.title) {
  return title + " · " + date(item.doneDate) + km(item.odometerKm) + amount(item.amountKopecks, currency);
}

function dueLine(item: MaintenanceItem) {
  const deadlines = [item.dueDate && date(item.dueDate), item.dueOdometerKm != null && formatOdometerKm(item.dueOdometerKm)]
    .filter(Boolean).join(t("assistant.or"));
  const overdue = item.status === "overdue" ? t("assistant.overdue") : "";
  return item.title + " — " + (deadlines || t("assistant.noDueDateOrMileage")) + overdue;
}

function expensePeriod(q: string, today: string): { month: string; period: ExpenseSummaryPeriod; label: string } {
  const current = today.slice(0, 7);
  const last = /прошл|предыдущ|\b(?:last|previous)\b/.test(q);
  const explicit = q.match(/(?<!\d)20\d\d(?:-(?:0[1-9]|1[0-2]))?(?!\d)/)?.[0];
  if (/все время|весь период|\b(?:all[ -]time|since the beginning|ever)\b/.test(q)) return { month: current, period: "all", label: t("assistant.allTime") };
  const russianMonth = ["январ", "феврал", "март", "апрел", "мае", "июн", "июл", "август", "сентябр", "октябр", "ноябр", "декабр"]
    .findIndex(stem => q.includes(stem) || (stem === "мае" && /(?:^| )ма[йя](?:[ ?.]|$)/.test(q)));
  const englishMonth = q.match(/\b(?:january|february|march|april|june|july|august|september|october|november|december)\b/)?.[0] ?? (/\b(?:in|for|during) may\b|\bmay 20\d\d\b/.test(q) ? "may" : undefined);
  const named = russianMonth >= 0 ? russianMonth : ["january", "february", "march", "april", "may", "june", "july",
    "august", "september", "october", "november", "december"].findIndex(month => month === englishMonth);
  if (named >= 0) {
    const year = explicit?.slice(0, 4) ?? String(Number(current.slice(0, 4)) - (named + 1 > Number(current.slice(5)) ? 1 : 0));
    const month = year + "-" + String(named + 1).padStart(2, "0");
    return { month, period: "month", label: formatMonthRu(month) };
  }
  if (explicit?.length === 4 || (!explicit && /год|\byear\b/.test(q))) {
    const year = explicit ?? shiftMonth(current, last ? -12 : 0).slice(0, 4);
    return { month: year + "-01", period: "year", label: t(`${year} год`, year) };
  }
  const month = explicit ?? shiftMonth(current, last ? -1 : 0);
  return { month, period: "month", label: formatMonthRu(month) };
}

async function guideAnswer(q: string, filterLeak: boolean, api: AssistantReads, signal: AbortSignal, currency: string): Promise<GarageAnswer | null> {
  const [{ car, works }, { applies, issues, suggestBMW }] = await Promise.all([
    api.getServiceBook(signal), import("./bmw-guide.ts"),
  ]);
  const { selected, year } = suggestBMW(car.name, car.spec, car.vin);
  const source = t("assistant.bmwGuide");
  if (!selected) {
    if (filterLeak) return null;
    return { source, text: t("assistant.couldNotIdentifyTheExactVariantAddThe") };
  }
  const symptoms: [string, RegExp][] = [
    ["антифриз", /\b(?:coolant|antifreeze)\b/], ["свист", /\bwhistl\w*\b/],
    ["теч", /\bleak\w*\b/], ["масл", /\boil\b/], ["шум", /\bnois\w*\b/],
    ["стук", /\bknock\w*\b/], ["вибрац", /\bvibrat\w*\b/],
    ["рывк", /\bjerk\w*\b/], ["перегрев", /\boverheat\w*\b/],
  ];
  const keywords = symptoms.filter(([russian, english]) => q.includes(russian) || english.test(q));
  const overview = !filterLeak && !keywords.length;
  const candidates = issues.filter(i => applies(i, selected, year));
  const found = overview ? candidates : candidates.filter(i => {
    if (filterLeak) return isHousingCard(i);
    const text = lower([i.symptoms, i.title, i.description].join(" "));
    return keywords.some(([russian, english]) => text.includes(russian) || english.test(text));
  }).slice(0, 3);
  const model = [selected.chassis, selected.model, selected.engine, year].filter(Boolean).join(" · ");
  if (!found.length) return { source, text: model + t("assistant.theGuideHasNoMatchingEntriesAFault") };

  const notes = found.filter(i => !i.official);
  const official = found.filter(i => i.official);
  const cardText = (i: typeof found[number]) => "• " + i.title + ". " + i.check + " " + i.scope;
  const sections = [model];
  if (notes.length) sections.push([t("assistant.engineNotes"), ...notes.map(cardText)].join("\n"));
  if (official.length) sections.push([t("assistant.officialCampaignsAndBulletins"), ...official.map(cardText)].join("\n"));
  if (!overview && found.some(isHousingCard)) {
    const rows = works.filter(item => isHousingWork(item.title))
      .map(item => workLine(item, currency, redactIdentifiers(item.title, [car.vin, car.plate])));
    if (rows.length) sections.push(t("assistant.serviceHistory") + list(rows, ""));
  }
  if (official.length) sections.push(t("assistant.theseArePossibleIssuesAskBMWToCheck"));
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
  currency = currentCurrency(),
): Promise<GarageAnswer> {
  const money = (value: number) => formatWrappableKopecks(value, { currency });
  const q = lower(question);
  const matches = findTerms(q);
  const estimateIntent = /смет|заказ.наряд|\b(?:estimate|quote|work order)\b/;
  if (estimateIntent.test(q) || /\n.+\d\s*(?:₽|rub)?\s*$/im.test(q)) {
    const lines = question.split("\n");
    if (lines.length > 1 && estimateIntent.test(lower(lines[0]!)) && !/\d/.test(lines[0]!)) lines.shift();
    const raw = lines.join("\n").trim();
    if (!/\d/.test(raw)) {
      return { source: t("assistant.estimateReview"), text: estimate || t("assistant.addAPhotoPDFOrListOfJobs"), estimateText: "" };
    }
    const [{ works }, warranties, parts, { checkEstimate, formatEstimateReview }] = await Promise.all([
      api.getServiceBook(signal), api.getWarranties(signal), api.getParts(signal), import("./estimate.ts"),
    ]);
    return { source: t("assistant.estimateServiceHistoryAndWarranties"), text: formatEstimateReview(checkEstimate(raw, works, warranties.items, today, parts.items)), estimateText: raw };
  }
  if (/гарант|\bwarrant(?:y|ies)\b/.test(q)) {
    const { items } = await api.getWarranties(signal);
    const rows = items.filter(i => matches(i.title) && (!/действ|актив|на гарант|\b(?:active|valid|under warranty)\b/.test(q) || !i.expired))
      .sort((a,b) => Number(a.expired)-Number(b.expired) || a.endDate.localeCompare(b.endDate))
      .map(i => i.title + " — " + (i.expired ? t("assistant.expired") : t("assistant.active")) + t("assistant.until") + date(i.endDate) +
        (i.endKm == null ? "" : t("assistant.or") + formatOdometerKm(i.endKm)));
    return { source: t("assistant.warranties"), text: list(rows, t("assistant.noMatchingWarrantiesInTheGarage")) };
  }
  const filterLeak = /(?:у|около|возле|под|на)\s+(?:масляно\p{L}*\s+)?фильтр/u.test(q) && /мокр|теч/.test(q)
    || /\b(?:wet|leak\w*)\b.*\bfilter\b|\bfilter\b.*\b(?:wet|leak\w*)\b/.test(q);
  if (bmw && (filterLeak || /слаб|боляч|неисправ|симптом|антифриз.*уход|уходит (?:масл|антифриз)|свист|теч[ьи]|стук|вибраци|перегрев|\b(?:common (?:bmw )?(?:issues|problems)|weak spots?|symptoms?|leak\w*|knock\w*|vibrat\w*|overheat\w*|whistl\w*|jerk\w*|nois\w*|(?:losing|loss of) (?:oil|coolant|antifreeze))\b/.test(q))) {
    const guided = await guideAnswer(q, filterLeak, api, signal, currency);
    if (guided) return guided;
  }
  if (/артикул|запчаст|детал|ставил|\b(?:parts? (?:history|numbers?)|sku|replacement parts?|(?:what|which) parts? (?:did|have|were|was))\b/.test(q)) {
    const { items } = await api.getParts(signal);
    const sku = q.match(/\b(?:sku|part number)(?:\s*[:#]\s*|\s+)([a-z0-9-]*\d[a-z0-9-]*)\b/)?.[1];
    const rows = items.filter(i => matches(i.name) && (!sku || lower(i.sku) === sku)).sort((a, b) => b.doneDate.localeCompare(a.doneDate))
      .map(i => i.name + " · " + i.sku + " · " + date(i.doneDate) + km(i.odometerKm) + amount(i.amountKopecks, currency));
    return { source: t("assistant.partsHistory"), text: list(rows, t("assistant.noRecordsForThoseParts")) };
  }
  if (/отлож|отклады|резерв|прогноз|бюджет|предстоящ.*расход|понадобится|сколько.*(?:готовить|нужно|заложить)|\b(?:forecast|budget|reserve|set aside|upcoming expenses)\b/.test(q)) {
    const [plan, readings] = await Promise.all([api.getMaintenance(signal), api.getOdometer(signal)]);
    const summer = /до лета|\b(?:by|before|until) summer\b/.test(q);
    const months = summer ? 12 : /полгод|6\s*мес|шесть|\b(?:6|six) months?\b|\bhalf a year\b/.test(q) ? 6 : /12|год|\b(?:year|twelve months?)\b/.test(q) ? 12 : 3;
    const forecast = buildForecast(plan.items, readings.items, today, months);
    const target = summer ? String(Number(today.slice(0,4)) + (today.slice(5) >= "06-01" ? 1 : 0)) + "-06-01" : "";
    const entries = summer ? forecast.entries.filter(e => e.date < target) : forecast.entries;
    const total = entries.reduce((sum,e) => sum + (e.amountKopecks ?? 0), 0);
    const source = summer ? t("assistant.forecastThroughJune1Value", { value: target.slice(0, 4) })
      : t("assistant.monthsMonthForecast", { months: months });
    const lines = entries.map(e => date(e.date) + " · " + e.title + (e.amountKopecks == null ? t("assistant.priceUnknown") : amount(e.amountKopecks, currency)));
    const note = forecast.missingTarget.length || forecast.unscheduled.length || forecast.calendarOnly.length || entries.some(e => e.amountKopecks == null) ? t("assistant.somePricesOrDueDatesAreUnknownThe") : "";
    const sum = entries.some(e => e.amountKopecks != null)
      ? t("assistant.maintenanceAndDocumentsWithKnownPrices") + money(total) + (summer ? "." : t("assistant.monthlyReserve") + money(forecast.monthlyReserveKopecks) + ".") + "\n"
      : "";
    return { source, text: sum + list(lines, t("assistant.noItemsWithAKnownDueDateIn")) + note };
  }
  if (/расход топлива|расход бензина|л\/100|литров на 100|\b(?:fuel (?:consumption|economy|efficiency)|gas mileage|mpg)\b/.test(q) && !/потрат|\b(?:spend|spent|cost)\b/.test(q)) {
    const { fuelStats } = await api.getCar(signal);
    const value = fuelStats.avgLitersPer100Km;
    return { source: t("assistant.fuelStops"), text: value == null ? t("assistant.thereAreTooFewFuelRecordsToCalculate") : t("assistant.averageFuelConsumption") + formatConsumption(value) + "." };
  }
  if (/потрат|трат[ыа]|расход|ушло|содержани|\b(?:spend|spent|spending|expenses?|costs?)\b/.test(q)) {
    const { month, period, label } = expensePeriod(q, today);
    const summary = await api.getSummary(month, period, signal);
    const rows = summary.byCategory.filter(c => c.count > 0).map(c => getCategoryMeta(c.category).label + " · " + money(c.totalKopecks));
    return {
      source: t("assistant.expenses") + label,
      text: summary.entryCount ? [t("assistant.total") + money(summary.totalKopecks) + km(summary.distanceKm), ...rows].join("\n") : t("assistant.noExpensesWereRecordedInThisPeriod"),
    };
  }
  const limit = q.match(/до\s*(\d[\d \u00a0]{0,9}?)\s*(тыс|т\.\s*км|км|[кk](?=[\s?.,!]|$)|(?=[?.,!]|$))/)
    ?? q.match(/\b(?:by|before|up to|until|due at)\s+((?:\d{1,3}(?:[ ,]\d{3}){1,2}|\d{1,9}))\s*(thousand|k|km|kilometers?|kilometres?)(?![a-z])/);
  if (limit || /предстоит|когда (?:менять|нужно|делать|то)|следующ|ближайш|просроч|план|пора|что (с |по )?(то|машин)|^(то|обслуживание)[? ]*$|\b(?:overdue|upcoming maintenance|maintenance (?:due|schedule|plan)|next (?:service|maintenance)|(?:what|when) .{0,30}\bdue)\b|^maintenance[? ]*$/.test(q)) {
    const { items, odometerKm } = await api.getMaintenance(signal);
    const target = limit ? Number(limit[1]!.replace(/[\s,]/g, "")) * (/^(?:тыс|т\.|[кk]$|thousand)/.test(limit[2]!) ? 1000 : 1) : null;
    if (target != null && target > 9_999_999) return { source: t("assistant.maintenancePlan"), text: t("assistant.enterTheMileageInKilometers") };
    if (target != null && target < odometerKm) return { source: t("assistant.maintenancePlan"), text: t("assistant.currentMileageIsAlreadyAboveThatValue") + formatOdometerKm(odometerKm) + "." };
    const filtered = items.filter(i => matches(i.title) && (!/просроч|\boverdue\b/.test(q) || i.status === "overdue") &&
      (target == null || i.dueOdometerKm != null && i.dueOdometerKm <= target));
    if (target != null) filtered.sort((a,b) => a.dueOdometerKm! - b.dueOdometerKm!);
    return {
      source: target == null ? t("assistant.maintenanceAndDocumentSchedule") : t("assistant.nextItemsDueBy") + formatOdometerKm(target),
      text: list(filtered.map(dueLine), t("assistant.noMatchingItemsInTheSchedule")) +
        (target != null ? t("assistant.thisShowsTheNextMileageBasedDeadlinesCalendar") : ""),
    };
  }
  if (/пробег|\b(?:mileage|odometer)\b/.test(q) && !/менял|замен|делал|\b(?:replac\w*|repair\w*)\b/.test(q)) {
    const car = await api.getCar(signal);
    return { source: t("assistant.odometer"), text: car.odometerUpdatedAt ? formatOdometerKm(car.odometerKm) + " · " + date(car.odometerUpdatedAt.slice(0,10)) : t("assistant.addYourFirstOdometerReading") };
  }
  if (/менял|замен|делал|работ|ремонт|истори|последн|\b(?:replac\w*|repair\w*|history|last (?:service|oil change|changed)|service book|did .{0,35} change)\b/.test(q) || !matches("")) {
    const { works } = await api.getServiceBook(signal);
    const rows = works.filter(i => matches(i.title)).map(i => workLine(i, currency));
    return { source: t("assistant.serviceHistory2"), text: list(rows, t("assistant.noMatchingWorkInTheServiceHistory")) };
  }
  return { source: t("assistant.assistant"), text: t("assistant.tryAskingAboutMaintenanceDeadlinesExpensesMileageWarranties") };
}
