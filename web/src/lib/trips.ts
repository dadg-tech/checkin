import { z } from "zod";
import { formatOdometerKm, parseOdometerKm, parseRublesToKopecks } from "./money.ts";

export function tripFormSchema(currentKm: number) {
  return z.object({
    name: z.string().trim().min(1, "Назовите поездку")
      .refine((value) => Array.from(value).length <= 80, "До 80 символов"),
    odometerKm: z.string().transform((input, ctx) => {
      const km = parseOdometerKm(input);
      if (km !== null && km >= currentKm) return km;
      ctx.addIssue({
        code: "custom",
        message: km === null ? "Введите целое число от 1 до 9 999 999" : `Укажите не меньше ${formatOdometerKm(currentKm)}`,
      });
      return z.NEVER;
    }),
    budget: z.string().trim().transform((input, ctx) => {
      if (!input) return undefined;
      const amount = parseRublesToKopecks(input);
      if (amount !== null) return amount;
      ctx.addIssue({ code: "custom", message: "Введите сумму от 0,01 до 100 000 000 ₽ с точностью до копеек" });
      return z.NEVER;
    }),
  }).transform(({ name, odometerKm, budget }) => ({ name, odometerKm, budgetKopecks: budget }));
}
