import { lazy, Suspense, useLayoutEffect, type RefObject, type SubmitEvent } from "react";
import { ReadingInput } from "../components/ReadingInput.tsx";
import { t } from "../lib/i18n.ts";
import { distanceLabel, formatKopecks, formatOdometerKm, ledgerLabel } from "../lib/money.ts";
import { regional } from "../lib/regional.ts";
import type { ReviewField } from "./ComposerSave.ts";
import type { ComposeKind } from "./draft.ts";

const DashboardMileageScan = lazy(() => import("../components/DashboardMileageScan.tsx").then(m => ({ default: m.DashboardMileageScan })));

type KindOption = [ComposeKind, string, string];
const groups: [string, string, KindOption[]][] = [
  ["Расходы", "Expenses", [
    ["fuel", "Заправка", "Fuel"], ["wash", "Мойка", "Car wash"], ["parking", "Оплата парковки", "Parking payment"],
    ["insurance", "Страховка", "Insurance"], ["service", "Сервис", "Service"], ["expense", "Другой расход", "Other expense"],
  ]],
  ["Автомобиль", "Car", [
    ["note", "Заметка", "Note"], ["odometer", "Пробег", "Mileage"], ["issue", "Замечание", "Issue"],
    ["work", "Выполненная работа", "Completed work"], ["reminder", "Задача обслуживания", "Maintenance task"],
  ]],
  ["В дороге", "On the road", [["park", "Таймер парковки", "Parking timer"], ["trip", "Начало поездки", "Start a trip"]]],
];

export function KindOptions({ fuelOnly }: { fuelOnly: boolean }) {
  if (fuelOnly) return <option value="fuel">{kindLabel("fuel")}</option>;
  return groups.map(([ru, en, options]) => <optgroup key={en} label={t(ru, en)}>
    {options.map(([value, russian, english]) => <option key={value} value={value}>{t(russian, english)}</option>)}
  </optgroup>);
}

export function kindLabel(kind: ComposeKind) {
  for (const [, , options] of groups) {
    const match = options.find(([value]) => value === kind);
    if (match) return t(match[1], match[2]);
  }
  return "";
}

