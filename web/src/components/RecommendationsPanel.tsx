import { lazy, Suspense, useState } from "react";
import { useCarScope } from "../lib/car-scope.ts";
import { getErrorMessage } from "../lib/api.ts";
import { useGarageAccess } from "../lib/garage-access.tsx";
import { formatDateRu, formatFullDateRu } from "../lib/date.ts";
import { t } from "../lib/i18n.ts";
import { formatKopecks, formatOdometerKm } from "../lib/money.ts";
import { useRecommendationActionMutation, useRecommendationsQuery } from "../lib/queries.ts";
import type { Recommendation } from "@shared/types";
import "./RecommendationsPanel.css";

const RecommendedWarranty = lazy(() => import("./WarrantyPanel.tsx").then(module => ({ default: module.RecommendedWarranty })));

interface RecommendationsPanelProps {
  plannedIds?: ReadonlySet<number>;
  writable: boolean;
  isOffline?: boolean;
  currency?: string;
  onOpenMaintenance?: (id: number) => void;
  onOpenOdometer?: () => void;
  onOpenTires?: () => void;
  onOpenPassport?: () => void;
}

function policyLabel(rec: Recommendation): string {
  switch (rec.policyKind) {
    case "osago": return t("Recommendations.policy.osago");
    case "kasko": return t("Recommendations.policy.kasko");
    default: return t("Recommendations.policy.other");
  }
}

function recommendationTitle(rec: Recommendation): string {
  switch (rec.kind) {
    case "stale_mileage":
      return t("Recommendations.title.staleMileage");
    case "seasonal":
      return rec.season === "winter" ? t("Recommendations.title.seasonalWinter") : t("Recommendations.title.seasonalSummer");
    case "insurance": {
      const label = policyLabel(rec);
      return rec.company ? label + " · " + rec.company : label;
    }
    default:
      return rec.title;
  }
}

function recommendationReason(rec: Recommendation): string {
  switch (rec.kind) {
    case "overdue":
    case "upcoming": {
      const parts: string[] = [];
      if (rec.dueDate) {
        const days = rec.daysRemaining;
        if (days != null && days < 0) parts.push(t("Recommendations.reason.overdueDate", { date: formatFullDateRu(rec.dueDate), days: Math.abs(days) }));
        else if (days === 0) parts.push(t("Recommendations.reason.overdueToday", { date: formatFullDateRu(rec.dueDate) }));
        else if (days != null) parts.push(t("Recommendations.reason.upcomingDate", { date: formatFullDateRu(rec.dueDate), days }));
        else parts.push(t("Recommendations.reason.date", { date: formatFullDateRu(rec.dueDate) }));
      }
      if (rec.dueOdometerKm != null) {
        const at = formatOdometerKm(rec.dueOdometerKm);
        if (rec.kmRemaining != null && rec.kmRemaining < 0) parts.push(t("Recommendations.reason.odometerOverdue", { at, km: formatOdometerKm(-rec.kmRemaining) }));
        else if (rec.kmRemaining != null) parts.push(t("Recommendations.reason.odometerUpcoming", { at, km: formatOdometerKm(rec.kmRemaining) }));
        else parts.push(t("Recommendations.reason.odometer", { at }));
      }
      if (parts.length === 0 && rec.estimatedDate) parts.push(t("Recommendations.reason.estimated", { date: formatFullDateRu(rec.estimatedDate) }));
      return parts.join(" · ");
    }
    case "stale_mileage":
      return t("Recommendations.reason.staleMileage", {
        date: rec.odometerUpdatedAt ? formatFullDateRu(rec.odometerUpdatedAt) : "—",
        days: rec.daysSinceOdometer ?? 0,
      });
    case "fill_rhythm":
      return t("Recommendations.reason.fillRhythm", {
        median: rec.medianIntervalDays ?? rec.daysSinceOdometer ?? 0,
        days: rec.daysSinceOdometer ?? 0,
      });
    case "seasonal":
      if (rec.windowStart && rec.windowEnd) {
        return t("Recommendations.reason.seasonalWindow", { start: formatDateRu(rec.windowStart), end: formatDateRu(rec.windowEnd) });
      }
      return rec.windowStart ? t("Recommendations.reason.seasonalStart", { start: formatDateRu(rec.windowStart) }) : "";
    case "insurance": {
      const details = policyLabel(rec);
      const parts = [details + (rec.company ? " · " + rec.company : "") + (rec.policyNumber ? " · №" + rec.policyNumber : "")];
      if (rec.endDate) {
        if (rec.daysRemaining === 0) parts.push(t("Recommendations.reason.insuranceToday", { date: formatFullDateRu(rec.endDate) }));
        else if (rec.daysRemaining != null) parts.push(t("Recommendations.reason.insuranceEnds", { date: formatFullDateRu(rec.endDate), days: rec.daysRemaining }));
        else parts.push(t("Recommendations.reason.insuranceDate", { date: formatFullDateRu(rec.endDate) }));
      }
      return parts.join(" — ");
    }
    case "warranty": {
      const parts: string[] = [];
      if (rec.endDate) parts.push(t("Recommendations.reason.warrantyDate", { date: formatFullDateRu(rec.endDate) }));
      if (rec.daysRemaining != null && rec.daysRemaining >= 0) parts.push(t("Recommendations.reason.warrantyDays", { days: rec.daysRemaining }));
      if (rec.endKm != null) parts.push(t("Recommendations.reason.warrantyKm", { km: formatOdometerKm(rec.endKm) }));
      if (rec.kmRemaining != null && rec.kmRemaining >= 0) parts.push(t("Recommendations.reason.warrantyRemaining", { km: formatOdometerKm(rec.kmRemaining) }));
      return parts.join(" · ");
    }
    default:
      return "";
  }
}

