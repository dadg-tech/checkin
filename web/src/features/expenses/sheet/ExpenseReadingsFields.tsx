import type { KeyboardEvent, MouseEvent, ReactNode } from "react";
import type { FuelCompletion } from "@shared/types";
import { ReadingInput } from "../../../components/ReadingInput.tsx";
import { t } from "../../../lib/i18n.ts";
import { fromMetric, regional } from "../../../lib/regional.ts";
import { formatOdometerKm, volumeUnit } from "../../../lib/money.ts";
import { todayIso, yesterdayIso } from "../../../lib/date.ts";
import { fieldIds, type DraftField } from "./expenseSheetHelpers.ts";
import type { FuelRefuelInsight } from "../../../lib/expense-anomaly-guard.ts";

type ExpenseVolume = "l" | "us" | "uk";

export interface ExpenseFieldProps {
  id: string;
  readOnly: boolean;
  "aria-invalid": boolean | undefined;
  "aria-describedby": string | undefined;
  onKeyDown(event: KeyboardEvent<HTMLInputElement>): void;
  onBlur(): void;
}

export interface ExpenseFieldBindings {
  fieldProps: (field: DraftField, next?: DraftField) => ExpenseFieldProps;
  fieldError: (field: DraftField) => ReactNode;
}

export function ExpenseOdometerField({
  fieldProps,
  fieldError,
  completion,
  carOdometerKm,
  next,
  value,
  onReading,
}: ExpenseFieldBindings & {
  completion: FuelCompletion | null;
  carOdometerKm: number;
  next: DraftField | undefined;
  value: string;
  onReading: (reading: string) => void;
}) {
  return (
    <div className="form-cell">
      <label htmlFor={fieldIds.odometer}>{regional.distance === "mi" ? t("ExpenseSheet.mileageMi") : t("ExpenseSheet.mileageKm")}</label>
      <ReadingInput unit={regional.distance}
        {...fieldProps("odometer", next)}
        type="text"
        inputMode="numeric"
        enterKeyHint={next ? "next" : "done"}
        autoComplete="off"
        placeholder={completion ? (completion.missing === "liters" ? t("ExpenseSheet.optional") : t("ExpenseSheet.enterMileage"))
          : carOdometerKm > 0 ? fromMetric(String(carOdometerKm), regional.distance) : t("ExpenseSheet.optional")}
        value={value}
        onReading={(reading) => onReading(reading)}
      />
      {fieldError("odometer")}
    </div>
  );
}

export function ExpenseLitersField({
  fieldProps,
  fieldError,
  completion,
  volume,
  next,
  value,
  gallonsQuantity,
  onReading,
}: ExpenseFieldBindings & {
  completion: FuelCompletion | null;
  volume: ExpenseVolume;
  next: DraftField;
  value: string;
  gallonsQuantity: number | undefined;
  onReading: (reading: string, normalized: string) => void;
}) {
  const input = {
    ...fieldProps("liters", next),
    type: "text", enterKeyHint: "next" as const, autoComplete: "off",
    placeholder: completion && completion.missing !== "odometer" ? t("ExpenseSheet.enterVolume") : t("ExpenseSheet.optional"),
  };
  return (
    <div className="form-cell">
      <label htmlFor={fieldIds.liters}>{volume === "l" ? t("ExpenseSheet.liters") : volume === "us" ? t("ExpenseSheet.usGallons") : t("ExpenseSheet.imperialGallons")}</label>
      <ReadingInput {...input} unit={volume} value={value} originalQuantity={gallonsQuantity} onReading={onReading} />
      {fieldError("liters")}
    </div>
  );
}

export function ExpenseFuelPriceField({
  fieldProps,
  fieldError,
  completion,
  symbol,
  volume,
  priceInput,
  lockedRecord,
  exchange,
  onChange,
}: ExpenseFieldBindings & {
  completion: FuelCompletion | null;
  symbol: string;
  volume: ExpenseVolume;
  priceInput: string;
  lockedRecord: boolean;
  exchange: boolean;
  onChange: (value: string) => void;
}) {
  return (
    <div className="form-cell">
      <label htmlFor={fieldIds.fuelPrice}>{t("ExpenseSheet.price").replace("₽", symbol)}/{volumeUnit(volume)}</label>
      <input
        {...fieldProps("fuelPrice", completion ? undefined : "odometer")}
        tabIndex={completion ? -1 : undefined}
        readOnly={lockedRecord || !!completion || exchange}
        type="text"
        inputMode="decimal"
        enterKeyHint="next"
        autoComplete="off"
        placeholder={completion ? "—" : t("ExpenseSheet.optional")}
        value={priceInput}
        onChange={(e) => onChange(e.target.value)}
      />
      {fieldError("fuelPrice")}
    </div>
  );
}