export function ComposerReviewForm({
  reviewKind, form, onSubmit, onKindChange, fuelOnly, saving, editing, editingNote, invalid, carMileage, currency, date,
  fuelPriceHint, hasAttachment, tripEligible, displayedTrip, onTripChange, fieldValue, suggestedValue, updateField,
}: {
  reviewKind: ComposeKind;
  form: RefObject<HTMLFormElement | null>;
  onSubmit: (event: SubmitEvent<HTMLFormElement>) => Promise<void>;
  onKindChange: (kind: ComposeKind) => void;
  fuelOnly: boolean;
  saving: boolean;
  editing: boolean;
  editingNote: boolean;
  invalid: { field: ReviewField; error: string } | null;
  carMileage: number;
  currency: string;
  date: string;
  fuelPriceHint: number | null;
  hasAttachment: boolean;
  tripEligible: boolean;
  displayedTrip: number | undefined;
  onTripChange: (checked: boolean) => void;
  fieldValue: (field: ReviewField) => string;
  suggestedValue: (field: ReviewField) => string | undefined;
  updateField: (field: ReviewField, value: string) => void;
}) {
  const tripMileageMissing = reviewKind === "trip" && !carMileage;
  const plain = reviewKind === "note" || reviewKind === "issue";
  useLayoutEffect(() => {
    if (!invalid) return;
    const control = form.current?.querySelector<HTMLElement>(`[name="${invalid.field}"]`);
    control?.focus({ preventScroll: true });
    control?.scrollIntoView({ block: "center" });
    form.current?.querySelector("#compose-field-error")?.scrollIntoView({ block: "nearest" });
  }, [form, invalid]);
  function fieldFeedback(field: ReviewField) {
    if (invalid?.field === field) {
      return <p id="compose-field-error" className="compose-message" role="alert">{invalid.error}</p>;
    }
    const parsed = suggestedValue(field);
    if (!parsed) return null;
    const display = field === "km" || field === "odometerKm" ? formatOdometerKm(Number(parsed)) : parsed;
    return <button type="button" className="compose-suggestion" onClick={() => {
      updateField(field, parsed);
      form.current?.querySelector<HTMLElement>(`[name="${field}"]`)?.focus();
    }}>{t("Composer.useTextValue", { value: display })}</button>;
  }
  function fieldStatus(name: ReviewField) {
    if (invalid?.field === name) return { "aria-invalid": true, "aria-describedby": "compose-field-error" } as const;
  }
  const numberField = (name: ReviewField, label: string, options: { min?: number; max?: number; step?: string; required?: boolean; placeholder?: string }) =>
    <><label>{label}<input type="number" inputMode={options.step ? "decimal" : "numeric"} name={name} {...options} {...fieldStatus(name)}
      readOnly={!editing} value={fieldValue(name)} onChange={(event) => updateField(name, event.target.value)} /></label>
      {fieldFeedback(name)}</>;
  const distanceField = (name: "km" | "odometerKm", label: string) =>
    <><label>{distanceLabel(label)}<ReadingInput name={name} unit={regional.distance} required={name === "km"} {...fieldStatus(name)}
      readOnly={!editing} value={fieldValue(name)} onReading={value => updateField(name, value)} /></label>
      {fieldFeedback(name)}</>;
  const line = (name: ReviewField, label: string, required = false, maxLength = 120) =>
    <><label>{label}<input type="text" name={name} maxLength={maxLength} required={required} pattern={required ? ".*\\S.*" : undefined}
      readOnly={!editing} value={fieldValue(name)} onChange={(event) => updateField(name, event.target.value)} /></label>
      {fieldFeedback(name)}</>;

  return <form className="compose-review" ref={form} onSubmit={(event) => void onSubmit(event)} aria-busy={saving}
    aria-describedby="compose-message" onKeyDown={(event) => {
      const target = event.target;
      if (event.key !== "Enter" || event.nativeEvent.isComposing || !(target instanceof HTMLInputElement)) return;
      if (target.type === "checkbox" || target.type === "radio" || target.type === "date" || target.type === "file") return;
      event.preventDefault();
      form.current?.requestSubmit();
    }}>
    <label>{t("Composer.category")}<select name="kind" value={reviewKind} disabled={!editing} onChange={(event) => onKindChange(event.target.value as ComposeKind)}>
      <KindOptions fuelOnly={fuelOnly} />
    </select></label>
    <div className="compose-fields">
      {reviewKind === "trip" && line("name", t("Composer.route"), true, 80)}
      {tripMileageMissing && distanceField("km", t("Composer.startingOdometerKm"))}
      {reviewKind === "work" && line("name", t("Composer.work"), true)}
      {reviewKind === "reminder" && <>{line("name", t("Composer.task"), true)}
        {distanceField("km", t("Composer.dueInKm"))}</>}
      {reviewKind === "odometer" && <>
        {regional.distance === "km" ? numberField("km", t("Composer.mileageKm"), { required: true, min: carMileage || 1, max: 9_999_999 })
          : distanceField("km", t("Composer.mileageKm"))}
        <Suspense fallback={null}>
          <DashboardMileageScan minimum={carMileage} disabled={!editing} onConfirm={km => updateField("km", String(km))} />
        </Suspense>
      </>}
      {reviewKind === "park" && <>{line("name", t("Composer.location"))}
        {numberField("minutes", t("Composer.timerMin"), { min: 5, max: 1440, placeholder: t("Composer.noTimer") })}</>}
      {(reviewKind === "trip" || tripEligible) && numberField("amount", ledgerLabel(reviewKind === "trip" ? t("Composer.budget") : t("Composer.amount")), {
        step: "0.01", min: reviewKind === "work" ? 0 : 0.01, max: 100_000_000, required: reviewKind !== "work",
        placeholder: reviewKind === "work" ? t("Composer.noExpense") : undefined,
      })}
      {reviewKind === "fuel" && <>
        {fuelPriceHint !== null && <p className="compose-fuel-price" role="status">
          {t("Composer.lastPricePerLiter", { price: formatKopecks(fuelPriceHint, { currency, alwaysShowKopecks: true }) })}
        </p>}
        {numberField("liters", t("Composer.volumeL"), { min: 0.001, max: 9999.999, step: "0.001" })}
        {line("fuel", t("Composer.fuel"))}{line("station", t("Composer.station"))}
        <label>{t("Composer.tankAfterRefueling")}
          <select name="tank" value={fieldValue("tank")} disabled={!editing} onChange={event => updateField("tank", event.target.value)}>
            <option value="unknown">{t("ExpenseRow.tankUnknown")}</option>
            <option value="full">{t("ExpenseSheet.fullTank")}</option>
            <option value="partial">{t("CsvPreview.partialTank")}</option>
          </select>
        </label>
      </>}
      {tripEligible && <>
        <label>{t("Composer.date")}<input type="date" name="date" required max={date} readOnly={!editing}
          value={fieldValue("date")} onChange={event => updateField("date", event.target.value)} /></label>
        {fieldFeedback("date")}
        {distanceField("odometerKm", t("Composer.mileageKm"))}
      </>}
      {displayedTrip !== undefined && <label className="compose-trip">
        {t("Composer.addToTheActiveTrip")}
        <input type="checkbox" name="inTrip" disabled={!editing} checked={displayedTrip > 0} onChange={event => onTripChange(event.target.checked)} />
      </label>}
      <label className="compose-comment">{plain ? t("Composer.text") : t("Composer.comment")}
        <textarea rows={2} name="text" required={plain && !hasAttachment} {...fieldStatus("text")} readOnly={!editingNote}
          value={fieldValue("text")} onChange={(event) => updateField("text", event.target.value)} />
      </label>
      {fieldFeedback("text")}
    </div>
  </form>;
}
