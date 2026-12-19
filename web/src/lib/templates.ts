import { regional } from "./regional.ts";
import { t } from "./i18n.ts";
import type {
  CreateExpenseTemplateRequest,
  ExpenseCategory,
  ExpenseTemplate,
  UpdateExpenseTemplateRequest,
  TemplateRecurrenceKind,
} from "@shared/types";
import { todayIso } from "./date.ts";
import { CATEGORIES, getCategoryMeta } from "./categories.ts";
import {
  formatKopecks,
  formatLiters,
  kopecksToInputString,
  parseLiters,
  parseRublesToKopecks,
} from "./money.ts";

const VALID_CATEGORIES = new Set<string>(CATEGORIES.map((item) => item.id));

export interface TemplateDraft {
  name: string;
  category: ExpenseCategory;
  amountInput: string;
  litersInput: string;
  comment: string;
  recurrenceKind?: TemplateRecurrenceKind;
  recurrenceDay?: string;
  recurrenceMonth?: string;
}

export type TemplateValidationResult =
  | {
      ok: true;
      payload: CreateExpenseTemplateRequest;
      updatePayload: UpdateExpenseTemplateRequest;
    }
  | {
      ok: false;
      error: string;
      field: "name" | "category" | "amount" | "liters" | "comment" | "recurrence-day" | "recurrence-month";
    };

export function createEmptyTemplateDraft(
  category: ExpenseCategory = "fuel",
): TemplateDraft {
  return {
    name: "",
    category,
    amountInput: "",
    litersInput: "",
    comment: "",
  };
}

export function draftFromTemplateRecord(template: ExpenseTemplate): TemplateDraft {
  return {
    name: template.name,
    category: template.category,
    amountInput:
      template.amountKopecks !== null ? kopecksToInputString(template.amountKopecks) : "",
    litersInput: template.liters !== null ? String(template.liters) : "",
    comment: template.comment,
    recurrenceKind: template.recurrenceKind,
    recurrenceDay: template.recurrenceDay?.toString(),
    recurrenceMonth: template.recurrenceMonth?.toString(),
  };
}

export function validateTemplateDraft(draft: TemplateDraft): TemplateValidationResult {
  const name = draft.name.trim();
  if (name.length === 0) {
    return { ok: false, error: t("templates.enterATemplateName"), field: "name" };
  }
  if (name.length > 60) {
    return { ok: false, error: t("templates.useUpTo60CharactersForTheTemplate"), field: "name" };
  }

  if (!VALID_CATEGORIES.has(draft.category)) {
    return { ok: false, error: t("templates.chooseAnExpenseCategory"), field: "category" };
  }

  let amountKopecks: number | null = null;
  if (draft.amountInput.trim() !== "") {
    amountKopecks = parseRublesToKopecks(draft.amountInput);
    if (amountKopecks === null) {
      return { ok: false, error: t("templates.enterAnAmountAboveZero"), field: "amount" };
    }
  }

  let liters: number | null = null;
  if (draft.litersInput.trim() !== "") {
    liters = parseLiters(draft.litersInput);
    if (liters === null) {
      return { ok: false, error: regional.volume === "l" ? t("templates.checkTheNumberOfLiters") : t("templates.checkTheNumberOfGallons"), field: "liters" };
    }
  }

  const comment = draft.comment.trim();
  if (comment.length > 500) {
    return { ok: false, error: t("templates.useUpTo500CharactersForTheNote"), field: "comment" };
  }

  const payload: CreateExpenseTemplateRequest = {
    name,
    category: draft.category,
    amountKopecks,
    liters,
    comment,
  };

  if (draft.recurrenceKind) {
    if (amountKopecks === null) {
      return { ok: false, error: t("templates.enterTheRecurringPaymentAmount"), field: "amount" };
    }
    if (liters !== null && draft.category !== "fuel") {
      return { ok: false, error: t("templates.onlyFillUpsCanIncludeFuelVolume"), field: "liters" };
    }
    const day = scheduleNumber(draft.recurrenceDay, 31);
    if (day === null) {
      return { ok: false, error: t("templates.enterADayFrom1To31"), field: "recurrence-day" };
    }
    const month = scheduleNumber(draft.recurrenceMonth, 12);
    if (draft.recurrenceKind === "yearly" && month === null) {
      return { ok: false, error: t("templates.enterAMonthFrom1To12"), field: "recurrence-month" };
    }
    payload.recurrenceKind = draft.recurrenceKind;
    payload.recurrenceDay = day;
    payload.recurrenceMonth = draft.recurrenceKind === "yearly" ? month : null;
  }

  return {
    ok: true,
    payload,
    updatePayload: { ...payload, recurrenceKind: draft.recurrenceKind ?? "" },
  };
}

export function formatTemplateSummary(
  template: Pick<ExpenseTemplate, "category" | "amountKopecks" | "liters">,
): string {
  const parts: string[] = [getCategoryMeta(template.category).label];
  if (template.amountKopecks !== null) {
    parts.push(formatKopecks(template.amountKopecks));
  }
  if (template.liters !== null) {
    parts.push(formatLiters(template.liters));
  }
  return parts.join(" · ");
}

function scheduleNumber(value: string | undefined, maximum: number): number | null {
  const number = Number(value);
  return Number.isInteger(number) && number >= 1 && number <= maximum ? number : null;
}

export function previewTemplateDueDate(
  draft: TemplateDraft,
  previous?: ExpenseTemplate,
  now = new Date(),
): string | null {
  const kind = draft.recurrenceKind;
  const day = scheduleNumber(draft.recurrenceDay, 31);
  const month = scheduleNumber(draft.recurrenceMonth, 12);
  if (!kind || day === null || (kind === "yearly" && month === null)) return null;
  if (previous?.nextDueDate && previous.recurrenceKind === kind && previous.recurrenceDay === day &&
      (kind !== "yearly" || previous.recurrenceMonth === month)) {
    return previous.nextDueDate;
  }

  const year = now.getFullYear();
  const currentMonth = now.getMonth();
  const today = todayIso(now);
  const interval = kind === "yearly" ? 12 : kind === "quarterly" ? 3 : 1;
  let cursor = kind === "yearly" && month !== null ? month - 1 : currentMonth - currentMonth % interval;
  while (true) {
    const last = new Date(year, cursor + 1, 0).getDate();
    const due = todayIso(new Date(year, cursor, Math.min(day, last)));
    if (due >= today) return due;
    cursor += interval;
  }
}
