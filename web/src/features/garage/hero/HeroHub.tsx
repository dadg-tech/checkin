import type { CarIssue, MaintenanceItem, ServiceZone } from "@shared/types";
import { t } from "../../../lib/i18n.ts";
import { formatOdometerKm } from "../../../lib/money.ts";
import {
  healthToneLabels, subsystemStatusLabels,
  type VehicleHeroEvent, type VehicleHeroHealth, type VehicleHeroReadModel,
} from "../../../lib/vehicle-hub.ts";
import { ZoneSymbol } from "../../../components/bmw/ZoneSymbol.tsx";
import { Icon } from "../../../ui/Icon.tsx";

export const factorSeverityLabels: Record<CarIssue["severity"], string> = {
  low: t("CarHeroCard.low"),
  medium: t("CarHeroCard.medium"),
  high: t("CarHeroCard.high"),
};

export function HeroHub({
  health, heroModel, nextEvent, healthExpanded, onToggleHealth, grade,
  onOpenOdometer, onOpenIssue, onOpenMaintenanceItem, onOpenSubsystem,
  nextEventMeta, onOpenNextEvent, onOpenServiceBook, onOpenCheatSheet,
}: {
  health: VehicleHeroHealth;
  heroModel: VehicleHeroReadModel;
  nextEvent: VehicleHeroEvent;
  healthExpanded: boolean;
  onToggleHealth: () => void;
  grade: string | undefined;
  onOpenOdometer: () => void;
  onOpenIssue?: (issue: CarIssue) => void;
  onOpenMaintenanceItem?: (item: MaintenanceItem) => void;
  onOpenSubsystem: (zone: ServiceZone) => void;
  nextEventMeta: (event: NonNullable<VehicleHeroEvent>) => string;
  onOpenNextEvent: (event: NonNullable<VehicleHeroEvent>) => void;
  onOpenServiceBook?: (opener?: HTMLElement) => void;
  onOpenCheatSheet?: () => void;
}) {
  return (
    <div className="hero-hub">
          <div className="hero-health" data-kind={health.kind} data-tone={health.kind === "score" ? health.tone : undefined}>
            {health.kind === "score" && (
              <>
                <button type="button" className="hero-health-row" aria-expanded={healthExpanded}
                  onClick={onToggleHealth}>
                  <span className="hero-health-kicker">
                    {t("CarHeroCard.healthScore")}
                    <span className="hero-health-pill">{healthToneLabels[health.tone]}</span>
                  </span>
                  <span className="hero-readiness-grade" data-grade={grade} role="img" aria-label={t("CarHeroCard.gradeGrade", { grade: grade })}>{grade}</span>
                  <strong className="hero-health-score tnum">{health.score}<span>/100</span></strong>
                  <Icon name="next" size={14} weight="bold" />
                </button>
                {healthExpanded && (
                  <div className="hero-health-factors">
                    <p className="hero-health-meta tnum">{t("CarHeroCard.serviceTasks")} {health.planned} {t("CarHeroCard.openIssues")} {health.open}</p>
                    {health.factors.length === 0 ? (
                      <p className="hero-health-meta">{t("CarHeroCard.noIssuesInYourRecords")}</p>
                    ) : health.factors.map((factor) => {
                      const isIssue = factor.kind === "issue";
                      const record = isIssue ? factor.issue : factor.item;
                      return (
                        <button
                          key={factor.kind + record.id}
                          type="button"
                          className="hero-health-factor"
                          onClick={() => {
                            if (factor.kind === "issue") onOpenIssue?.(factor.issue);
                            else onOpenMaintenanceItem?.(factor.item);
                          }}
                        >
                          <span>
                            {record.title}
                            <small>{factor.kind === "issue"
                              ? t("CarHeroCard.issueValuePriority", { value: factorSeverityLabels[factor.issue.severity] })
                              : factor.item.status === "overdue" ? t("CarHeroCard.serviceOverdue") : t("CarHeroCard.serviceSoon")}</small>
                          </span>
                          <strong className="tnum">−{factor.points}</strong>
                          <Icon name="next" size={12} weight="bold" />
                        </button>
                      );
                    })}
                  </div>
                )}
              </>
            )}
            {health.kind === "stale_odometer" && (
              <div className="hero-health-prompt">
                <span>
                  <strong>{t("CarHeroCard.healthScoreUnavailable")}</strong>
                  <small>
                    {t("CarHeroCard.updateTheOdometerTheLastReadingIsOver")}
                    {health.odometerKm !== null ? ` · ${formatOdometerKm(health.odometerKm)}` : ""}
                    {health.ageDays !== null ? t("CarHeroCard.agedaysDAgo", { ageDays: health.ageDays }) : ""}.
                  </small>
                </span>
                <button type="button" className="hero-health-action" onClick={onOpenOdometer}>{t("CarHeroCard.updateMileage")}</button>
              </div>
            )}
            {health.kind === "missing_schedule" && (
              <div className="hero-health-prompt">
                <span>
                  <strong>{t("CarHeroCard.healthScoreUnavailable")}</strong>
                  <small>{t("CarHeroCard.startYourServicePlanByAddingATask")}{health.open > 0 ? t("CarHeroCard.openIssuesOpen", { open: health.open }) : ""}.</small>
                </span>
              </div>
            )}
            {health.kind === "no_data" && (
              <div className="hero-health-prompt">
                <span>
                  <strong>{t("CarHeroCard.healthScore")}</strong>
                  <small>{t("CarHeroCard.noServicePlanOrIssueDataYet")}</small>
                </span>
              </div>
            )}
          </div>
          {nextEvent && (
            <button
              type="button"
              className="hero-next"
              data-event={nextEvent.kind}
              data-status={nextEvent.kind === "maintenance" ? nextEvent.item.status : nextEvent.issue.severity}
              onClick={() => onOpenNextEvent(nextEvent)}
            >
              <span>
                <small>{nextEventMeta(nextEvent)}</small>
                <strong>{nextEvent.kind === "issue" ? nextEvent.issue.title : nextEvent.item.title}</strong>
              </span>
              <Icon name="next" size={14} weight="bold" />
            </button>
          )}
          <div className="hero-subsystems" role="group" aria-label={t("CarHeroCard.carParts")}>
            {heroModel.subsystems.items.map((item) => (
              <button
                key={item.zone}
                type="button"
                className="hero-subsystem"
                data-status={item.status}
                aria-label={`${item.label}: ${subsystemStatusLabels[item.status]}`}
                onClick={() => onOpenSubsystem(item.zone)}
              >
                <span className="hero-subsystem-icon"><ZoneSymbol zone={item.zone} /></span>
                <span className="hero-subsystem-label">{item.label}</span>
                <span className="hero-subsystem-dot" data-status={item.status} aria-hidden="true" />
              </button>
            ))}
          </div>
          <div className="hero-hub-foot">
            <p className="hero-disclaimer">{heroModel.disclaimer}</p>
            {(onOpenServiceBook || onOpenCheatSheet) && (
              <div className="hero-hub-links">
                {onOpenServiceBook && (
                  <button type="button" className="hero-passport-link"
                    aria-label={t("CarHeroCard.openVehicleDetails")}
                    onClick={(event) => onOpenServiceBook(event.currentTarget)}>
                    <Icon name="document" size={16} />
                    <span>{t("CarHeroCard.vehicleDetails")}</span>
                    <Icon name="next" size={12} weight="bold" />
                  </button>
                )}
                {onOpenCheatSheet && (
                  <button type="button" className="hero-passport-link hero-cheat-link"
                    aria-haspopup="dialog" onClick={onOpenCheatSheet}>
                    <Icon name="bookmark" size={16} />
                    <span>{t("CarHeroCard.quickFacts")}</span>
                    <Icon name="next" size={12} weight="bold" />
                  </button>
                )}
              </div>
            )}
          </div>
        </div>
  );
}
