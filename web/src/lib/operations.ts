import { language } from "./i18n.ts";
import english from "./locales/operations.en.json" with { type: "json" };
import catalog from "../../../server/internal/domain/operations.json" with { type: "json" };

type Operation = { code: string; title: string; shortTitle?: string; scope?: string };
const translations: Record<string, Omit<Operation, "code">> = english;
export const operations: readonly Operation[] = language === "en"
  ? catalog.map(item => ({ ...item, ...translations[item.code] }))
  : catalog;

// Only a full match suggests an operation. Never merge a part with its
// installation, both axles, or an oil change with a gearbox service.
// Keep this in step with server/internal/domain/operations.go.
function key(title: string) {
  return title.toLowerCase().replaceAll("ё", "е").replaceAll("+", " плюс ").replace(/[^\p{L}\d]+/gu, " ").trim();
}

const aliases = new Map<string, string>();
const loose = new Map<string, string>();

const jobVerbs = new Set(["замена", "установка", "регулировка", "диагностика", "развал", "сход", "компьютерная", "ремонт", "снятие"]);
const stopwords = new Set(["в", "во", "на", "по", "для", "из", "от", "при", "к", "ко"]);
const units = new Set(["шт", "штука", "штуки", "штук", "л", "литр", "литра", "литров", "компл", "комплект", "комплекта", "ед"]);
const brands = new Set(["ngk", "bosch", "denso", "champion", "brisk", "mann", "mahle", "knecht", "filtron", "febi", "brembo", "ate", "trw", "textar", "ferodo", "mobil", "shell", "castrol", "motul", "zic", "ravenol", "elf", "total", "lukoil", "rowe", "pentosin", "sachs", "valeo", "gates", "skf", "zimmermann", "liqui", "moly", "hella", "lemforder", "ctr", "lynx"]);
const abbreviations: Record<string, string[]> = {
  тж: ["тормозной", "жидкости"], ож: ["охлаждающей", "жидкости"], двс: ["двигателя"], акб: ["аккумулятора"],
  атф: ["atf"], atf: ["atf"], пер: ["передних"], перед: ["передних"], передн: ["передних"], зад: ["задних"], задн: ["задних"],
  спереди: ["передних"], сзади: ["задних"], салонник: ["салонного", "фильтра"], салонника: ["салонного", "фильтра"],
  воздушник: ["воздушного", "фильтра"], воздушника: ["воздушного", "фильтра"], тосол: ["антифриза"], тосола: ["антифриза"],
  тормозуха: ["тормозной", "жидкости"], тормозухи: ["тормозной", "жидкости"], микрофильтр: ["салонного", "фильтра"], микрофильтра: ["салонного", "фильтра"],
};
const stems: Record<string, string> = {
  масла: "масло", маслу: "масло", маслом: "масло", моторного: "моторное", моторных: "моторное", моторная: "моторное", моторную: "моторное",
  фильтра: "фильтр", фильтром: "фильтр", фильтров: "фильтр", масляного: "масляный", масляным: "масляный", масляные: "масляный", масляная: "масляный",
  колодок: "колодки", колодка: "колодки", колодку: "колодки", колодками: "колодки", свечей: "свечи", свеча: "свечи", свечу: "свечи", свечами: "свечи",
  дисков: "диски", диска: "диски", диск: "диски", дисками: "диски", жидкости: "жидкость", жидкостью: "жидкость",
  передних: "передние", переднего: "передние", передняя: "передние", передней: "передние", переднем: "передние", переднюю: "передние",
  задних: "задние", заднего: "задние", задняя: "задние", задней: "задние", заднем: "задние", заднюю: "задние",
  тормозных: "тормозные", тормозной: "тормозные", тормозную: "тормозные", тормозная: "тормозные",
  воздушного: "воздушный", воздушные: "воздушный", воздуха: "воздушный", воздушная: "воздушный",
  салонного: "салонный", салонных: "салонный", салона: "салонный", салонная: "салонный",
  топливного: "топливный", топлива: "топливный", топливная: "топливный",
  охлаждающей: "охлаждающая", охлаждающую: "охлаждающая", охлаждающею: "охлаждающая",
  антифриза: "антифриз", антифризу: "антифриз", аккумулятора: "аккумулятор", аккумулятору: "аккумулятор",
  рычага: "рычаг", рычагов: "рычаг", рычаги: "рычаг", рычагом: "рычаг",
  сайлентблока: "сайлентблок", сайлентблоков: "сайлентблок", сайлентблоки: "сайлентблок", сайлентблоком: "сайлентблок",
  цепи: "цепь", цепью: "цепь", ремня: "ремень", ремнем: "ремень",
  редуктора: "редуктор", редукторе: "редуктор", редуктору: "редуктор", дифференциала: "редуктор", дифференциал: "редуктор", дифференциале: "редуктор",
  замены: "замена", замену: "замена", установки: "установка", установку: "установка", установке: "установка",
  регулировки: "регулировка", регулировку: "регулировка", углов: "углы", угла: "углы", колес: "колеса", колеса: "колеса",
  схождения: "схождение", развала: "развал", коробки: "коробка", коробку: "коробка", коробке: "коробка",
  автоматической: "автоматическая", автоматическую: "автоматическая", механической: "механическая", механическую: "механическая",
  подвески: "подвеска", подвеску: "подвеска", кондиционера: "кондиционер",
};
const noise = new Set(["полная", "полный", "полную", "полного", "оси", "ось", "оригинал", "оригинальный", "оригинального", "оригинальная", "новый", "новая", "новые", "нового", "новых", "новую"]);

