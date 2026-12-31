import { locale, t } from "./i18n.ts";
import { z } from "zod";
import { isValidIsoDate, todayIso } from "./date.ts";
import { parseRublesToKopecks } from "./money.ts";
import { parseSupplyQuantity } from "./supplies.ts";
import { supplyNameWithSku } from "./supply-match.ts";

export {
  formatMaintenanceRemaining,
  nextMaintenanceDate,
} from "./maintenance-format.ts";

const titleSchema = z.string().trim().min(1, t("maintenance.enterATitle")).max(120, t("maintenance.upTo120Characters"));
const dateSchema = z.string().refine(isValidIsoDate, t("maintenance.enterAValidDate"));
const optionalDate = z.union([z.literal("").transform(() => null), dateSchema]).nullish().transform((value) => value ?? null);

function readInteger(value: number | string | null | undefined): number | null {
  if (typeof value === "number") {
    return value;
  }
  const digits = value?.replace(/\s/g, "") ?? "";
  if (digits === "") {
    return null;
  }
  return /^\d+$/.test(digits) ? Number(digits) : NaN;
}

function optionalInteger(min: number, max: number) {
  const message = t(`Введите целое число от ${min.toLocaleString("ru-RU")} до ${max.toLocaleString("ru-RU")}`, `Enter a whole number from ${min.toLocaleString(locale)} to ${max.toLocaleString(locale)}`);
  return z.union([z.string(), z.number()]).nullish().transform((input, ctx) => {
    const value = readInteger(input);
    if (value !== null && (!Number.isSafeInteger(value) || value < min || value > max)) {
      ctx.addIssue({ code: "custom", message });
      return z.NEVER;
    }
    return value;
  });
}

const odometer = optionalInteger(1, 9_999_999);
const intervalMonths = optionalInteger(1, 120);
const intervalKm = optionalInteger(100, 500_000);
const itemId = optionalInteger(1, Number.MAX_SAFE_INTEGER);

export const optionalCostRubles = z.string().optional().transform((input, ctx) => {
  const value = input?.trim() ?? "";
  if (value === "") {
    return null;
  }
  if (/^0+(?:[.,]0{1,2})?$/.test(value)) {
    return 0;
  }
  const kopecks = parseRublesToKopecks(value);
  if (kopecks === null) {
    ctx.addIssue({ code: "custom", message: t("maintenance.enterAnAmountWithUpToTwoDecimal") });
    return z.NEVER;
  }
  return kopecks;
});

export const maintenanceItemSchema = z.object({
  kind: z.enum(["service", "document"]),
  title: titleSchema,
  notes: z.string().max(500, t("maintenance.upTo500Characters")).default(""),
  intervalMonths,
  intervalKm,
  dueDate: optionalDate,
  dueOdometerKm: odometer,
  expectedCostRubles: optionalCostRubles,
  lastDoneDate: optionalDate,
  lastDoneOdometerKm: odometer,
  remindDaysBefore: optionalInteger(0, 365),
  remindKmBefore: optionalInteger(0, 50_000),
}).superRefine((value, ctx) => {
  if (value.dueDate === null && value.dueOdometerKm === null && value.intervalMonths === null && value.intervalKm === null) {
    ctx.addIssue({ code: "custom", path: ["dueDate"], message: t("maintenance.setADueDateOdometerThresholdOrInterval") });
  }
}).transform(({ expectedCostRubles, ...value }) => ({
  ...value,
  expectedAmountKopecks: expectedCostRubles,
  remindDaysBefore: value.remindDaysBefore ?? (value.kind === "document" ? 30 : 14),
  remindKmBefore: value.remindKmBefore ?? (value.kind === "document" ? 0 : 1000),
}));

const costRubles = optionalCostRubles.transform((value) => value === 0 ? null : value);

