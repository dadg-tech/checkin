import { t } from "./i18n.ts";
import { todayIso } from "./date.ts";

export const TRANSPORT_TAX_MIN_HP = 30;
export const TRANSPORT_TAX_MAX_HP = 1_500;

export function parseManualHorsepower(value: string): number | null {
  if (!/^\d+$/.test(value)) return null;
  const hp = Number(value);
  return hp >= TRANSPORT_TAX_MIN_HP && hp <= TRANSPORT_TAX_MAX_HP ? hp : null;
}

/** @deprecated Regional schedules use explicit bracket arrays. */
export type TransportTaxRates = readonly [
  upTo100: number,
  upTo150: number,
  upTo200: number,
  upTo250: number,
  over250: number,
];

export interface TransportTaxBracket {
  /** Inclusive upper bound in horsepower; null for the open-ended top bracket. */
  upToHp: number | null;
  ratePerHpRub: number;
}

export type TransportTaxSchedule = readonly TransportTaxBracket[];

export interface TransportTaxRegion {
  /** Matches the built-in weather city codes from shared/weather-cities.ts, or "rf". */
  code: string;
  label: string;
  /** Regional passenger-car rates keyed by tax year (the year the tax is assessed for). */
  schedules: Readonly<Record<number, TransportTaxSchedule>>;
}

export const RF_TRANSPORT_TAX_CODE = "rf";

function standardBrackets(rates: TransportTaxRates): TransportTaxSchedule {
  const [upTo100, upTo150, upTo200, upTo250, over250] = rates;
  return [
    { upToHp: 100, ratePerHpRub: upTo100 },
    { upToHp: 150, ratePerHpRub: upTo150 },
    { upToHp: 200, ratePerHpRub: upTo200 },
    { upToHp: 250, ratePerHpRub: upTo250 },
    { upToHp: null, ratePerHpRub: over250 },
  ];
}

function standardSchedules(rates: TransportTaxRates): Readonly<Record<number, TransportTaxSchedule>> {
  const schedule = standardBrackets(rates);
  return { 2025: schedule, 2026: schedule };
}

// Moscow Law No. 33 yearly schedules: 2025 and 2026 use finer horsepower tiers.
const MOSCOW_SCHEDULES: Readonly<Record<number, TransportTaxSchedule>> = {
  2025: [
    { upToHp: 100, ratePerHpRub: 13 },
    { upToHp: 125, ratePerHpRub: 28 },
    { upToHp: 150, ratePerHpRub: 35 },
    { upToHp: 175, ratePerHpRub: 45 },
    { upToHp: 200, ratePerHpRub: 50 },
    { upToHp: 225, ratePerHpRub: 65 },
    { upToHp: 250, ratePerHpRub: 75 },
    { upToHp: null, ratePerHpRub: 150 },
  ],
  2026: [
    { upToHp: 100, ratePerHpRub: 14 },
    { upToHp: 125, ratePerHpRub: 31 },
    { upToHp: 150, ratePerHpRub: 35 },
    { upToHp: 175, ratePerHpRub: 45 },
    { upToHp: 200, ratePerHpRub: 50 },
    { upToHp: 225, ratePerHpRub: 65 },
    { upToHp: 250, ratePerHpRub: 75 },
    { upToHp: null, ratePerHpRub: 150 },
  ],
};

// Passenger-car rates in rubles per horsepower. Regional rates are rounded to
// the common published brackets used by calculators.
export const transportTaxRegions: readonly TransportTaxRegion[] = [
  { code: "vladivostok", label: t("transport-tax.vladivostok"), schedules: standardSchedules([12, 18, 30, 45, 90]) },
  { code: "volgograd", label: t("transport-tax.volgograd"), schedules: standardSchedules([9, 15, 24, 36, 72]) },
  { code: "voronezh", label: t("transport-tax.voronezh"), schedules: standardSchedules([12, 20, 30, 50, 100]) },
  { code: "yekaterinburg", label: t("transport-tax.yekaterinburg"), schedules: standardSchedules([2.5, 9.4, 32.7, 49.6, 99.2]) },
  { code: "irkutsk", label: t("transport-tax.irkutsk"), schedules: standardSchedules([8, 14, 23, 35, 70]) },
  { code: "kazan", label: t("transport-tax.kazan"), schedules: standardSchedules([15, 25, 50, 75, 150]) },
  { code: "kaliningrad", label: t("transport-tax.kaliningrad"), schedules: standardSchedules([2.5, 15, 35, 50, 100]) },
  { code: "krasnodar", label: t("transport-tax.krasnodar"), schedules: standardSchedules([12, 25, 50, 75, 150]) },
  { code: "krasnoyarsk", label: t("transport-tax.krasnoyarsk"), schedules: standardSchedules([6, 10, 16, 24, 48]) },
  { code: "moscow", label: t("transport-tax.moscow"), schedules: MOSCOW_SCHEDULES },
  { code: "nizhny-novgorod", label: t("transport-tax.nizhnyNovgorod"), schedules: standardSchedules([11.4, 22.5, 36.3, 45, 90]) },
  { code: "novosibirsk", label: t("transport-tax.novosibirsk"), schedules: standardSchedules([6, 10, 20, 30, 60]) },
  { code: "omsk", label: t("transport-tax.omsk"), schedules: standardSchedules([6, 10, 20, 30, 60]) },
  { code: "perm", label: t("transport-tax.perm"), schedules: standardSchedules([5, 10, 25, 35, 70]) },
  { code: "rostov-on-don", label: t("transport-tax.rostovOnDon"), schedules: standardSchedules([12, 15, 45, 75, 150]) },
  { code: "samara", label: t("transport-tax.samara"), schedules: standardSchedules([18, 24, 43, 64, 127]) },
  { code: "saint-petersburg", label: t("transport-tax.stPetersburg"), schedules: standardSchedules([24, 35, 50, 75, 150]) },
  { code: "tyumen", label: t("transport-tax.tyumen"), schedules: standardSchedules([6, 10, 20, 30, 60]) },
  { code: "ufa", label: t("transport-tax.ufa"), schedules: standardSchedules([10, 20, 35, 50, 100]) },
  { code: "chelyabinsk", label: t("transport-tax.chelyabinsk"), schedules: standardSchedules([7.7, 14.7, 28.6, 42.9, 85.8]) },
  // Federal Tax Code base rates used when no built-in city code is selected.
  { code: RF_TRANSPORT_TAX_CODE, label: t("transport-tax.russia"), schedules: standardSchedules([2.5, 3.5, 5, 7.5, 15]) },
] as const;

