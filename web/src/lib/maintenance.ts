import { z } from "zod";
import { isValidIsoDate, todayIso } from "./date.ts";
import { parseRublesToKopecks } from "./money.ts";
import { parseSupplyQuantity } from "./supplies.ts";

export {
  formatMaintenanceRemaining,
  nextMaintenanceDate,
} from "./maintenance-format.ts";

const titleSchema = z.string().trim().min(1, "Введите название").max(120, "До 120 символов");
const dateSchema = z.string().refine(isValidIsoDate, "Укажите корректную дату");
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
  const message = `Введите целое число от ${min.toLocaleString("ru-RU")} до ${max.toLocaleString("ru-RU")}`;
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

const optionalCostRubles = z.string().optional().transform((input, ctx) => {
  const value = input?.trim() ?? "";
  if (value === "") {
    return null;
  }
  if (/^0+(?:[.,]0{1,2})?$/.test(value)) {
    return 0;
  }
  const kopecks = parseRublesToKopecks(value);
  if (kopecks === null) {
    ctx.addIssue({ code: "custom", message: "Укажите сумму в рублях с точностью до копеек" });
    return z.NEVER;
  }
  return kopecks;
});

export const maintenanceItemSchema = z.object({
  kind: z.enum(["service", "document"]),
  title: titleSchema,
  notes: z.string().max(500, "До 500 символов").default(""),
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
    ctx.addIssue({ code: "custom", path: ["dueDate"], message: "Укажите срок или интервал по дате либо пробегу" });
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
  unit: z.enum(["pcs", "ml"]),
  location: z.enum(["garage", "trunk"]),
  quantity: z.string(),
  purchaseDate: dateSchema.refine((date) => date <= todayIso(), "Дата покупки не может быть в будущем"),
  costRubles,
}).transform(({ quantity, costRubles: amountKopecks, ...lot }, ctx) => {
  const count = parseSupplyQuantity(quantity, lot.unit);
  if (count === null) {
    ctx.addIssue({
      code: "custom", path: ["quantity"],
      message: lot.unit === "ml" ? "Укажите объём от 0,001 до 9 999,999 л" : "Укажите целое число от 1 до 9 999 999",
    });
    return z.NEVER;
  }
  return { ...lot, quantity: count, amountKopecks };
});

export const completeWorkSchema = z.object({
  doneDate: dateSchema,
  odometerKm: odometer,
  costRubles,
  expenseCategory: z.enum(["fuel", "service", "wash", "parking", "insurance", "tires", "other"], {
    error: "Выберите категорию",
  }).optional(),
  comment: z.string().max(500, "До 500 символов").default(""),
  nextDueDate: optionalDate,
  nextDueOdometerKm: odometer,
  maintenanceItemId: itemId,
  createInterval: z.boolean().default(false),
  intervalMonths,
  intervalKm,
}).superRefine((value, ctx) => {
  if (value.createInterval && value.maintenanceItemId !== null) {
    ctx.addIssue({ code: "custom", path: ["maintenanceItemId"], message: "Выберите существующее дело или задайте новый интервал" });
  }
  if (value.createInterval && value.intervalMonths === null && value.intervalKm === null) {
    ctx.addIssue({ code: "custom", path: ["intervalMonths"], message: "Укажите интервал по дате или пробегу" });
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
    ctx.addIssue({ code: "custom", path: ["dueDate"], message: "Выберите быстрый срок или укажите новый срок" });
  }
  if (dueDate !== null && postponeDays !== null) {
    ctx.addIssue({ code: "custom", path: ["dueDate"], message: "Укажите дату или прибавьте дни" });
  }
  if (dueOdometerKm !== null && postponeKm !== null) {
    ctx.addIssue({ code: "custom", path: ["dueOdometerKm"], message: "Укажите пробег или прибавьте километры" });
  }
}).transform(({ dueDate, dueOdometerKm, postponeDays, postponeKm }) => ({
  dueDate: dueDate ?? undefined,
  dueOdometerKm: dueOdometerKm ?? undefined,
  postponeDays: postponeDays ?? undefined,
  postponeKm: postponeKm ?? undefined,
}));

export const issueSchema = z.object({
  title: titleSchema,
  severity: z.enum(["low", "medium", "high"], { error: "Выберите важность" }),
  reportedDate: dateSchema,
  reportedOdometerKm: odometer,
  maintenanceItemId: itemId,
  description: z.string().max(1000, "До 1000 символов").default(""),
});
