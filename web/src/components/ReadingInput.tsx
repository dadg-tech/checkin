import { useState, type ComponentProps } from "react";
import { fromMetric, readingFormat, toMetric, type Reading } from "../lib/regional.ts";
import { locale } from "../lib/i18n.ts";

type Props = Omit<ComponentProps<"input">, "value" | "onChange"> & {
  value: string;
  unit: Reading;
  originalQuantity?: number;
  onReading: (metric: string, normalized: string) => void;
};

const { decimal, normalize } = readingFormat(locale);

// Keep partial input (including a trailing decimal separator) while editing.
// Only canonical readings reach validation, computation and draft persistence.
export function ReadingInput({ value, unit, originalQuantity, onReading, ...props }: Props) {
  const [edit, setEdit] = useState<{ raw: string; metric: string }>();
  const initial = originalQuantity && toMetric(String(originalQuantity), unit) === value
    ? String(originalQuantity)
    : fromMetric(value, unit);
  const display = edit?.metric === value ? edit.raw : initial.replace(".", decimal);
  return <input {...props} inputMode={unit === "km" ? "numeric" : "decimal"}
    value={display}
    onChange={event => {
      const raw = event.target.value;
      const normalized = normalize(raw, unit);
      const converted = toMetric(normalized, unit);
      setEdit({ raw, metric: converted });
      onReading(converted, normalized);
    }} />;
}