function hasJoiner(value: string) {
  return value.split(" ").some(token => token === "и" || token === "или" || token === "также" || token === "плюс");
}

function looseKey(value: string) {
  let fields = value.split(" ").filter(Boolean);
  if (fields.length >= 2 && /^\d+$/u.test(fields[0]!) && jobVerbs.has(fields[1]!)) fields = fields.slice(1);
  if (fields.length >= 2 && (fields[0] === "работа" || fields[0] === "услуга" || fields[0] === "работы")) fields = fields.slice(1);
  const expanded: string[] = [];
  for (const field of fields) expanded.push(...(abbreviations[field] ?? [field]));
  const stemmed: string[] = [];
  for (let i = 0; i < expanded.length; i++) {
    const token = expanded[i]!;
    if (stopwords.has(token) || brands.has(token) || /^\d+w\d+$/u.test(token)) continue;
    if (/^\d+w$/u.test(token)) {
      if (/^\d+$/u.test(expanded[i + 1] ?? "")) i++;
      continue;
    }
    stemmed.push(stems[token] ?? token);
  }
  if (stemmed.includes("диски")) {
    for (let i = 0; i < stemmed.length; i++) {
      if (["2", "двух", "две", "пара", "пары", "пару"].includes(stemmed[i]!)) stemmed[i] = "пара";
    }
  }
  const cleaned: string[] = [];
  for (let i = 0; i < stemmed.length; i++) {
    const token = stemmed[i]!;
    if (units.has(token)) {
      if (/^\d+$/u.test(cleaned.at(-1) ?? "")) cleaned.pop();
      if (/^\d+$/u.test(stemmed[i + 1] ?? "")) i++;
      continue;
    }
    cleaned.push(token);
  }
  const set = new Set(cleaned.filter(Boolean));
  rewrite(set);
  return [...set].sort().join(" ");
}

