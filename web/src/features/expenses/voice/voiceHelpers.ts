import type { ExpenseCategory } from "@shared/types";
import { ApiError, getErrorMessage } from "../../../lib/api.ts";
import { isValidIsoDate } from "../../../lib/date.ts";
import { t } from "../../../lib/i18n.ts";
import { parseOdometerKm, parseRublesToKopecks } from "../../../lib/money.ts";
import type { VoiceDraftRow } from "../../../lib/voice.ts";

export const METER_BARS = [0, 1, 2, 3, 4, 5, 6] as const;
export const ODOMETER_CATEGORIES: ReadonlySet<ExpenseCategory> = new Set(["fuel", "service", "tires"]);

export function isPermissionDenied(error: unknown): boolean {
  const name = typeof error === "object" && error !== null && "name" in error
    ? String((error as { name: unknown }).name)
    : "";
  return name === "NotAllowedError" || name === "PermissionDeniedError" || name === "SecurityError";
}

export function audioExtension(mimeType: string, fallback: string): string {
  const base = mimeType.toLowerCase();
  if (base.includes("mp4")) return "mp4";
  if (base.includes("ogg")) return "ogg";
  if (base.includes("webm")) return "webm";
  if (base.includes("mpeg") || base.includes("mp3")) return "mp3";
  if (base.includes("wav")) return "wav";
  return fallback;
}

export function voiceErrorMessage(error: unknown): string {
  if (error instanceof ApiError && (
    error.code.startsWith("voice_") || error.status === 400 || error.status === 403 ||
    error.status === 413 || error.status === 422 || error.status === 429
  )) {
    return error.message || getErrorMessage(error);
  }
  return getErrorMessage(error);
}

export function voiceWarning(message: string): string {
  switch (message) {
    case "Укажите объём вручную или уточните вид галлона: США или британский.":
      return t("VoiceBatchSheet.enterTheVolumeManuallyOrSpecifyUSOr");
    case "Сумма не распознана — укажите вручную":
      return t("VoiceBatchSheet.amountNotRecognizedEnterItManually");
    case "Пробег меньше последнего записанного":
      return t("VoiceBatchSheet.readingBelowTheLastRecordedMileage");
    case "За один раз можно разобрать не более 8 расходов.":
      return t("VoiceBatchSheet.youCanParseUpTo8ExpensesAt");
    case "Часть фразы не распознана и пропущена.":
      return t("VoiceBatchSheet.partOfThePhraseWasNotRecognizedAnd");
    case "Не удалось распознать расходы. Скажите, например: «заправка 3400 52 литра и мойка 900».":
      return t("VoiceBatchSheet.noExpensesRecognizedTryAgainOrEnterExpenses");
    default:
      return message;
  }
}

export function visibleRowWarnings(row: VoiceDraftRow, latestOdometerKm: number): string[] {
  const amountValid = parseRublesToKopecks(row.amountInput) !== null;
  const warnings = row.warnings.filter((warning) => {
    if (warning.includes("Сумма не распознана") && amountValid) return false;
    if (warning.includes("Пробег меньше последнего")) {
      const odometer = parseOdometerKm(row.odometerInput);
      if (odometer !== null && latestOdometerKm > 0 && odometer >= latestOdometerKm) return false;
    }
    return true;
  });
  if (!amountValid && !warnings.some((warning) => warning.toLowerCase().includes("сумм"))) {
    warnings.unshift(t("VoiceBatchSheet.enterAnAmount"));
  }
  if (ODOMETER_CATEGORIES.has(row.category) && row.odometerInput.trim() !== "") {
    const odometer = parseOdometerKm(row.odometerInput);
    if (odometer === null) {
      warnings.push(t("VoiceBatchSheet.checkTheOdometerReading"));
    } else if (latestOdometerKm > 0 && odometer < latestOdometerKm &&
      !warnings.some((warning) => warning.includes("Пробег меньше последнего"))) {
      warnings.push(t("VoiceBatchSheet.readingBelowTheLastRecordedMileage"));
    }
  }
  if (!isValidIsoDate(row.date)) warnings.push(t("VoiceBatchSheet.checkTheDate"));
  return warnings;
}
