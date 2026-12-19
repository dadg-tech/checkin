import { t } from "../lib/i18n.ts";
import {
  Fragment,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type FocusEvent,
  type KeyboardEvent,
  type Ref,
} from "react";
import {
  clampIsoDate,
  composeIsoFromSegments,
  EMPTY_DATE_SEGMENTS,
  monthGrid,
  normalizeSegmentInput,
  padSegment,
  parseIsoSegments,
  SEGMENT_LENGTHS,
  shiftIsoDate,
  shiftIsoMonths,
  stepSegmentValue,
  weekdayIndex,
  type DateSegment,
  type DateSegments,
} from "../lib/calendar.ts";
import { formatFullDateRu, formatMonthRu, isValidIsoDate, shiftMonth } from "../lib/date.ts";
import { syncTelegramBackButton } from "../lib/telegram.ts";
import { Icon } from "./Icons.tsx";
import "./DateField.css";

const WEEKDAYS = [t("DateField.mo"), t("DateField.tu"), t("DateField.we"), t("DateField.th"), t("DateField.fr"), t("DateField.sa"), t("DateField.su")] as const;

const SEGMENT_DEFS: readonly { key: DateSegment; label: string; placeholder: string }[] = [
  { key: "day", label: t("DateField.day"), placeholder: t("DateField.dd") },
  { key: "month", label: t("DateField.month"), placeholder: t("DateField.mm") },
  { key: "year", label: t("DateField.year"), placeholder: t("DateField.yyyy") },
];

interface DateFieldProps {
  id: string;
  labelId: string;
  value: string;
  onChange: (iso: string) => void;
  onBlur?: () => void;
  max: string;
  disabled?: boolean;
  "aria-invalid"?: boolean;
  "aria-describedby"?: string;
  fieldRef?: Ref<HTMLInputElement>;
}

export function DateField({
  id,
  labelId,
  value,
  onChange,
  onBlur,
  max,
  disabled = false,
  "aria-invalid": ariaInvalid,
  "aria-describedby": ariaDescribedBy,
  fieldRef,
}: DateFieldProps) {
  const [draft, setDraft] = useState<DateSegments>(() => parseIsoSegments(value) ?? { ...EMPTY_DATE_SEGMENTS });
  const [open, setOpen] = useState(false);
  const triggerEl = useRef<HTMLButtonElement | null>(null);
  const emittedRef = useRef<string | null>(null);
  const previousValue = useRef(value);

  useEffect(() => {
    if (value === previousValue.current) {
      if (value === emittedRef.current) emittedRef.current = null;
      return;
    }
    previousValue.current = value;
    if (value === emittedRef.current) {
      emittedRef.current = null;
      return;
    }
    if (!value) {
      setDraft({ ...EMPTY_DATE_SEGMENTS });
      return;
    }
    const parsed = parseIsoSegments(value);
    if (parsed) setDraft(parsed);
  }, [value]);

  function commitDraft(next: DateSegments) {
    setDraft(next);
    const iso = composeIsoFromSegments(next);
    emittedRef.current = iso;
    onChange(iso);
  }

  function handleGroupBlur(event: FocusEvent<HTMLDivElement>) {
    if (event.currentTarget.contains(event.relatedTarget as Node | null)) return;
    const padded = {
      day: padSegment("day", draft.day),
      month: padSegment("month", draft.month),
      year: padSegment("year", draft.year),
    };
    if (padded.day !== draft.day || padded.month !== draft.month || padded.year !== draft.year) {
      setDraft(padded);
    }
    onBlur?.();
  }

  function handleSegmentChange(segment: DateSegment, raw: string) {
    commitDraft({ ...draft, [segment]: normalizeSegmentInput(segment, raw) });
  }

  function handleSegmentKeyDown(event: KeyboardEvent<HTMLInputElement>, segment: DateSegment) {
    if (event.key !== "ArrowUp" && event.key !== "ArrowDown") return;
    event.preventDefault();
    const delta = event.key === "ArrowUp" ? 1 : -1;
    const fallbackYear = Number(max.slice(0, 4)) || new Date().getFullYear();
    commitDraft({
      ...draft,
      [segment]: stepSegmentValue(segment, draft[segment], delta, fallbackYear),
    });
  }

  function selectFromCalendar(iso: string) {
    const parsed = parseIsoSegments(iso);
    if (parsed) setDraft(parsed);
    emittedRef.current = iso;
    onChange(iso);
  }

  return (
    <>
      <div
        className="date-field"
        role="group"
        aria-labelledby={labelId}
        aria-invalid={ariaInvalid}
        aria-describedby={ariaDescribedBy}
        onBlur={handleGroupBlur}
      >
        <div className="date-segments">
          {SEGMENT_DEFS.map((segment, index) => (
            <Fragment key={segment.key}>
              {index > 0 && <span className="date-separator" aria-hidden="true">.</span>}
              <input
                ref={segment.key === "day" ? fieldRef : undefined}
                id={segment.key === "day" ? id : undefined}
                className="date-segment"
                data-segment={segment.key}
                type="text"
                inputMode="numeric"
                autoComplete="off"
                pattern="[0-9]*"
                maxLength={SEGMENT_LENGTHS[segment.key]}
                aria-label={segment.label}
                placeholder={segment.placeholder}
                value={draft[segment.key]}
                disabled={disabled}
                onChange={(event) => handleSegmentChange(segment.key, event.target.value)}
                onKeyDown={(event) => handleSegmentKeyDown(event, segment.key)}
              />
            </Fragment>
          ))}
        </div>
        <button
          ref={triggerEl}
          type="button"
          className="date-trigger"
          aria-label={t("DateField.chooseDate")}
          aria-haspopup="dialog"
          aria-expanded={open}
          disabled={disabled}
          onClick={() => setOpen(true)}
        >
          <Icon name="calendar" size={20} />
        </button>
      </div>
      {open && (
        <DatePickerDialog
          value={value}
          max={max}
          onSelect={selectFromCalendar}
          onClose={() => {
            setOpen(false);
            triggerEl.current?.focus({ preventScroll: true });
          }}
        />
      )}
    </>
  );
}