export const supplySchema = z.object({
  name: titleSchema,
  sku: z.string().trim().max(80, t("maintenance.partNumberTooLong")).optional(),
  unit: z.enum(["pcs", "ml"]),
  location: z.enum(["garage", "trunk"]),
  quantity: z.string(),
  purchaseDate: dateSchema.refine((date) => date <= todayIso(), t("maintenance.purchaseDateCannotBeInTheFuture")),
  costRubles,
}).transform(({ quantity, costRubles: amountKopecks, name, sku, ...lot }, ctx) => {
  const supplyName = supplyNameWithSku(name, sku);
  if (supplyName === null) {
    ctx.addIssue({ code: "custom", path: ["sku"], message: t("maintenance.supplyNameTooLong") });
    return z.NEVER;
  }
  const count = parseSupplyQuantity(quantity, lot.unit);
  if (count === null) {
    ctx.addIssue({
      code: "custom", path: ["quantity"],
      message: lot.unit === "ml" ? t("maintenance.enterAVolumeFrom0001To9") : t("maintenance.enterAWholeNumberFrom1To9"),
    });
    return z.NEVER;
  }
  return { ...lot, name: supplyName, quantity: count, amountKopecks };
});

export const completeWorkSchema = z.object({
  doneDate: dateSchema,
  odometerKm: odometer,
  costRubles,
  expenseCategory: z.enum(["fuel", "service", "wash", "parking", "insurance", "tires", "other"], {
    error: t("maintenance.selectACategory"),
  }).optional(),
  comment: z.string().max(500, t("maintenance.upTo500Characters")).default(""),
  nextDueDate: optionalDate,
  nextDueOdometerKm: odometer,
  maintenanceItemId: itemId,
  createInterval: z.boolean().default(false),
  intervalMonths,
  intervalKm,
}).superRefine((value, ctx) => {
  if (value.createInterval && value.maintenanceItemId !== null) {
    ctx.addIssue({ code: "custom", path: ["maintenanceItemId"], message: t("maintenance.selectAnExistingTaskOrSetANew") });
  }
  if (value.createInterval && value.intervalMonths === null && value.intervalKm === null) {
    ctx.addIssue({ code: "custom", path: ["intervalMonths"], message: t("maintenance.setATimeOrDistanceInterval") });
  }
}).transform(({ costRubles: amountKopecks, createInterval, intervalMonths, intervalKm, ...work }) => ({
  ...work,
  amountKopecks,
  intervalMonths: createInterval ? intervalMonths : null,
  intervalKm: createInterval ? intervalKm : null,
}));

export const postponeSchema = z.object({
  dueDate: optionalDate,
  postponeDays: optionalInteger(1, 3650),
  dueOdometerKm: odometer,
  postponeKm: optionalInteger(100, 500_000),
}).superRefine(({ dueDate, postponeDays, dueOdometerKm, postponeKm }, ctx) => {
  if (dueDate === null && postponeDays === null && dueOdometerKm === null && postponeKm === null) {
    ctx.addIssue({ code: "custom", path: ["dueDate"], message: t("maintenance.chooseAPresetOrEnterANewDue") });
  }
  if (dueDate !== null && postponeDays !== null) {
    ctx.addIssue({ code: "custom", path: ["dueDate"], message: t("maintenance.setADateOrAddDays") });
  }
  if (dueOdometerKm !== null && postponeKm !== null) {
    ctx.addIssue({ code: "custom", path: ["dueOdometerKm"], message: t("maintenance.setAnOdometerReadingOrAddDistance") });
  }
}).transform(({ dueDate, dueOdometerKm, postponeDays, postponeKm }) => ({
  dueDate: dueDate ?? undefined,
  dueOdometerKm: dueOdometerKm ?? undefined,
  postponeDays: postponeDays ?? undefined,
  postponeKm: postponeKm ?? undefined,
}));

export const issueSchema = z.object({
  title: titleSchema,
  severity: z.enum(["low", "medium", "high"], { error: t("maintenance.selectAPriority") }),
  reportedDate: dateSchema,
  reportedOdometerKm: odometer,
  maintenanceItemId: itemId,
  description: z.string().max(1000, t("maintenance.upTo1000Characters")).default(""),
});
