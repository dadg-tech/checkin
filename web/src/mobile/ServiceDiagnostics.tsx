import { useState } from "react";
import type { CarNote } from "@shared/types";
import { useCarScope } from "../lib/car-scope.ts";
import { todayIso } from "../lib/date.ts";
import { useGarageAccess } from "../lib/garage-access.tsx";
import { locale, t } from "../lib/i18n.ts";
import { useLatestTelemetryQuery, useMobileRecordsQuery } from "../lib/queries.ts";
import { useMobile } from "./context.ts";
import { MobileSheet } from "./MobileSheet.tsx";
import { serviceDay, serviceKm, serviceReading, serviceTime } from "./ServiceData.ts";
import { ServiceMedia, ServiceStatus } from "./ServiceHistory.tsx";
import { ServiceTools } from "./ServiceTools.tsx";
import { Glyph } from "./ui.tsx";

const telemetryNumber = new Intl.NumberFormat(locale, { maximumFractionDigits: 2 });
const issueImportance = {
  low: t("Service.lowPriority"),
  medium: t("Service.mediumPriority"),
  high: t("Service.highPriority"),
};

export function ServiceDiagnostics() {
  const { api } = useCarScope();
  const access = useGarageAccess();
  const { forms, isOnline, maintenance } = useMobile();
  const [tools, setTools] = useState(false);
  const [note, setNote] = useState<CarNote>();
  const telemetry = useLatestTelemetryQuery();
  const records = useMobileRecordsQuery();
  const issues = maintenance.issuesQuery.data?.items ?? [];
  const remarks = records.data?.notes.filter(note => note.kind === "issue") ?? [];
  const reading = telemetry.data;
  const hasSample = reading && (reading.batteryV != null || reading.odometerKm != null || reading.fuelPct != null || !!reading.dtcCodes?.length);
  const canReport = access.canWriteNonFuel && isOnline;
  const reportIssue = () => forms.openMaintenanceSheet({ kind: "issue", issue: null });
  const remarkDate = (createdAt: string) => {
    const date = new Date(createdAt);
    return `${serviceDay(todayIso(date))}, ${serviceTime.format(date)}`;
  };
  const emptyTelemetry = !hasSample && !telemetry.isPending && !telemetry.isError;
  return <>
    {!emptyTelemetry && <section className="auto-section service-obd">
      <div className="auto-section-title flex-wrap">
        <h2>{t("Service.obdDiagnostics")}</h2>
        {hasSample && <span><time dateTime={reading.observedAt}>{serviceReading(reading.observedAt)}</time></span>}
      </div>
      {hasSample ? <dl className="mobile-metrics flex flex-wrap gap-x-4 gap-y-2.5 mt-3 mb-0 mx-0 *:flex-auto">
        {reading.batteryV != null && <div><dt>{t("Service.battery")}</dt><dd>{telemetryNumber.format(reading.batteryV)} {t("Service.v")}</dd></div>}
        {reading.odometerKm != null && <div><dt>{t("Service.odometer")}</dt><dd>{serviceKm(reading.odometerKm)}</dd></div>}
        {reading.fuelPct != null && <div><dt>{t("Service.fuel")}</dt><dd>{telemetryNumber.format(reading.fuelPct)}%</dd></div>}
        {!!reading.dtcCodes?.length && <div><dt>{t("Service.faultCodes")}</dt><dd>{reading.dtcCodes.join(", ")}</dd></div>}
      </dl> : <ServiceStatus pending={telemetry.isPending} error={telemetry.isError} offline={!isOnline && (telemetry.isPaused || telemetry.isPending)} retry={() => void telemetry.refetch()} />}
    </section>}
    {(remarks.length > 0 || issues.length > 0 || records.isError || maintenance.issuesQuery.isError) && <section className="auto-section service-remarks">
      <div className="auto-section-title"><h2>{t("Service.remarks")}</h2></div>
      {remarks.map(note => <button className="auto-row" type="button" key={note.id} onClick={() => setNote(note)}>
        <Glyph name="alert" />
        <span className="note-excerpt">{note.text || note.fileName}
          <small>{remarkDate(note.createdAt)}{note.fileName ? ` · ${t("Service.attachment")}` : ""}</small>
        </span><Glyph name="chevron-right" className="sm" />
      </button>)}
      {issues.map(issue => <button className="auto-row" type="button" key={issue.id} onClick={() => forms.serviceControls.onOpenIssue(issue)}>
        <Glyph name="alert" />
        <span className="note-excerpt">{issue.title}<small>{issueImportance[issue.severity]} · <time dateTime={issue.reportedDate}>{serviceDay(issue.reportedDate)}</time></small></span>
        <Glyph name="chevron-right" className="sm" />
      </button>)}
      {(records.isError || maintenance.issuesQuery.isError) && <ServiceStatus pending={false} error retry={() => {
        if (records.isError) void records.refetch();
        if (maintenance.issuesQuery.isError) void maintenance.issuesQuery.refetch();
      }} />}
    </section>}
    <div className="service-task-tools flex flex-wrap items-center gap-2">
      {canReport && <button type="button" className="btn-primary" onClick={reportIssue}>{t("Service.reportAnIssue")}</button>}
      <button type="button" className="auto-row" aria-haspopup="dialog" onClick={() => setTools(true)}>
        <span>{t("Service.serviceTools")}</span><Glyph name="chevron-right" className="sm" />
      </button>
    </div>
    {emptyTelemetry && <p className="service-obd-hint my-4! flex items-center gap-2 text-secondary text-caption [&_.ic]:flex-none">
      <Glyph name="gauge" />{t("Service.telemetrySetup")}
    </p>}
    {tools && <ServiceTools onClose={() => setTools(false)} />}
    {note && <MobileSheet title={t("Service.remark")} sub={remarkDate(note.createdAt)} onClose={() => setNote(undefined)}>
      {note.text && <p className="compose-details">{note.text}</p>}
      {note.fileName && <ServiceMedia name={note.fileName} mime={note.mimeType} url={api.noteFileUrl(note.id)} />}
    </MobileSheet>}
  </>;
}
