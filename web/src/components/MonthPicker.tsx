import { t } from "../lib/i18n.ts";
import { useLayoutEffect, useRef, useState, type KeyboardEvent } from "react";
import { currentMonthIso, formatMonthRu, shiftMonth } from "../lib/date.ts";
import { syncTelegramBackButton } from "../lib/telegram.ts";
import { Icon } from "../ui/Icon.tsx";
import "./MonthPicker.css";

interface MonthPickerProps {
  month: string;
  maxMonth: string;
  availableMonths?: readonly string[];
  onChange: (nextMonth: string) => void;
  rightText?: string;
}

function moveMonthFocus(event: KeyboardEvent<HTMLDivElement>) {
  const steps: Record<string, number> = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -3, ArrowDown: 3 };
  const step = steps[event.key];
  if (!step || !(event.target instanceof HTMLButtonElement)) return;
  event.preventDefault();
  const cells = Array.from(event.currentTarget.querySelectorAll("button"));
  cells[cells.indexOf(event.target) + step]?.focus();
}

function MonthCalendar({
  month, maxMonth, availableMonths, onChange, onClose, trigger,
}: MonthPickerProps & { onClose: () => void; trigger: HTMLButtonElement | null }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const selected = useRef<HTMLButtonElement>(null);
  const [year, setYear] = useState(() => Number(month.slice(0, 4)));
  const current = currentMonthIso();

  useLayoutEffect(() => {
    const calendar = dialog.current!;
    if (!calendar.open) calendar.showModal();
    if (trigger && !trigger.matches(":focus-visible")) {
      const origin = trigger.getBoundingClientRect();
      const bounds = calendar.getBoundingClientRect();
      calendar.style.transformOrigin =
        `${origin.x + origin.width / 2 - bounds.x}px ${origin.y + origin.height / 2 - bounds.y}px`;
    }
    selected.current?.focus({ preventScroll: true });
    return syncTelegramBackButton(true, () => calendar.close(), 2);
  }, []);

  function choose(value: string) {
    dialog.current?.close();
    if (value !== month) onChange(value);
  }

  return (
    <dialog
      ref={dialog}
      className="month-calendar"
      aria-label={t("MonthPicker.chooseMonth")}
      onClose={onClose}
      onClick={(event) => {
        if (event.target === event.currentTarget) event.currentTarget.close();
      }}
    >
      <div className="month-calendar-body">
        <div className="month-calendar-year">
          <button type="button" aria-label={t("MonthPicker.previousYear")} disabled={year <= 1} onClick={() => setYear(year - 1)}>
            <Icon name="previous" />
          </button>
          <strong className="tnum" aria-live="polite">{year}</strong>
          <button type="button" aria-label={t("MonthPicker.nextYear")} disabled={year >= Number(maxMonth.slice(0, 4))} onClick={() => setYear(year + 1)}>
            <Icon name="next" />
          </button>
        </div>
        <div className="month-calendar-grid grid grid-cols-3 gap-2" onKeyDown={moveMonthFocus}>
          {Array.from({ length: 12 }, (_, index) => {
            const value = `${String(year).padStart(4, "0")}-${String(index + 1).padStart(2, "0")}`;
            const label = formatMonthRu(value);
            const hasExpenses = availableMonths?.includes(value);
            return (
              <button
                key={index}
                type="button"
                ref={value === month ? selected : undefined}
                aria-label={hasExpenses ? `${label}, ${t("MonthPicker.hasExpenses")}` : label}
                aria-current={value === current ? "date" : undefined}
                aria-pressed={value === month}
                data-has-expenses={hasExpenses || undefined}
                disabled={value > maxMonth}
                onClick={() => choose(value)}
              >
                <span className="month-full">{label.split(" ")[0]}</span>
                <span className="month-short">{label.slice(0, 3)}</span>
              </button>
            );
          })}
        </div>
        {availableMonths?.length ? <span className="month-calendar-key flex items-center justify-center gap-1.5" aria-hidden="true">{t("MonthPicker.hasExpenses2")}</span> : null}
        <div className="month-calendar-footer">
          <button type="button" onClick={() => dialog.current?.close()}>{t("MonthPicker.cancel")}</button>
          <button type="button" onClick={() => choose(current)} disabled={current > maxMonth}>{t("MonthPicker.thisMonth")}</button>
        </div>
      </div>
    </dialog>
  );
}

export function MonthPicker(props: MonthPickerProps) {
  const { month, maxMonth, onChange, rightText } = props;
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const nextMonth = shiftMonth(month, 1).padStart(7, "0");
  const prevMonth = shiftMonth(month, -1).padStart(7, "0");
  const canGoNext = nextMonth <= maxMonth;

  return (
    <div className="month-row flex flex-wrap items-center justify-between gap-2">
      <div className="month-pill inline-flex items-center min-w-0 gap-1" role="group" aria-label={t("MonthPicker.monthSelection")}>
        <button
          type="button"
          className="month-arrow grid place-items-center"
          onClick={() => onChange(prevMonth)}
          disabled={month === "0001-01"}
          aria-label={t("MonthPicker.previousMonth")}
        >
          <Icon name="previous" />
        </button>
        <button
          type="button"
          ref={trigger}
          className="month-name"
          aria-haspopup="dialog"
          aria-expanded={open}
          onClick={() => setOpen(true)}
        >
          {formatMonthRu(month)}
          <Icon name="calendar" size={15} />
        </button>
        <button
          type="button"
          className="month-arrow grid place-items-center"
          onClick={() => onChange(nextMonth)}
          disabled={!canGoNext}
          aria-label={t("MonthPicker.nextMonth")}
        >
          <Icon name="next" />
        </button>
      </div>
      {rightText ? (
        <span className="month-summary-badge tnum">
          <small>{t("MonthPicker.total")}</small>
          <span>{rightText}</span>
        </span>
      ) : null}
      {open && (
        <MonthCalendar
          {...props}
          trigger={trigger.current}
          onClose={() => {
            setOpen(false);
            trigger.current?.focus({ preventScroll: true });
          }}
        />
      )}
    </div>
  );
}
