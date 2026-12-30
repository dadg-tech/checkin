import { useState } from "react";
import type { HistoryRecord, HistorySelectionRequest, ServiceBookResponse } from "@shared/types";
import { formatDateRu } from "../lib/date.ts";
import { t } from "../lib/i18n.ts";
import { formatOdometerKm } from "../lib/money.ts";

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
  const recipientId = Number(recipient);
  const valid = /^[1-9]\d*$/.test(recipient) && Number.isSafeInteger(recipientId);
  const works = report.works.filter(work => work.handoverEligible);
  const records = [
    ...works.map(work => ({
      id: work.id, key: `work-${work.id}`,
      record: { kind: work.kind, date: work.doneDate, odometerKm: work.odometerKm, source: work.evidence, archived: work.archived },
    })),
    ...report.readings.map(reading => ({
      id: reading.id, key: `reading-${reading.id}`,
      record: { kind: "odometer" as const, date: reading.recordedDate, odometerKm: reading.odometerKm, source: reading.captureSource ?? reading.source, archived: reading.archived },
    })),
  ].sort((a, b) => b.record.date.localeCompare(a.record.date));
  const chosen = records.filter(item => selected.has(item.key));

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
  return <>
    <p className="service-book-screen-note">{t("HistorySelection.exclusions")}</p>
    {review ? <>
      <p>{t("HistorySelection.recipient")} <strong>{recipientId}</strong></p>
      <ul>{chosen.map(({ key, record }) => <li key={key}><HistoryRecordLabel record={record} /></li>)}</ul>
      <div className="service-book-toolbar-row flex flex-wrap items-center justify-between gap-2.5 min-w-0">
        <button type="button" className="service-book-btn" disabled={disabled || !ready}
          onClick={() => onCreate({
            recipientId,
            workIds: chosen.filter(item => item.record.kind !== "odometer").map(item => item.id),
            readingIds: chosen.filter(item => item.record.kind === "odometer").map(item => item.id),
          })}>{t("ServiceBookLinks.createSingleUseLink")}</button>
        <button type="button" className="service-book-btn" disabled={disabled} onClick={() => setReview(false)}>{t("HistorySelection.edit")}</button>
      </div>
    </> : <>
      <label className="service-book-toolbar-row flex flex-wrap items-center justify-between gap-2.5 min-w-0">
        {t("HistorySelection.recipient")}{" "}
        <input type="text" inputMode="numeric" value={recipient} disabled={disabled}
          onChange={event => setRecipient(event.currentTarget.value.trim())} />
      </label>
      <p className="service-book-screen-note">{t("HistorySelection.recipientHelp")}</p>
      <ul>{records.map(({ key, record }) => <li key={key}>
        <label><input type="checkbox" checked={selected.has(key)}
          disabled={disabled || selected.size >= 1000 && !selected.has(key)}
          onChange={event => toggle(key, event.currentTarget.checked)} />{" "}
          <HistoryRecordLabel record={record} />
        </label>
      </li>)}</ul>
      <button type="button" className="service-book-btn" disabled={disabled || !ready} onClick={() => setReview(true)}>
        {t("HistorySelection.preview")}
      </button>
    </>}
  </>;
}