function rewrite(set: Set<string>) {
  const has = (token: string) => set.has(token);
  const del = (...tokens: string[]) => { for (const token of tokens) set.delete(token); };
  if (has("автоматическая") && has("коробка")) { del("автоматическая", "коробка"); set.add("акпп"); }
  if (has("механическая") && has("коробка")) { del("механическая", "коробка"); set.add("мкпп"); }
  if (has("воздушный") && has("фильтр")) del("двигателя", "двс", "моторное");
  if ((has("сход") && has("развал")) || (has("развал") && (has("схождение") || has("развала"))) || has("развалсхождение")) {
    del("сход", "развал", "схождение", "развала", "регулировка", "3d");
    set.add("развалсхождение");
  }
  if (has("углы") && has("установка") && has("колеса")) {
    del("углы", "установка", "колеса", "регулировка");
    set.add("развалсхождение");
  }
  if (has("диски")) {
    let paired = false;
    for (const word of ["двух", "две", "пара", "пары", "пару", "2"]) if (has(word)) { del(word); paired = true; }
    if (paired) set.add("пара");
  }
  if (has("свечи")) del("зажигания");
  if (has("рычаг") || has("сайлентблок")) del("подвеска");
  if (has("редуктор")) del("передние", "задние");
  if (has("аккумулятор") && has("установка")) { del("установка"); set.add("замена"); }
  if (has("кондиционер") && has("фильтр")) { del("кондиционер"); set.add("салонный"); }
  if ((has("цепь") || has("ремень")) && (has("газораспределения") || has("грм"))) { del("газораспределения"); set.add("грм"); }
  if (has("диагностика") && has("компьютерная") && !has("подвеска")) { del("компьютерная"); set.add("двигателя"); }
  const transmission = has("акпп") || has("мкпп") || has("редуктор");
  if (has("акпп") && !has("мкпп") && !has("редуктор") && !has("двигателя") && !has("двс") && (has("масло") || has("жидкость") || has("atf") || has("моторное"))) {
    del("масло", "жидкость", "моторное", "atf");
    set.add("atf");
  }
  if (has("масло") && (has("моторное") || has("двигателя") || has("двс")) && !transmission) {
    del("моторное", "двигателя");
    set.add("двс");
  }
  const kind = has("воздушный") || has("салонный") || has("топливный");
  if (has("фильтр") && has("масляный") && !kind) {
    del("фильтр", "масляный");
    set.add("масляныйфильтр");
  } else if (has("фильтр") && has("масло") && !kind && !transmission && !has("двс") && !has("двигателя") && !has("моторное")) {
    del("фильтр", "масло");
    set.add("масляныйфильтр");
  }
  for (const word of noise) del(word);
}

for (const item of catalog) {
  const translated = translations[item.code];
  for (const label of [item.title, ...item.aliases, ...(translated ? [translated.title] : [])]) {
    const id = key(label);
    const prev = aliases.get(id);
    if (!id || (prev && prev !== item.code)) throw new Error(`ambiguous service operation: ${label}`);
    aliases.set(id, item.code);
    if (hasJoiner(id)) continue;
    const folded = looseKey(id);
    if (!folded) continue;
    const other = loose.get(folded);
    if (other && other !== item.code) throw new Error(`ambiguous loose operation: ${label}`);
    loose.set(folded, item.code);
  }
}

function lookup(value: string) {
  const exact = aliases.get(value);
  if (exact) return exact;
  if (hasJoiner(value)) return;
  return loose.get(looseKey(value));
}

// "Без колодок" is part of the operation. Only an explicit price qualifier
// selects a materials group, even if the club has just one group available.
export function matchOperation(title: string) {
  const label = key(title);
  const suffix = / (с материалами|работа и материалы|без материалов|только работа|with materials|labor and materials|without materials|labor only)$/u.exec(label);
  const code = lookup(suffix ? label.slice(0, suffix.index) : label);
  if (!code) return;
  const withMaterials = suffix ? suffix[1] === "с материалами" || suffix[1] === "работа и материалы" || suffix[1] === "with materials" || suffix[1] === "labor and materials" : undefined;
  return { code, withMaterials };
}

export function suggestOperation(title: string) {
  return matchOperation(title)?.code;
}

export function includesBrakePads(title: string) {
  return /колодк|колодок|\bpads?\b/u.test(key(title).replace(/without (?:brake )?pads?/gu, "").replace(/без (?:замены )?(?:тормозных )?колодок/gu, ""));
}

export function discOperation(code?: string) {
  return code === "front_discs" || code === "rear_discs";
}

export function operationTitle(code: string) {
  return operations.find(item => item.code === code)?.title ?? "";
}
