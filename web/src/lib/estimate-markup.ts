import { t } from "./i18n.ts";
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

const guard = / (?:защит[ауы]|splash shields?|undertrays?|skid plates?|guards?) /u;
const engineGuard = / (?:картера|двигателя|поддона|engine|sump|oil pan|splash shields?|undertrays?|skid plates?) /u;
const guardLocations = [
  / (?:кпп|gearbox) /u, / (?:акпп|transmission) /u, / transfer case | раздат(?:к\p{L}*|очн\p{L}*(?: коробк\p{L}*)?) /u, / fuel tank | топливн\p{L}* бак\p{L}* /u,
];
const removal = / (?:снятие|установка|демонтаж|монтаж|removal|remove|installation|install|refit) /u;
const guardExcluded = / (?:без (?:снятия|установки|демонтажа|монтажа)|without (?:removal|installation|refitting)) /u;
const consumables = /^ (?:расходные материалы|расходники|вспомогательные материалы|(?:shop )?consumables|shop supplies)(?: (?:сто|сервиса|общие))? $/u;
const parts = [
  / (?:амортизатор(?:а|ы|ов)?|shock absorbers?|struts?) /u, / (?:стойк[аи] стабилизатора|(?:stabilizer|sway bar|drop) links?) /u,
  / (?:тормозн(?:ой|ого|ые|ых) диск(?:а|и|ов)?|диск(?:а|и|ов)? тормозн(?:ой|ого|ые|ых)|brake (?:discs?|rotors?)) /u,
  / (?:подшипник(?:а|и|ов)? ступиц[ыи]|wheel bearings?) /u, / (?:ступиц[аыу]|wheel hubs?) /u,
  / (?:пружин[ауы]|(?:coil )?springs?) /u, / (?:рычаг(?:а|и|ов)?|control arms?) /u, / (?:шаров(?:ая|ой|ую|ые|ых)(?: опор[ауы]?)?|ball joints?) /u,
];
const plural = / (?:амортизатор(?:ы|ов)|стойки|диски|дисков|подшипник(?:и|ов)|рычаг(?:и|ов)|шаровые|шаровых|shock absorbers|struts|links|brake discs|brake rotors|wheel bearings|wheel hubs|springs|control arms|ball joints) /u;
const ambiguousPlural = / (?:ступицы|пружины) /u;
const excludedPart = / (?:диагностика|проверка|регулировка|ремонт|пыльник\p{L}*|опор[ауы] (?:\p{L}+ ){0,3}амортизатор\p{L}*|опорн\p{L}* подшипник\p{L}*|крепеж|болт\p{L}*|втулк\p{L}*|сайлентблок\p{L}*|diagnostics?|inspection|adjustment|repair|dust boots?|mounts?|bolts?|bushings?) /u;
const group = / (?:пар[ауы]|комплект\p{L}*|набор\p{L}*|об[ае]|обеих|pairs?|sets?|kits?|both) /u;
const units = / (\d+(?:[.,]\d+)?) (?:шт|штук\p{L}*|ед|pcs?|units?) /u;
const labor = / (?:замена|установка|ремонт|обслуживание|снятие|работ[аы]|replacement|replace|installation|install|repair|service|removal|remove|labou?r) /u;
const bundle = / (?:с (?:материалами|запчастями|деталями)|(?:и|\+) (?:материалы|запчасти|детали)|под ключ|(?:with|and|\+) (?:parts|materials)|all inclusive) /u;
const excludedBundle = / (?:\d+(?:[.,]\d+)? (?:руб )?\+ (?:материалы|запчасти|детали)|без (?:материалов|запчастей|деталей)|(?:материалы|запчасти|детали) отдельно|\d+(?:[.,]\d+)? (?:rub )?\+ (?:parts|materials)|without (?:parts|materials)|(?:parts|materials) (?:separate(?:ly)?|extra)) /u;

function location(label: string, first: RegExp, second: RegExp) {
  const a = first.test(label);
  const b = second.test(label);
  return a === b ? 0 : a ? 1 : 2;
}

function describe(row: MarkupRow) {
  const label = " " + (row.name.toLowerCase().replaceAll("ё", "е").replace(/(\d)(шт|pcs?\b)/gu, "$1 $2").match(/\d+[.,]\d+|[\p{L}\d]+|\+/gu) ?? []).join(" ") + " ";
  const side = location(label, / (?:лев\p{L}*|слева|left) /u, / (?:прав\p{L}*|справа|right) /u);
  const axle = location(label, / (?:передн\p{L}*|спереди|front) /u, / (?:задн\p{L}*|сзади|rear) /u);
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
    message: t("estimate-markup.shieldRemovalOrInstallationAlreadyAppearsInThe"),
    question: t("estimate-markup.whyIsShieldRemovalAndInstallationListedOn"),
  },
  {
    code: "unitemized_consumables", severity: "warn",
    matches: (row, _rows, _index, total) => consumables.test(row.label)
      && (row.amountKopecks >= 150_000 || total > 0 && row.amountKopecks * 20 >= total),
    message: t("estimate-markup.consumablesAreListedAsASingleCharge"),
    question: t("estimate-markup.whichConsumablesAreIncludedInWhatQuantitiesAnd"),
  },
  {
    code: "single_paired_part", severity: "info", matches: singlePart,
    message: t("estimate-markup.onePartIsListedAskAboutTheCondition"),
    question: t("estimate-markup.whyIsOnlyOnePartListedWasThe"),
  },
  {
    code: "bundled_labor_and_parts", severity: "info",
    matches: row => labor.test(row.label) && bundle.test(row.label) && !excludedBundle.test(row.label),
    message: t("estimate-markup.laborAndMaterialsAreListedAsASingle"),
    question: t("estimate-markup.whatAreTheSeparateLaborAndPartsCosts"),
  },
];

export function estimateMarkupFlags(input: readonly MarkupRow[], totalKopecks: number): EstimateMarkupFlag[] {
  const rows = input.filter(row => row.amountKopecks > 0).map(describe);
  return rows.flatMap((row, index) => rules.filter(rule => rule.matches(row, rows, index, totalKopecks))
    .map(({ code, severity, message, question }) => ({
      code, severity, line: row.line, message, question: t("estimate-markup.lineLineQuestion", { line: row.line, question: question }),
    })));
}
