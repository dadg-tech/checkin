import { useState } from "react";
import type { CarNote } from "@shared/types";
import { useCarScope } from "../lib/car-scope.ts";
import { todayIso } from "../lib/date.ts";
import { useGarageAccess } from "../lib/garage-access.tsx";
import { isActive } from "../lib/pilot.ts";
import { locale, t } from "../lib/i18n.ts";
import { useLatestTelemetryQuery, useMobileRecordsQuery, useSymptomsQuery } from "../lib/queries.ts";
import { useMobile } from "./context.ts";
import { MobileSheet } from "./MobileSheet.tsx";
import { serviceDay, serviceKm, serviceReading, serviceTime } from "./ServiceData.ts";
import { ServiceMedia, ServiceStatus } from "./ServiceHistory.tsx";
import { ServiceTools } from "./ServiceTools.tsx";
import { Glyph } from "./ui.tsx";

const visitSteps = [t("MaintenanceTab.symptom"), t("MaintenanceTab.estimate"), t("MaintenanceTab.workshop"), t("MaintenanceTab.logService")];
const telemetryNumber = new Intl.NumberFormat(locale, { maximumFractionDigits: 2 });
const issueImportance = {
  low: t("Service.lowPriority"),
  medium: t("Service.mediumPriority"),
  high: t("Service.highPriority"),
};

export function ServiceDiagnostics() {
  const { api } = useCarScope();
  const access = useGarageAccess();
  const { forms, isOnline, isArchived, maintenance, openLastOrder, openServiceBook } = useMobile();
  const [tools, setTools] = useState(false);
  const [note, setNote] = useState<CarNote>();
  const telemetry = useLatestTelemetryQuery();
  const records = useMobileRecordsQuery();
  const issues = maintenance.issuesQuery.data?.items ?? [];
  const symptoms = useSymptomsQuery();
  const activeRequests = maintenance.pilotBoard?.requests.filter(isActive) ?? [];
  const activeService = activeRequests.filter(request => request.kind === "maintenance" || request.kind === "issue");
  const openIssues = issues.filter(issue => issue.status === "open");
  const hasVisit = activeService.length > 0 || openIssues.length > 0 || Boolean(symptoms.data?.items.length)
    || maintenance.maintenanceQuery.data?.items.some(item => item.kind === "service" && (item.status === "overdue" || item.status === "due_soon"));
  const recordedVisit = activeService.length === 0 && maintenance.serviceLogsQuery.data?.items.some(log =>
    log.kind !== "document" && openIssues.some(issue => issue.id === log.issueId));
  const step = recordedVisit || activeService.some(request => request.state === "reported") ? 3
    : activeService.some(request => request.state === "booked") ? 2 : activeService.length > 0 ? 1 : 0;
  const openRequests = () => forms.openMaintenanceSheet({ kind: "pilot" });
  const canRequest = activeService.length > 0 || maintenance.pilotBoard?.partners.some(partner => partner.kind === "service");
  const remarks = records.data?.notes.filter(note => note.kind === "issue") ?? [];
  const reading = telemetry.data;
  const hasSample = reading && (reading.batteryV != null || reading.odometerKm != null || reading.fuelPct != null || !!reading.dtcCodes?.length);
  const canReport = access.canWriteNonFuel && isOnline && !isArchived;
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
    {hasVisit && <section className="auto-section maintenance-visit" aria-labelledby="maintenance-visit-heading">
      <div className="auto-section-title"><h2 id="maintenance-visit-heading">{t("MaintenanceTab.activeVisit")}</h2></div>
      <ol className="maintenance-visit-steps" role="list" aria-label={t("MaintenanceTab.visitSteps")}>
        {visitSteps.map((label, index) => <li key={label} aria-current={index === step ? "step" : undefined}
          data-state={index < step || recordedVisit ? "done" : index === step ? "current" : "pending"}>
          <span className="maintenance-visit-dot" aria-hidden="true" />{label}
          {(index < step || recordedVisit) && <span className="sr-only"> {t("MaintenanceTab.completed")}</span>}
        </li>)}
      </ol>
      <div className="maintenance-actions maintenance-visit-actions">
        <button type="button" className="maintenance-action" onClick={() => forms.serviceControls.onOpenSymptoms()}>{t("MaintenanceTab.symptoms")}</button>
        {canRequest ? <button type="button" className="maintenance-action" onClick={openRequests}>
          {t(activeService.length ? "MaintenanceTab.requests" : "MaintenanceTab.bookService")}
        </button> : openLastOrder && <button type="button" className="maintenance-action" onClick={openLastOrder}>{t("MaintenanceTab.workOrder")}</button>}
        <button type="button" className="maintenance-action" onClick={openServiceBook}>{t("MaintenanceTab.openServiceBook")}</button>
      </div>
    </section>}
    {maintenance.pilotBoard && <button type="button" className="auto-row" onClick={openRequests}>
      <Glyph name="wrench" /><span>{t(maintenance.pilotBoard.partners.length ? "MaintenanceTab.planService" : "MaintenanceTab.myRequests")}</span>
      <Glyph name="chevron-right" className="sm" />
    </button>}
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