const regionAliases: Record<string, string> = {
  msk: "moscow",
  spb: "saint-petersburg",
  kzn: "kazan",
};

export function findTransportTaxRegion(cityCode?: string | null): TransportTaxRegion {
  const fallback = transportTaxRegions[transportTaxRegions.length - 1]!;
  if (!cityCode) return fallback;
  const normalized = cityCode.trim().toLowerCase();
  const code = regionAliases[normalized] ?? normalized;
  return transportTaxRegions.find(region => region.code === code) ?? fallback;
}

const HP_MARKER = String.raw`(?:л\.?\s*с\.?|hp|h\.?\s*p\.?)`;
const HP_PATTERN = new RegExp(
  String.raw`(?:^|[\s(,;/·-])(\d{2,4}(?:[.,]\d+)?)\s*${HP_MARKER}(?![a-zа-яё])`,
  "giu",
);

/**
 * Extract horsepower from a free-form engine or car spec string. Supports
 * "184 л.с.", "249 hp", "249лс", "л. с." and comma decimals, while ignoring
 * unrelated engine codes, displacement and years. Returns null outside the
 * safe passenger-car bounds (30..1500 hp).
 */
export function parseHorsepower(spec?: string | null): number | null {
  if (!spec) return null;
  HP_PATTERN.lastIndex = 0;
  const match = HP_PATTERN.exec(spec);
  if (!match) return null;
  const raw = Number.parseFloat(match[1]!.replace(",", "."));
  if (!Number.isFinite(raw) || raw < TRANSPORT_TAX_MIN_HP || raw > TRANSPORT_TAX_MAX_HP) {
    return null;
  }
  return Math.round(raw);
}

export function nextTaxDeadlineDate(today: string = todayIso()): string {
  const match = /^(\d{4})-\d{2}-\d{2}$/.exec(today);
  if (!match) return nextTaxDeadlineDate(todayIso());
  const year = Number(match[1]);
  const deadline = `${year}-12-01`;
  return today <= deadline ? deadline : `${year + 1}-12-01`;
}

/** The December 1 deadline pays the tax for the previous calendar year. */
export function taxYearForDeadline(deadlineDate: string): number {
  const match = /^(\d{4})-\d{2}-\d{2}$/.exec(deadlineDate);
  if (!match) return taxYearForDeadline(nextTaxDeadlineDate(todayIso()));
  return Number(match[1]) - 1;
}

export interface TransportTaxInput {
  horsepower: number;
  cityCode?: string | null;
  today?: string;
}

export interface TransportTaxResult {
  horsepower: number;
  cityCode: string;
  regionLabel: string;
  taxYear: number;
  ratePerHpRub: number;
  annualTaxKopecks: number;
  monthlyTaxKopecks: number;
  nextDeadlineDate: string;
}

function resolveSchedule(region: TransportTaxRegion, taxYear: number): TransportTaxSchedule {
  const exact = region.schedules[taxYear];
  if (exact) return exact;
  const years = Object.keys(region.schedules)
    .map(Number)
    .filter(Number.isFinite)
    .sort((a, b) => a - b);
  if (years.length === 0) return [];
  let selected = years[0]!;
  for (const year of years) {
    if (year <= taxYear) selected = year;
  }
  return region.schedules[selected]!;
}

function rateForHorsepower(schedule: TransportTaxSchedule, horsepower: number): number {
  const bracket = schedule.find((item) => item.upToHp === null || horsepower <= item.upToHp);
  return (bracket ?? schedule[schedule.length - 1]!)?.ratePerHpRub ?? 0;
}

export function calculateTransportTax(input: TransportTaxInput): TransportTaxResult | null {
  if (!Number.isFinite(input.horsepower)) return null;
  if (input.horsepower < TRANSPORT_TAX_MIN_HP || input.horsepower > TRANSPORT_TAX_MAX_HP) return null;
  const horsepower = Math.round(input.horsepower);
  const region = findTransportTaxRegion(input.cityCode);
  const nextDeadlineDate = nextTaxDeadlineDate(input.today);
  const taxYear = taxYearForDeadline(nextDeadlineDate);
  const schedule = resolveSchedule(region, taxYear);
  const ratePerHpRub = rateForHorsepower(schedule, horsepower);
  const annualTaxKopecks = Math.round(horsepower * ratePerHpRub * 100);
  const monthlyTaxKopecks = Math.round(annualTaxKopecks / 12);
  return {
    horsepower,
    cityCode: region.code,
    regionLabel: region.label,
    taxYear,
    ratePerHpRub,
    annualTaxKopecks,
    monthlyTaxKopecks,
    nextDeadlineDate,
  };
}
