import { t } from "../../../lib/i18n.ts";
import { useGarageAccess } from "../../../lib/garage-access.tsx";
import { isActive } from "../../../lib/pilot.ts";
import { formatDateRu, todayIso } from "../../../lib/date.ts";
import { formatOdometerKm } from "../../../lib/money.ts";
import { useSymptomsQuery } from "../../../lib/queries.ts";
import { Icon } from "../../../ui/Icon.tsx";
import { RecordByline } from "../../../components/RecordByline.tsx";
import { SEVERITY_LABELS } from "../../../components/MaintenanceRows.tsx";
import type { MaintenanceTabProps } from "../../../components/maintenance-tab-types.ts";
import { QueryContent, VISIT_STEPS } from "./MaintenanceTabShared.tsx";

const severityOrder = { high: 0, medium: 1, low: 2 };

export function MaintenanceIssuesView({
  car,
  maintenance,
  issues,
  logs,
  pilotBoard,
  isOffline,
  onOpenIssue,
  onResolve,
  onAddIssue,
  onOpenSymptoms,
  onOpenInspections,
  onOrganize,
  onOpenLastOrder,
  onOpenServiceBook,
}: MaintenanceTabProps) {
  const { canChangeRecord, canWriteNonFuel } = useGarageAccess();
  const writable = canWriteNonFuel && !car?.archivedAt;
  const referenceYear = Number(todayIso().slice(0, 4));
  const items = maintenance.data?.items ?? [];
  const active = pilotBoard?.requests.filter(isActive) ?? [];
  const activeService = active.filter((request) => request.kind === "maintenance" || request.kind === "issue");
  const hasServicePartner = Boolean(pilotBoard?.partners.some((partner) => partner.kind === "service"));
  const overdueItems = items.filter((item) => item.status === "overdue");
  const upcoming = items.filter((item) => item.status === "due_soon");
  const serviceOverdue = overdueItems.filter((item) => item.kind === "service");
  const serviceUpcoming = upcoming.filter((item) => item.kind === "service");
  const openIssues = issues.data?.items.filter((issue) => issue.status === "open")
    .sort((a, b) => severityOrder[a.severity] - severityOrder[b.severity]) ?? [];
  const symptoms = useSymptomsQuery();
  const symptomCount = symptoms.data?.items.length ?? 0;
  const logItems = logs.data?.items ?? [];
  const hasVisit = activeService.length > 0 || openIssues.length > 0 || symptomCount > 0
    || serviceOverdue.length > 0 || serviceUpcoming.length > 0;
  const reportedVisit = activeService.some((request) => request.state === "reported");
  const bookedVisit = activeService.some((request) => request.state === "booked");
  const recordedVisit = activeService.length === 0 && logItems.some((log) =>
    log.kind !== "document" && openIssues.some((issue) => issue.id === log.issueId));
  const visitStep = reportedVisit || recordedVisit ? 3 : bookedVisit ? 2 : activeService.length > 0 ? 1 : 0;

  return (
    <div className="maintenance-view maintenance-issues-view">
      <div className="maintenance-grid">
        <div className="maintenance-col">
          <section className="section-block" aria-labelledby="maintenance-issues-heading">
            <div className="section-head flex items-center justify-between gap-2 flex-wrap">
              <h2 className="section-title" id="maintenance-issues-heading"><Icon name="alert" />{t("MaintenanceTab.openIssues")}</h2>
              {writable && <button type="button" className="section-action" disabled={isOffline} onClick={onAddIssue}>{t("MaintenanceTab.issue")}</button>}
            </div>
            <div className="ios-group">
              <QueryContent query={issues} isOffline={isOffline}>
                {openIssues.length ? openIssues.map((issue) => (
                  <div className="maintenance-row" key={issue.id}>
                    <button type="button" className="ios-row maintenance-row-main" onClick={() => onOpenIssue(issue)}>
                      <span className="maintenance-row-text grid gap-1 min-w-0">
                        <span className="maintenance-row-title">{issue.title}</span>
                        <span className="maintenance-meta">
                          {formatDateRu(issue.reportedDate, referenceYear)}
                          {issue.reportedOdometerKm !== null ? ` · ${formatOdometerKm(issue.reportedOdometerKm)}` : ""}
                        </span>
                        <RecordByline author={issue.createdBy} />
                      </span>
                      <span className="maintenance-badge inline-flex items-center wrap-anywhere" data-level={issue.severity}>{SEVERITY_LABELS[issue.severity]}</span>
                      <span className="chevron"><Icon name="next" size={12} weight="bold" /></span>
                    </button>
                    {writable && !isOffline && canChangeRecord(issue.createdBy) ? (
                      <div className="maintenance-actions maintenance-row-actions">
                        <button type="button" className="maintenance-action" aria-label={t("MaintenanceTab.closeTitle", { title: issue.title })} onClick={() => onResolve(issue)}>{t("MaintenanceTab.close")}</button>
                      </div>
                    ) : null}
                  </div>
                )) : <p className="maintenance-empty">{t("MaintenanceTab.noOpenIssues")}</p>}
              </QueryContent>
            </div>
          </section>
        </div>

        <div className="maintenance-col">
          {hasVisit && (
            <section className="ios-group maintenance-visit" aria-labelledby="maintenance-visit-heading">
              <h2 id="maintenance-visit-heading">{t("MaintenanceTab.activeVisit")}</h2>
              <ol className="maintenance-visit-steps" role="list" aria-label={t("MaintenanceTab.visitSteps")}>
                {VISIT_STEPS.map((step, i) => (
                  <li key={step} aria-current={i === visitStep ? "step" : undefined}
                    data-state={i < visitStep || recordedVisit ? "done" : i === visitStep ? "current" : "pending"}>
                    <span className="maintenance-visit-dot" aria-hidden="true" />
                    {step}
                    {(i < visitStep || recordedVisit) && <span className="sr-only"> {t("MaintenanceTab.completed")}</span>}
                  </li>
                ))}
              </ol>
              <div className="maintenance-actions maintenance-visit-actions">
                <button type="button" className="maintenance-action" onClick={() => onOpenSymptoms()}>{t("MaintenanceTab.symptoms")}</button>
                {pilotBoard && (activeService.length > 0 || hasServicePartner) ? (
                  <button type="button" className="maintenance-action" onClick={onOrganize}>
                    {activeService.length > 0 ? t("MaintenanceTab.requests") : t("MaintenanceTab.bookService")}
                  </button>
                ) : onOpenLastOrder && (
                  <button type="button" className="maintenance-action" onClick={onOpenLastOrder}>{t("MaintenanceTab.workOrder")}</button>
                )}
                <button type="button" className="maintenance-action" onClick={(event) => onOpenServiceBook(event.currentTarget)}>
                  {t("MaintenanceTab.openServiceBook")}
                </button>
              </div>
            </section>
          )}
          <div className="ios-group maintenance-tools">
            <button type="button" className="ios-row maintenance-row-main" onClick={onOpenInspections}>
              <span className="row-glyph"><Icon name="checklist" /></span>
              <span className="maintenance-row-text grid gap-1 min-w-0">
                <span className="maintenance-row-title">{t("MaintenanceTab.inspectionChecklists")}</span>
                <span className="maintenance-meta">{t("MaintenanceTab.seasonalPreparationAndHistory")}</span>
              </span>
              <span className="chevron"><Icon name="next" size={12} weight="bold" /></span>
            </button>
            <button type="button" className="ios-row maintenance-row-main" onClick={() => onOpenSymptoms()}>
              <span className="row-glyph"><Icon name="waveform" /></span>
              <span className="maintenance-row-text grid gap-1 min-w-0">
                <span className="maintenance-row-title">{t("MaintenanceTab.symptomLog")}</span>
                <span className="maintenance-meta">{t("MaintenanceTab.soundsAndNotesForTheWorkshop")}</span>
              </span>
              <span className="chevron"><Icon name="next" size={12} weight="bold" /></span>
            </button>
          </div>

          {pilotBoard ? (
            <div className="ios-group">
              <button type="button" className="ios-row maintenance-row-main" onClick={onOrganize}>
                <span className="row-glyph"><Icon name="service" size={18} /></span>
                <span className="maintenance-row-text grid gap-1 min-w-0">
                  <span className="maintenance-row-title">{pilotBoard.partners.length ? t("MaintenanceTab.planService") : t("MaintenanceTab.myRequests")}</span>
                  <span className="maintenance-meta">{active.some((r) => r.state === "reported") ? t("MaintenanceTab.reviewWorkOrder")
                    : active.length ? t("MaintenanceTab.activeRequestsLength", { length: active.length }) : t("MaintenanceTab.kazanServicesPartsAndCare")}</span>
                </span>
                <span className="chevron"><Icon name="next" size={12} weight="bold" /></span>
              </button>
            </div>
          ) : null}
        </div>
      </div>
    </div>
  );
}
