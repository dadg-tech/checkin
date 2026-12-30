import { useId, useRef, useState } from "react";
import type { HistoryRecord, HistorySelectionRequest, ServiceBookResponse } from "@shared/types";
import { formatDateRu } from "../lib/date.ts";
import { t } from "../lib/i18n.ts";
import { formatOdometerKm } from "../lib/money.ts";
import { AlertDialog } from "../ui/AlertDialog.tsx";

export function HistoryRecordLabel({ record }: { record: HistoryRecord }) {
  const kind = {
    repair: t("PassportPrint.repair"),
    service: t("PassportPrint.service"),
    odometer: t("ServiceBook.odometerHistory"),
  };
  const sources = {
    qr: t("ServiceBook.receiptQRCodeProvided"),
    receipt: t("ServiceBook.fromAReceiptOrWorkOrder"),
    attachment: t("ServiceBook.fileAttached"),
    none: t("ServiceBook.unverified"),
    manual: t("ServiceBook.manual"),
    expense: t("ServiceBook.fromAnExpense"),
    service: t("ServiceBook.fromAWorkRecord"),
    home_assistant: "Home Assistant",
  };
  return <>
    {formatDateRu(record.date, 0)} · {kind[record.kind]}
    {record.odometerKm !== null && ` · ${formatOdometerKm(record.odometerKm)}`}
    {" · "}{sources[record.source]}
    {record.archived && ` · ${t("HistorySelection.archived")}`}
  </>;
}

export function HistorySelection({ report, disabled, onCreate }: {
  report: ServiceBookResponse;
  disabled: boolean;
  onCreate: (input: HistorySelectionRequest) => void;
}) {
  const [recipient, setRecipient] = useState("");
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set());
  const [review, setReview] = useState(false);
  const [confirmClear, setConfirmClear] = useState(false);
  const recipientInput = useRef<HTMLInputElement>(null);
  const reviewHeading = useRef<HTMLHeadingElement>(null);
  const helpId = useId();
  const errorId = useId();
  const statusId = useId();
  const recipientId = Number(recipient);
  const valid = /^[1-9]\d*$/.test(recipient) && Number.isSafeInteger(recipientId);
  const invalid = !!recipient && !valid;
  const works = report.works.filter(work => work.handoverEligible);
  const records = [
    ...works.map(work => ({
      id: work.id, key: `work-${work.id}`, title: work.title,
      record: { kind: work.kind, date: work.doneDate, odometerKm: work.odometerKm, source: work.evidence, archived: work.archived },
    })),
    ...report.readings.map(reading => ({
      id: reading.id, key: `reading-${reading.id}`, title: undefined,
      record: { kind: "odometer" as const, date: reading.recordedDate, odometerKm: reading.odometerKm, source: reading.captureSource ?? reading.source, archived: reading.archived },
    })),
  ].sort((a, b) => b.record.date.localeCompare(a.record.date));
  const chosen = records.filter(item => selected.has(item.key));
  function sellerLabel({ title, record }: (typeof records)[number]) {
    return <span>
      {title && <strong className="block">{title}<span className="sr-only"> · {t("R5Book.ownerTitle")}</span></strong>}
      <HistoryRecordLabel record={record} />
    </span>;
  }

  function toggle(key: string, checked: boolean) {
    setSelected(previous => {
      const next = new Set(previous);
      if (checked) next.add(key);
      else next.delete(key);
      return next;
    });
  }

  if (records.length === 0) return <p>{t("HistorySelection.empty")}</p>;
  const ready = valid && chosen.length > 0 && chosen.length <= 1000;
  const count = t("HistorySelection.count", { count: chosen.length });
  function showReview(next: boolean) {
    setReview(next);
    requestAnimationFrame(() => (next ? reviewHeading.current : recipientInput.current)?.focus());
  }
  return <>
    <p className="service-book-screen-note">{t("HistorySelection.exclusions")}</p>
    {review ? <>
      <h4 className="service-book-subheading scroll-mt-4" ref={reviewHeading} tabIndex={-1}>
        {t("HistorySelection.recipient")} {recipientId} · {count}
      </h4>
      <ul>{chosen.map(item => <li key={item.key}>{sellerLabel(item)}</li>)}</ul>
      <div className="service-book-toolbar-row flex flex-wrap items-center justify-between gap-2.5 min-w-0">
        <button type="button" className="service-book-btn" disabled={disabled || !ready}
          onClick={() => onCreate({
            recipientId,
            workIds: chosen.filter(item => item.record.kind !== "odometer").map(item => item.id),
            readingIds: chosen.filter(item => item.record.kind === "odometer").map(item => item.id),
          })}>{t("ServiceBookLinks.createSingleUseLink")}</button>
        <button type="button" className="service-book-btn" disabled={disabled} onClick={() => showReview(false)}>{t("HistorySelection.edit")}</button>
      </div>
    </> : <>
      <label className="service-book-toolbar-row flex flex-wrap items-center justify-between gap-2.5 min-w-0">
        {t("HistorySelection.recipient")}{" "}
        <input ref={recipientInput} type="text" inputMode="numeric" autoComplete="off" value={recipient} disabled={disabled}
          aria-invalid={invalid || undefined} aria-describedby={invalid ? errorId + " " + helpId : helpId}
          onChange={event => setRecipient(event.currentTarget.value.trim())} />
      </label>
      {invalid && <p className="text-danger" role="alert" id={errorId}>{t("HistorySelection.invalidRecipient")}</p>}
      <p id={helpId} className="service-book-screen-note">{t("R5Book.recipientHelp")}</p>
      <ul className="history-selection">{records.map(item => <li key={item.key}>
        <label><input type="checkbox" checked={selected.has(item.key)}
          disabled={disabled || selected.size >= 1000 && !selected.has(item.key)}
          onChange={event => toggle(item.key, event.currentTarget.checked)} />
          {sellerLabel(item)}
        </label>
      </li>)}</ul>
      <p role="status" id={statusId} className="service-book-screen-note">
        {count}
        {!valid && <> · {t("HistorySelection.enterRecipient")}</>}
        {chosen.length === 0 && <> · {t("HistorySelection.chooseRecords")}</>}
      </p>
      <button type="button" className="service-book-btn" disabled={disabled || !ready} aria-describedby={statusId} onClick={() => showReview(true)}>
        {t("HistorySelection.preview")}
      </button>
      {(recipient || selected.size > 0) && <button type="button" className="service-book-btn" disabled={disabled}
        aria-haspopup="dialog" onClick={event => {
          event.currentTarget.focus({ preventScroll: true });
          setConfirmClear(true);
        }}>{t("HistorySelection.clear")}</button>}
      {confirmClear && <AlertDialog title={t("HistorySelection.confirmClear")} cancelLabel={t("TokenControls.cancel")}
        confirmLabel={t("HistorySelection.clear")} onCancel={() => setConfirmClear(false)} onConfirm={() => {
          setRecipient("");
          setSelected(new Set());
          setConfirmClear(false);
          requestAnimationFrame(() => recipientInput.current?.focus());
        }} />}
    </>}
  </>;
}