function severityLabel(severity: Recommendation["severity"]): string {
  switch (severity) {
    case "urgent": return t("Recommendations.severity.urgent");
    case "warning": return t("Recommendations.severity.warning");
    case "notice": return t("Recommendations.severity.notice");
    default: return t("Recommendations.severity.info");
  }
}

export function RecommendationsPanel({
  writable, isOffline = false, currency, onOpenMaintenance, onOpenOdometer, onOpenTires, onOpenPassport, plannedIds,
}: RecommendationsPanelProps) {
  const scope = useCarScope();
  const { manageCar, readOnly } = useGarageAccess();
  const query = useRecommendationsQuery();
  const action = useRecommendationActionMutation();
  const [openWarranty, setOpenWarranty] = useState<string | null>(null);
  const items = query.data?.items ?? [];
  const reportCurrency = currency ?? scope.currency;
  // done/snooze/dismiss are owner-only server actions; editors only read.
  const canAct = writable && manageCar && !readOnly && !isOffline;

  if (query.isPending) return null;
  if (query.isError) {
    if (isOffline) return null;
    return <section className="recommendations" aria-labelledby="recommendations-heading">
      <h2 id="recommendations-heading" className="section-title">{t("Recommendations.title")}</h2>
      <div role="status" className="recommendations-status grid gap-2">
        <p>{t("Recommendations.unavailable")}</p>
        <p className="recommendations-meta">{getErrorMessage(query.error)}</p>
        <button type="button" className="expenses-control" onClick={() => void query.refetch()}>{t("Recommendations.retry")}</button>
      </div>
    </section>;
  }
  if (items.length === 0) return null;

  function openRecommendation(rec: Recommendation) {
    switch (rec.targetType) {
      case "maintenance":
        if (rec.targetId) onOpenMaintenance?.(rec.targetId);
        return;
      case "odometer":
        onOpenOdometer?.();
        return;
      case "tires":
        onOpenTires?.();
        return;
      case "insurance":
        onOpenPassport?.();
    }
  }

  function recommendationLink(rec: Recommendation): string | null {
    switch (rec.targetType) {
      case "maintenance":
        return rec.targetId ? "?car=" + scope.carId + "&tab=maintenance&item=" + rec.targetId : null;
      case "odometer":
        return "?car=" + scope.carId;
      case "tires":
        return "?car=" + scope.carId + "&action=tires";
      case "insurance":
        return "?car=" + scope.carId + "&action=passport";
      default:
        return null;
    }
  }

  const canOpen = (rec: Recommendation) => {
    if (rec.targetType === "maintenance") return Boolean(rec.targetId && onOpenMaintenance);
    if (rec.targetType === "odometer") return Boolean(onOpenOdometer);
    if (rec.targetType === "tires") return Boolean(onOpenTires);
    return rec.targetType === "insurance" && Boolean(onOpenPassport);
  };

  function openControl(rec: Recommendation, inPlan: boolean) {
    const className = inPlan ? "recommendation-action primary" : "recommendation-action link";
    const label = inPlan ? t("RecommendationsPanel.openTask") : t("Recommendations.open");
    if (rec.targetType === "warranty") {
      if (!rec.targetKey) return null;
      const expanded = openWarranty === rec.key;
      return <button type="button" className={className} aria-expanded={expanded}
        onClick={() => setOpenWarranty(expanded ? null : rec.key)}>{expanded ? t("Warranties.close") : label}</button>;
    }
    const opener = rec.targetType === "tires" ? "seasonal-tires" : undefined;
    if (canOpen(rec)) return <button type="button" className={className} data-route-opener={opener} onClick={event => {
      if (opener) event.currentTarget.focus({ preventScroll: true });
      openRecommendation(rec);
    }}>{label}</button>;
    const link = recommendationLink(rec);
    return link ? <a className={className} data-route-opener={opener} href={link}>{label}</a> : null;
  }

  const planned: Recommendation[] = [];
  const other: Recommendation[] = [];
  for (const rec of items) {
    if (rec.targetType === "maintenance" && rec.targetId != null && plannedIds?.has(rec.targetId)) planned.push(rec);
    else other.push(rec);
  }

  function cards(records: Recommendation[], inPlan = false) {
    return <ul className="recommendations-list grid gap-3">
      {records.map((rec) => <li key={rec.key} className="recommendation-card grid grid-cols-1 wrap-anywhere gap-2" data-severity={rec.severity}>
        <div className="recommendation-card-head flex flex-wrap items-center justify-between gap-2">
          <strong>{recommendationTitle(rec)}</strong>
          <span className="recommendation-severity" data-severity={rec.severity}>{severityLabel(rec.severity)}</span>
        </div>
        {recommendationReason(rec) && <p className="recommendation-reason">{recommendationReason(rec)}</p>}
        {rec.amountKopecks != null && rec.amountKopecks > 0 && <p className="recommendations-meta tnum">{formatKopecks(rec.amountKopecks, { currency: reportCurrency })}</p>}
        <div className="recommendation-actions flex flex-wrap gap-2">
          {inPlan && openControl(rec, true)}
          {canAct && <>
            <button type="button" className={inPlan ? "recommendation-action" : "recommendation-action primary"} disabled={action.isPending}
              onClick={() => action.mutate({ key: rec.key, action: "done" })}>{inPlan ? t("RecommendationsPanel.hideTip") : t("Recommendations.done")}</button>
            <button type="button" className="recommendation-action" disabled={action.isPending}
              onClick={() => action.mutate({ key: rec.key, action: "snooze" })}>{t("Recommendations.snooze")}</button>
            <button type="button" className="recommendation-action" disabled={action.isPending}
              onClick={() => action.mutate({ key: rec.key, action: "dismiss" })}>{t("Recommendations.dismiss")}</button>
          </>}
          {!inPlan && openControl(rec, false)}
        </div>
        {rec.targetType === "warranty" && rec.targetKey && openWarranty === rec.key &&
          <Suspense fallback={<p role="status">{t("Service.loading")}</p>}>
            <RecommendedWarranty id={rec.targetKey} />
          </Suspense>}
      </li>)}
    </ul>;
  }

  return <section className="recommendations" aria-label={t("Recommendations.title")}>
    {action.error && <p className="recommendations-error" role="alert">{getErrorMessage(action.error)}</p>}
    {other.length > 0 && <>
      <h2 className="section-title">{t("Recommendations.title")}</h2>
      <p className="recommendations-meta">{t("Recommendations.subtitle")}</p>
      {cards(other)}
    </>}
    {planned.length > 0 && <details className="plan-recommendations">
      <summary>
        <span>{t("Recommendations.planTips")} <span className="inline-block tnum">· {planned.length}</span>
          <small>{planned.some(rec => rec.kind === "overdue") ? t("Home.serviceOverdue") : t("Home.serviceDueSoon")}</small>
        </span>
      </summary>
      {cards(planned, true)}
      {canAct && <p className="recommendations-meta">{t("RecommendationsPanel.hidingATipKeepsTheTaskInYour")}</p>}
    </details>}
  </section>;
}
