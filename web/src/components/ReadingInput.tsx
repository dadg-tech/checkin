import { useLayoutEffect, useState, type ComponentProps } from "react";
import { fromMetric, readingFormat, toMetric, type Reading } from "../lib/regional.ts";
import { locale } from "../lib/i18n.ts";

type Props = Omit<ComponentProps<"input">, "value" | "onChange"> & {
  value: string;
  unit: Reading;
  groupKilometers?: boolean;
  originalQuantity?: number;
  onReading: (metric: string, normalized: string) => void;
};

const { decimal, normalize } = readingFormat(locale);

// Keep partial input (including a trailing decimal separator) while editing.
// Only canonical readings reach validation, computation and draft persistence.
export function ReadingInput({ value, unit, originalQuantity, groupKilometers, onReading, ...props }: Props) {
  const [edit, setEdit] = useState<{ raw: string; metric: string }>();
  const [focused, setFocused] = useState<HTMLInputElement | null>(null);
  useLayoutEffect(() => { focused?.select(); }, [focused]);
  const initial = originalQuantity && toMetric(String(originalQuantity), unit) === value
    ? String(originalQuantity)
    : fromMetric(value, unit);
  const group = groupKilometers && unit === "km";
  const display = group && !focused && /^\d{4,10}$/.test(value)
    ? Number(value).toLocaleString(locale)
    : edit?.metric === value ? edit.raw : initial.replace(".", decimal);
  return <input {...props} inputMode={unit === "km" ? "numeric" : "decimal"}
    value={display}
    onFocus={group ? event => { setFocused(event.currentTarget); props.onFocus?.(event); } : props.onFocus}
    onBlur={group ? event => { setFocused(null); props.onBlur?.(event); } : props.onBlur}
    onChange={event => {
      const raw = event.target.value;
      const normalized = normalize(raw, unit);
      const converted = toMetric(normalized, unit);
      setEdit({ raw, metric: converted });
      onReading(converted, normalized);
    }} />;
}
