import { Fragment, useLayoutEffect, useRef, useState, type Ref, type FocusEvent, type KeyboardEvent } from "react";
import { parseDate } from "@internationalized/date";
import { Button, Calendar, CalendarCell, CalendarGrid, Heading } from "react-aria-components/Calendar";
import { I18nProvider } from "react-aria-components/I18nProvider";
import { Icon } from "./Icon.tsx";
import {
  composeIsoFromSegments, EMPTY_DATE_SEGMENTS, normalizeSegmentInput, padSegment, parseIsoSegments,
  SEGMENT_LENGTHS, stepSegmentValue, type DateSegment, type DateSegments,
} from "../lib/dateSegments.ts";
import { isValidIsoDate } from "../lib/date.ts";
import { language, t } from "../lib/i18n.ts";
import { syncTelegramBackButton } from "../lib/telegram.ts";
import "./DatePicker.css";

interface DatePickerProps {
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

const SEGMENT_DEFS: readonly { key: DateSegment; label: string; placeholder: string }[] = [
  { key: "day", label: t("DateField.day"), placeholder: t("DateField.dd") },
  { key: "month", label: t("DateField.month"), placeholder: t("DateField.mm") },
  { key: "year", label: t("DateField.year"), placeholder: t("DateField.yyyy") },
];

export default function DatePicker({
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
}: DatePickerProps) {
  const [pending, setPending] = useState<{ iso: string; segments: DateSegments } | null>(null);
  const [open, setOpen] = useState(false);
  const triggerEl = useRef<HTMLButtonElement>(null);
  const draft = pending?.iso === value ? pending.segments : parseIsoSegments(value) ?? EMPTY_DATE_SEGMENTS;
  if (pending && pending.iso !== value) setPending(null);

  function commitDraft(segments: DateSegments) {
    const iso = composeIsoFromSegments(segments);
    setPending({ iso, segments });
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
      setPending({ iso: value, segments: padded });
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
          className="date-trigger grid place-items-center min-h-tap"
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
          onSelect={iso => { setPending(null); onChange(iso); }}
          onClose={() => {
            setOpen(false);
            triggerEl.current?.focus({ preventScroll: true });
          }}
        />
      )}
    </>
  );
}

function DatePickerDialog({ value, max, onSelect, onClose }: {
  value: string;
  max: string;
  onSelect: (iso: string) => void;
  onClose: () => void;
}) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const limit = parseDate(max);
  const selected = isValidIsoDate(value) && value <= max ? parseDate(value) : null;

  useLayoutEffect(() => {
    const dialog = dialogRef.current!;
    dialog.showModal();
    dialog.querySelector<HTMLElement>(".date-day[tabindex='0']")?.focus({ preventScroll: true });
    return syncTelegramBackButton(true, () => dialog.close(), 2);
  }, []);

  function choose(iso: string) {
    onSelect(iso);
    dialogRef.current?.close();
  }

  return <dialog ref={dialogRef} className="date-picker" aria-label={t("DateField.chooseDate")} onClose={onClose}
    onClick={event => { if (event.target === event.currentTarget) event.currentTarget.close(); }}>
    <div className="date-picker-body">
      <I18nProvider locale={language === "ru" ? "ru-RU" : "en-GB"}>
        <Calendar aria-label={t("DateField.daysOfMonth")} value={selected} maxValue={limit}
          defaultFocusedValue={selected ?? limit} firstDayOfWeek="mon" onChange={date => choose(date.toString())}>
          <div className="date-picker-head grid items-center gap-1">
            <Button slot="previous" className="date-nav grid place-items-center" aria-label={t("DateField.previousMonth")}><Icon name="previous" /></Button>
            <Heading className="date-picker-title" />
            <Button slot="next" className="date-nav grid place-items-center" aria-label={t("DateField.nextMonth")}><Icon name="next" /></Button>
          </div>
          <CalendarGrid className="date-grid" weekdayStyle="short">
            {date => <CalendarCell date={date} className="date-day" data-date={date.toString()}
              render={props => <div {...props} aria-current={date.compare(limit) === 0 ? "date" : undefined} />} />}
          </CalendarGrid>
        </Calendar>
      </I18nProvider>
      <div className="date-picker-footer flex items-center justify-between gap-1">
        <button type="button" onClick={() => dialogRef.current?.close()}>{t("DateField.cancel")}</button>
        <button type="button" onClick={() => choose(max)}>{t("DateField.today")}</button>
      </div>
    </div>
  </dialog>;
}
