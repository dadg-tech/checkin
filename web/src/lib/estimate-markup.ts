export interface EstimateMarkupFlag {
  code: "duplicate_guard_removal" | "unitemized_consumables" | "single_paired_part" | "bundled_labor_and_parts";
  severity: "warn" | "info";
  line: number;
  message: string;
  question: string;
}

interface MarkupRow {
  line: number;
  name: string;
  amountKopecks: number;
  quantity?: number;
}

const guard = / защит[ауы] /u;
const engineGuard = / (?:картера|двигателя|поддона) /u;
const guardLocations = [
  / кпп /u, / акпп /u, / раздат(?:к\p{L}*|очн\p{L}*(?: коробк\p{L}*)?) /u, / топливн\p{L}* бак\p{L}* /u,
];
const removal = / (?:снятие|установка|демонтаж|монтаж) /u;
const guardExcluded = / без (?:снятия|установки|демонтажа|монтажа) /u;
const consumables = /^ (?:расходные материалы|расходники|вспомогательные материалы)(?: (?:сто|сервиса|общие))? $/u;
const parts = [
  / амортизатор(?:а|ы|ов)? /u, / стойк[аи] стабилизатора /u,
  / (?:тормозн(?:ой|ого|ые|ых) диск(?:а|и|ов)?|диск(?:а|и|ов)? тормозн(?:ой|ого|ые|ых)) /u,
  / подшипник(?:а|и|ов)? ступиц[ыи] /u, / ступиц[аыу] /u,
  / пружин[ауы] /u, / рычаг(?:а|и|ов)? /u, / шаров(?:ая|ой|ую|ые|ых)(?: опор[ауы]?)? /u,
];
const plural = / (?:амортизатор(?:ы|ов)|стойки|диски|дисков|подшипник(?:и|ов)|рычаг(?:и|ов)|шаровые|шаровых) /u;
const ambiguousPlural = / (?:ступицы|пружины) /u;
const excludedPart = / (?:диагностика|проверка|регулировка|ремонт|пыльник\p{L}*|опор[ауы] (?:\p{L}+ ){0,3}амортизатор\p{L}*|опорн\p{L}* подшипник\p{L}*|крепеж|болт\p{L}*|втулк\p{L}*|сайлентблок\p{L}*) /u;
const group = / (?:пар[ауы]|комплект\p{L}*|набор\p{L}*|об[ае]|обеих) /u;
const units = / (\d+(?:[.,]\d+)?) (?:шт|штук\p{L}*|ед) /u;
const labor = / (?:замена|установка|ремонт|обслуживание|снятие|работ[аы]) /u;
const bundle = / (?:с (?:материалами|запчастями|деталями)|(?:и|\+) (?:материалы|запчасти|детали)|под ключ) /u;
const excludedBundle = / (?:\d+(?:[.,]\d+)? (?:руб )?\+ (?:материалы|запчасти|детали)|без (?:материалов|запчастей|деталей)|(?:материалы|запчасти|детали) отдельно) /u;

function location(label: string, first: RegExp, second: RegExp) {
  const a = first.test(label);
  const b = second.test(label);
  return a === b ? 0 : a ? 1 : 2;
}

function describe(row: MarkupRow) {
  const label = " " + (row.name.toLowerCase().replaceAll("ё", "е").replace(/(\d)(шт)/gu, "$1 $2").match(/\d+[.,]\d+|[\p{L}\d]+|\+/gu) ?? []).join(" ") + " ";
  const side = location(label, / (?:лев\p{L}*|слева) /u, / (?:прав\p{L}*|справа) /u);
  const axle = location(label, / (?:передн\p{L}*|спереди) /u, / (?:задн\p{L}*|сзади) /u);
  const count = units.exec(label)?.[1];
  const quantity = count == null ? undefined : /^\d+(?:[.,]\d{1,3})?$/u.test(count) ? Number(count.replace(",", ".")) : 0;
  return { ...row, label, side, axle, part: parts.findIndex(pattern => pattern.test(label)),
    quantity: row.quantity ?? quantity };
}

type Row = ReturnType<typeof describe>;
type Rule = Omit<EstimateMarkupFlag, "line" | "question"> & {
  matches: (row: Row, rows: Row[], index: number, total: number) => boolean;
  question: string;
};

function guardLocation(row: Row) {
  if (!guard.test(row.label) || !removal.test(row.label) || guardExcluded.test(row.label)) return;
  const location = guardLocations.find(pattern => pattern.test(row.label));
  return location ?? (row.axle || engineGuard.test(row.label) ? "engine" : undefined);
}

function singlePart(row: Row, rows: Row[], index: number) {
  if (row.part < 0 || excludedPart.test(row.label) || group.test(row.label) || labor.test(row.label)) return false;
  if (row.quantity !== undefined ? row.quantity !== 1 :
    plural.test(row.label) || ambiguousPlural.test(row.label)) return false;
  return !rows.some((other, otherIndex) => otherIndex !== index && other.part === row.part
    && !excludedPart.test(other.label)
    && (!labor.test(other.label) || bundle.test(other.label))
    && (!row.axle || !other.axle || other.axle === row.axle)
    && (!row.side || !other.side || other.side !== row.side));
}

const rules: Rule[] = [
  {
    code: "duplicate_guard_removal", severity: "warn",
    matches: (row, rows, index) => {
      const location = guardLocation(row);
      return location != null && rows.slice(0, index).some(other =>
        location === guardLocation(other) && (!row.axle || !other.axle || row.axle === other.axle));
    },
    message: "Снятие или установка защиты уже встречается в смете.",
    question: "Зачем снятие и установка защиты вынесены в несколько строк?",
  },
  {
    code: "unitemized_consumables", severity: "warn",
    matches: (row, _rows, _index, total) => consumables.test(row.label)
      && (row.amountKopecks >= 150_000 || total > 0 && row.amountKopecks * 20 >= total),
    message: "Расходные материалы указаны общей суммой.",
    question: "Какие расходники включены, в каком количестве и по какой цене?",
  },
  {
    code: "single_paired_part", severity: "info", matches: singlePart,
    message: "Указана одна деталь. Стоит уточнить состояние второй стороны.",
    question: "Почему указана одна деталь? Проверили ли вторую сторону на этой оси?",
  },
  {
    code: "bundled_labor_and_parts", severity: "info",
    matches: row => labor.test(row.label) && bundle.test(row.label) && !excludedBundle.test(row.label),
    message: "Работа и материалы указаны одной суммой.",
    question: "Сколько стоят работа и детали отдельно по этой позиции?",
  },
];

export function estimateMarkupFlags(input: readonly MarkupRow[], totalKopecks: number): EstimateMarkupFlag[] {
  const rows = input.filter(row => row.amountKopecks > 0).map(describe);
  return rows.flatMap((row, index) => rules.filter(rule => rule.matches(row, rows, index, totalKopecks))
    .map(({ code, severity, message, question }) => ({
      code, severity, line: row.line, message, question: `Строка ${row.line}. ${question}`,
    })));
}
