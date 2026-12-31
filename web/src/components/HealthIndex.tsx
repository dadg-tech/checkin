import { t } from "../lib/i18n.ts";
import { useState } from "react";
import { todayIso } from "../lib/date.ts";
import { healthIndex, issuePoints, servicePoints } from "../lib/health-index.ts";
import { healthTone } from "../lib/vehicle-hub.ts";
import { useGarageAccess } from "../lib/garage-access.tsx";
import { Icon } from "../ui/Icon.tsx";
import type { MaintenanceKind } from "@shared/types";
import type { ServiceMapProps } from "./bmw/ServiceMap.tsx";
import { SEVERITY_LABELS } from "./MaintenanceRows.tsx";
import "./HealthIndex.css";

type Props = Pick<ServiceMapProps, "maintenance" | "issues" | "isOffline" | "onOpenIssue" | "onOpenItem"> & {
  onAddItem: (kind: MaintenanceKind) => void;
  onOpenOdometer: () => void;
  onOpenInspections: () => void;
};

export function HealthIndex({
  maintenance, issues, isOffline, onOpenIssue, onOpenItem, onAddItem, onOpenOdometer, onOpenInspections,
}: Props) {
  const { canWriteNonFuel } = useGarageAccess();
  const [expanded, setExpanded] = useState(false);
  if (!maintenance.data || !issues.data) return null;
  const index = healthIndex(maintenance.data, issues.data.items, todayIso());
  if (!index) return null;
  if (isOffline || maintenance.isError || issues.isError) {
    return <p className="ios-group maintenance-empty">{t("HealthIndex.refreshTheRecordsToSeeTheHealthScore")}</p>;
  }
  if ("missing" in index) {
    const plan = index.missing === "schedule";
    return (
      <div className="ios-group maintenance-query-state">
        <span>{plan
          ? t("HealthIndex.setUpAServicePlanToSeeYour")
          : t("HealthIndex.addAnOdometerReadingFromTheLast30")}</span>
        {canWriteNonFuel && (
          <button type="button" className="section-action" onClick={plan ? () => onAddItem("service") : onOpenOdometer}>
            {plan ? t("HealthIndex.addTask") : t("HealthIndex.addReading")}
          </button>
        )}
      </div>
    );
  }
  const tone = healthTone(index.score);
  const label = tone === "good" ? t("HealthIndex.excellent")
    : tone === "warn" ? t("HealthIndex.needsAttention")
      : t("HealthIndex.serviceNeeded");
  const healthClass = index.score >= 90 ? "S" : index.score >= 80 ? "A" : index.score >= 60 ? "B" : "C";
  return (
    <section className="ios-group health-index" data-tone={tone} aria-label={t("HealthIndex.healthScore")}>
      <button type="button" className="ios-row maintenance-row-main health-index-hero" aria-expanded={expanded}
        onClick={() => setExpanded(!expanded)}>
        <span className="health-gauge relative flex flex-col items-center justify-center shrink-0">
          <svg viewBox="0 0 72 72" width="72" height="72" aria-hidden="true">
            <circle cx="36" cy="36" r="33" className="health-gauge-track" />
            {index.score > 0 && (
              <circle cx="36" cy="36" r="33" pathLength="100" className="health-gauge-arc"
                strokeDasharray={`${index.score} 100`} transform="rotate(-90 36 36)" />
            )}
          </svg>
          <span className="health-score">{index.score}<span className="sr-only">{t("HealthIndex.outOf100")}</span></span>
          <span className="health-class">{healthClass}-Class</span>
        </span>
        <span className="maintenance-row-text grid gap-1 min-w-0">
          <span className="sr-only">{t("HealthIndex.healthScore")}</span>
          <span className="health-index-title">{t("HealthIndex.vehicleHealth")}</span>
          <span className="maintenance-meta">{label}</span>
          <span className="health-index-pills flex flex-wrap gap-2">
            <span>{t("HealthIndex.scheduled")} {index.planned}</span>
            <span>{t("HealthIndex.issues")} {index.open}</span>
          </span>
        </span>
        <span className="chevron"><Icon name="next" size={12} weight="bold" /></span>
      </button>
      {expanded && (
        <>
          <div className="health-explanation grid gap-2">
            <strong>{t("HealthIndex.serviceTasks")} {index.planned} &nbsp; {t("HealthIndex.openIssues")} {index.open}</strong>
            <p className="maintenance-meta">{t("HealthIndex.thisScoreIsBasedOnlyOnYourRecords")}</p>
          </div>
          <div className="health-explanation grid gap-2">
            <strong className="tnum">{t("HealthIndex.calculation")} · 100 − {index.total} {index.total > 100 ? "→" : "="} {index.score}</strong>
            <span className="maintenance-meta">{index.factors.length
              ? t("HealthIndex.eachRowShowsTheChangeIfYouResolve")
              : t("HealthIndex.noOverdueOrUpcomingServicePenaltiesAndNo")}</span>
          </div>
          {index.factors.map((factor) => {
            const issue = factor.kind === "issue";
            const record = issue ? factor.issue : factor.item;
            return (
              <button type="button" key={factor.kind + record.id} className="ios-row plain-sep maintenance-row-main"
                onClick={() => issue ? onOpenIssue(factor.issue) : onOpenItem(factor.item)}>
                <span className="maintenance-row-text grid gap-1 min-w-0">
                  <span className="maintenance-row-title">{record.title}</span>
                  <span className="maintenance-meta">{issue
                    ? t("HealthIndex.issueValuePriority", { value: SEVERITY_LABELS[factor.issue.severity] })
                    : factor.item.status === "overdue" ? t("HealthIndex.serviceOverdue") : t("HealthIndex.serviceDueSoon")}</span>
                  <span className="maintenance-meta">{t("HealthIndex.ifResolved")} · {index.score + factor.gain}/100 (+{factor.gain})</span>
                </span>
                <strong className="tnum">−{factor.points}</strong>
                <span className="chevron"><Icon name="next" size={12} weight="bold" /></span>
              </button>
            );
          })}
          <div className="health-explanation grid gap-2">
            <strong>{t("HealthIndex.howTheScoreWorks")}</strong>
            <p className="maintenance-meta">
              {t(
                "HealthIndex.startAt100SubtractOverdueForEachOverdue", { overdue: servicePoints.overdue, due_soon: servicePoints.due_soon, high: issuePoints.high, medium: issuePoints.medium, low: issuePoints.low },
              )}
            </p>
            <p className="maintenance-meta">
              {t(
                "HealthIndex.forTasksLinkedToIssuesOnlyThePenalty",
              )}
            </p>
            <button type="button" className="section-action" onClick={onOpenInspections}>{t("HealthIndex.viewInspections")}</button>
          </div>
        </>
      )}
    </section>
  );
}