function DatePickerDialog({
  value,
  max,
  onSelect,
  onClose,
}: {
  value: string;
  max: string;
  onSelect: (iso: string) => void;
  onClose: () => void;
}) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const gridRef = useRef<HTMLDivElement>(null);
  const focusPending = useRef(false);
  const initialDate = isValidIsoDate(value) && value <= max ? value : max;
  const [viewMonth, setViewMonth] = useState(() => initialDate.slice(0, 7));
  const [focusedIso, setFocusedIso] = useState(initialDate);

  useLayoutEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (!dialog.open) dialog.showModal();
    dialog.querySelector<HTMLButtonElement>(".date-day[tabindex='0']")?.focus({ preventScroll: true });
    return syncTelegramBackButton(true, () => dialog.close());
  }, []);

  useLayoutEffect(() => {
    if (!focusPending.current) return;
    focusPending.current = false;
    gridRef.current?.querySelector<HTMLButtonElement>(`[data-date="${focusedIso}"]`)?.focus({ preventScroll: true });
  }, [focusedIso, viewMonth]);

  function choose(iso: string) {
    if (iso > max) return;
    onSelect(iso);
    dialogRef.current?.close();
  }

  function moveFocus(iso: string) {
    const target = clampIsoDate(iso, max);
    const targetMonth = target.slice(0, 7);
    if (target === focusedIso && targetMonth === viewMonth) {
      gridRef.current?.querySelector<HTMLButtonElement>(`[data-date="${target}"]`)?.focus({ preventScroll: true });
      return;
    }
    focusPending.current = true;
    setFocusedIso(target);
    setViewMonth(targetMonth);
  }

  function changeMonth(delta: number) {
    const next = clampIsoDate(shiftIsoMonths(focusedIso, delta), max);
    setFocusedIso(next);
    setViewMonth(next.slice(0, 7));
  }

  function handleGridKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    if (!(event.target instanceof HTMLButtonElement) || !event.target.dataset.date) return;
    const current = event.target.dataset.date;
    switch (event.key) {
      case "ArrowLeft":
        event.preventDefault();
        moveFocus(shiftIsoDate(current, -1));
        break;
      case "ArrowRight":
        event.preventDefault();
        moveFocus(shiftIsoDate(current, 1));
        break;
      case "ArrowUp":
        event.preventDefault();
        moveFocus(shiftIsoDate(current, -7));
        break;
      case "ArrowDown":
        event.preventDefault();
        moveFocus(shiftIsoDate(current, 7));
        break;
      case "Home":
        event.preventDefault();
        moveFocus(shiftIsoDate(current, -weekdayIndex(current)));
        break;
      case "End":
        event.preventDefault();
        moveFocus(clampIsoDate(shiftIsoDate(current, 6 - weekdayIndex(current)), max));
        break;
      case "PageUp":
        event.preventDefault();
        moveFocus(shiftIsoMonths(current, event.shiftKey ? -12 : -1));
        break;
      case "PageDown":
        event.preventDefault();
        moveFocus(shiftIsoMonths(current, event.shiftKey ? 12 : 1));
        break;
      default:
        break;
    }
  }

  const maxMonth = max.slice(0, 7);
  const nextMonth = shiftMonth(viewMonth, 1);
  const cells = monthGrid(viewMonth);
  const rows = Array.from({ length: 6 }, (_, row) => cells.slice(row * 7, row * 7 + 7));

  return (
    <dialog
      ref={dialogRef}
      className="date-picker"
      aria-label={t("DateField.chooseDate")}
      onClose={onClose}
      onClick={(event) => {
        if (event.target === event.currentTarget) event.currentTarget.close();
      }}
    >
      <div className="date-picker-body">
        <div className="date-picker-head">
          <button
            type="button"
            className="date-nav"
            aria-label={t("DateField.previousMonth")}
            disabled={viewMonth <= "0001-01"}
            onClick={() => changeMonth(-1)}
          >
            <Icon name="previous" />
          </button>
          <strong className="date-picker-title" aria-live="polite">{formatMonthRu(viewMonth)}</strong>
          <button
            type="button"
            className="date-nav"
            aria-label={t("DateField.nextMonth")}
            disabled={nextMonth > maxMonth}
            onClick={() => changeMonth(1)}
          >
            <Icon name="next" />
          </button>
        </div>
        <div className="date-weekdays" aria-hidden="true">
          {WEEKDAYS.map((weekday) => <span key={weekday}>{weekday}</span>)}
        </div>
        <div ref={gridRef} className="date-grid" role="grid" aria-label={t("DateField.daysOfMonth")} onKeyDown={handleGridKeyDown}>
          {rows.map((row, rowIndex) => (
            <div className="date-row" role="row" key={rowIndex}>
              {row.map((cell) => {
                const selected = cell.iso === value;
                return (
                  <div className="date-cell" role="gridcell" aria-selected={selected} key={cell.iso}>
                    <button
                      type="button"
                      className="date-day"
                      data-date={cell.iso}
                      data-selected={selected ? "true" : undefined}
                      data-outside={cell.inMonth ? undefined : "true"}
                      aria-label={formatFullDateRu(cell.iso)}
                      aria-current={cell.iso === max ? "date" : undefined}
                      disabled={cell.iso > max}
                      tabIndex={cell.iso === focusedIso ? 0 : -1}
                      onFocus={() => {
                        if (cell.iso !== focusedIso) setFocusedIso(cell.iso);
                      }}
                      onClick={() => choose(cell.iso)}
                    >
                      {cell.day}
                    </button>
                  </div>
                );
              })}
            </div>
          ))}
        </div>
        <div className="date-picker-footer">
          <button type="button" onClick={() => dialogRef.current?.close()}>{t("DateField.cancel")}</button>
          <button type="button" onClick={() => choose(max)}>{t("DateField.today")}</button>
        </div>
      </div>
    </dialog>
  );
}
