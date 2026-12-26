import { locale, t } from "../../../lib/i18n.ts";
import { readingFormat } from "../../../lib/regional.ts";

const { decimal } = readingFormat(locale);
const erase = "⌫";
const keys = [..."123456789", decimal, "0", erase];

export function numberPadEdit(value: string, start: number, end: number, key: string, precision: number) {
  if (key === erase && start === end) start = Math.max(0, start - 1);
  const insert = key === erase ? "" : key === decimal && start === 0 ? `0${decimal}` : key;
  const next = value.slice(0, start) + insert + value.slice(end);
  const compact = next.replace(/[\s_]/g, "");
  const [whole = "", fraction = "", ...extra] = compact.split(/[.,]/);
  if (key !== erase && (extra.length || !/^\d{0,10}$/.test(whole) || !/^\d*$/.test(fraction) || fraction.length > precision)) {
    return null;
  }
  return next !== value ? { value: next, caret: start + insert.length } : null;
}

export function ExpenseNumberPad({ onKey }: { onKey: (key: string) => void }) {
  return (
    <div className="record-pad" role="group" aria-label={t("ExpenseNumberPad.numberPad")}>
      {keys.map((key) => (
        <button key={key} type="button" tabIndex={-1}
          aria-label={key === erase ? t("ExpenseNumberPad.deleteDigit") : key === decimal ? t("ExpenseSheet.decimalSeparator") : undefined}
          onPointerDown={(event) => { if (event.isPrimary && event.button === 0) event.preventDefault(); }}
          onClick={() => onKey(key)}>
          {key}
        </button>
      ))}
    </div>
  );
}