export function ExpenseDateField({
  fieldProps,
  fieldError,
  lockedRecord,
  date,
  onChange,
  keepAmountFocus,
}: ExpenseFieldBindings & {
  lockedRecord: boolean;
  date: string;
  onChange: (date: string) => void;
  keepAmountFocus: (event: MouseEvent<HTMLButtonElement>) => void;
}) {
  const today = todayIso();
  const yesterday = yesterdayIso();
  return (
    <div className="form-cell date-cell">
      <label htmlFor={fieldIds.date}>{t("ExpenseSheet.date")}</label>
      <div className="date-cell-controls flex items-center justify-between gap-1 min-w-0">
        <div className="date-quick-chips" role="group" aria-label={t("ExpenseSheet.quickDateSelection")}>
          {([[today, t("ExpenseSheet.today")], [yesterday, t("ExpenseSheet.yesterday")]] as const).map(([quickDate, label]) => (
            <button
              key={label}
              type="button"
              className="date-chip"
              disabled={lockedRecord}
              aria-pressed={date === quickDate}
              onMouseDown={keepAmountFocus}
              onClick={() => onChange(quickDate)}
            >
              {label}
            </button>
          ))}
        </div>
        <input
          {...fieldProps("date")}
          required
          type="date"
          value={date}
          aria-label={t("ExpenseSheet.expenseDate")}
          onChange={(e) => onChange(e.target.value)}
        />
      </div>
      {fieldError("date")}
    </div>
  );
}

export function ExpenseFullTankToggle({
  lockedRecord,
  checked,
  onChange,
}: {
  lockedRecord: boolean;
  checked: boolean;
  onChange: (checked: boolean) => void;
}) {
  return (
    <label className="form-cell fuel-flag">
      <span>{t("ExpenseSheet.fullTank")}</span>
      <input
        type="checkbox"
        disabled={lockedRecord}
        checked={checked}
        onChange={(e) => onChange(e.target.checked)}
      />
    </label>
  );
}

export function ExpenseMissedPreviousToggle({
  lockedRecord,
  checked,
  onChange,
}: {
  lockedRecord: boolean;
  checked: boolean;
  onChange: (checked: boolean) => void;
}) {
  return (
    <label className="form-cell fuel-flag">
      <span>{t("ExpenseSheet.missedPreviousFillUp")}</span>
      <input
        type="checkbox"
        disabled={lockedRecord}
        checked={checked}
        onChange={(e) => onChange(e.target.checked)}
      />
    </label>
  );
}

export function ExpenseCommentField({
  fieldProps,
  fieldError,
  placeholder,
  value,
  onChange,
}: ExpenseFieldBindings & {
  placeholder: string;
  value: string;
  onChange: (value: string) => void;
}) {
  return (
    <div className="form-cell">
      <label htmlFor={fieldIds.comment}>{t("ExpenseSheet.note")}</label>
      <input
        {...fieldProps("comment")}
        type="text"
        enterKeyHint="done"
        maxLength={500}
        placeholder={placeholder}
        value={value}
        onChange={(e) => onChange(e.target.value)}
      />
      {fieldError("comment")}
    </div>
  );
}

export function ExpenseFuelInsight({
  insight,
  parsedDraftLiters,
}: {
  insight: FuelRefuelInsight;
  parsedDraftLiters: number | null;
}) {
  return (
    <div className="expense-fuel-insight grid gap-1.5" role="status">
      {insight.estimatedRangeKm !== null ? (
        <p className="expense-fuel-insight__range">
          {t("ExpenseSheet.range")} {formatOdometerKm(insight.estimatedRangeKm)}
        </p>
      ) : insight.filledRangeKm !== null && parsedDraftLiters !== null ? (
        <p className="expense-fuel-insight__range">
          {t("ExpenseSheet.with")} {String(parsedDraftLiters).replace(".", ",")} {t("ExpenseSheet.l")} {formatOdometerKm(insight.filledRangeKm)}
        </p>
      ) : null}
      {insight.anomalyPercent !== null && (
        <p className="expense-fuel-insight__anomaly">
          {parsedDraftLiters === null
            ? t("ExpenseReadingsFields.fuelUseOnPreviousFillUpsWasAnomalyPercent", { anomalyPercent: insight.anomalyPercent })
            : <>{t("ExpenseSheet.consumptionUp")}{insight.anomalyPercent}{t("ExpenseSheet.vs90DayAverage")}</>}
        </p>
      )}
    </div>
  );
}
