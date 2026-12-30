import type { CarIssue, MaintenanceItem, ServiceZone } from "@shared/types";
import { t } from "../../../lib/i18n.ts";
import { useGarageAccess } from "../../../lib/garage-access.tsx";
import { formatOdometerKm } from "../../../lib/money.ts";
import {
  healthToneLabels, subsystemStatusLabels,
  type VehicleHeroEvent, type VehicleHeroHealth, type VehicleHeroReadModel,
} from "../../../lib/vehicle-hub.ts";
import { ZoneSymbol } from "../../../components/bmw/ZoneSymbol.tsx";
import { Icon } from "../../../ui/Icon.tsx";

const healthPrompt = "hero-health-prompt flex min-w-0 flex-wrap items-center justify-between gap-x-3 gap-y-2";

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
  onOpenSubsystem: (zone: ServiceZone, opener: HTMLButtonElement, keyboard: boolean) => void;
  nextEventMeta: (event: NonNullable<VehicleHeroEvent>) => string;
  onOpenNextEvent: (event: NonNullable<VehicleHeroEvent>) => void;
  onOpenServiceBook?: (opener?: HTMLElement) => void;
  onOpenCheatSheet?: () => void;
}) {
  const { canWriteNonFuel } = useGarageAccess();
  return (
    <div className="hero-hub col-span-full mt-2 grid min-w-0 gap-3 px-4 py-3">
          <div className="hero-health grid min-w-0 gap-2" data-kind={health.kind} data-tone={health.kind === "score" ? health.tone : undefined}>
            {health.kind === "score" && (
              <>
                <button type="button" className="hero-health-row flex min-h-tap min-w-0 items-center gap-3 text-left" aria-expanded={healthExpanded}
                  onClick={onToggleHealth}>
                  <span className="hero-health-kicker flex min-w-0 flex-1 flex-wrap items-center gap-[6px] wrap-anywhere">
                    {t("CarHeroCard.healthScore")}
                    <span className="hero-health-pill inline-flex items-center rounded-control px-2 py-[2px]">{healthToneLabels[health.tone]}</span>
                  </span>
                  <span className="hero-readiness-grade grid min-h-[23px] min-w-[26px] flex-none place-items-center rounded-control italic" data-grade={grade} role="img" aria-label={t("CarHeroCard.gradeGrade", { grade: grade })}>{grade}</span>
                  <strong className="hero-health-score tnum flex-none">{health.score}<span className="ml-[2px] text-secondary">/100</span></strong>
                  <Icon name="next" size={14} weight="bold" />
                </button>
                {healthExpanded && (
                  <div className="hero-health-factors grid min-w-0 gap-0">
                    <p className="hero-health-meta tnum m-0 pt-2 wrap-anywhere">{t("CarHeroCard.serviceTasks")} {health.planned} {t("CarHeroCard.openIssues")} {health.open}</p>
                    {health.factors.length === 0 ? (
                      <p className="hero-health-meta m-0 pt-2 wrap-anywhere">{t("CarHeroCard.noIssuesInYourRecords")}</p>
                    ) : health.factors.map((factor) => {
                      const isIssue = factor.kind === "issue";
                      const record = isIssue ? factor.issue : factor.item;
                      return (
                        <button
                          key={factor.kind + record.id}
                          type="button"
                          className="hero-health-factor flex min-h-tap w-full min-w-0 items-center gap-2 text-left"
                          onClick={() => {
                            if (factor.kind === "issue") onOpenIssue?.(factor.issue);
                            else onOpenMaintenanceItem?.(factor.item);
                          }}
                        >
                          <span className="grid min-w-0 flex-1 gap-[2px] wrap-anywhere">
                            {record.title}
                            <small>{factor.kind === "issue"
                              ? t("CarHeroCard.issueValuePriority", { value: factorSeverityLabels[factor.issue.severity] })
                              : factor.item.status === "overdue" ? t("CarHeroCard.serviceOverdue") : t("CarHeroCard.serviceSoon")}</small>
                          </span>
                          <strong className="tnum flex-none">−{factor.points}</strong>
                          <Icon name="next" size={12} weight="bold" />
                        </button>
                      );
                    })}
                  </div>
                )}
              </>
            )}
            {health.kind === "stale_odometer" && (
              <div className={healthPrompt}>
                <span className="grid min-w-0 flex-[1_1_180px] gap-[2px] wrap-anywhere">
                  <strong>{t("CarHeroCard.healthScoreUnavailable")}</strong>
                  <small>
                    {t("CarHeroCard.updateTheOdometerTheLastReadingIsOver")}
                    {health.odometerKm !== null ? ` · ${formatOdometerKm(health.odometerKm)}` : ""}
                    {health.ageDays !== null ? t("CarHeroCard.agedaysDAgo", { ageDays: health.ageDays }) : ""}.
                  </small>
                </span>
                <button type="button" className="hero-health-action min-h-tap max-w-full flex-none wrap-anywhere" onClick={onOpenOdometer}>
                  {canWriteNonFuel ? t("CarHeroCard.updateMileage") : t("CarHeroCard.mileageHistory")}
                </button>
              </div>
            )}
            {health.kind === "missing_schedule" && (
              <div className={healthPrompt}>
                <span className="grid min-w-0 flex-[1_1_180px] gap-[2px] wrap-anywhere">
                  <strong>{t("CarHeroCard.healthScoreUnavailable")}</strong>
                  <small>{t("CarHeroCard.startYourServicePlanByAddingATask")}{health.open > 0 ? t("CarHeroCard.openIssuesOpen", { open: health.open }) : ""}.</small>
                </span>
              </div>
            )}
            {health.kind === "no_data" && (
              <div className={healthPrompt}>
                <span className="grid min-w-0 flex-[1_1_180px] gap-[2px] wrap-anywhere">
                  <strong>{t("CarHeroCard.healthScore")}</strong>
                  <small>{t("CarHeroCard.noServicePlanOrIssueDataYet")}</small>
                </span>
              </div>
            )}
          </div>
          {nextEvent && (
            <button
              type="button"
              className="hero-next flex min-h-tap w-full min-w-0 items-center gap-2 px-3 py-2 text-left"
              data-event={nextEvent.kind}
              data-status={nextEvent.kind === "maintenance" ? nextEvent.item.status : nextEvent.issue.severity}
              onClick={() => onOpenNextEvent(nextEvent)}
            >
              <span className="grid min-w-0 flex-1 gap-[2px] wrap-anywhere">
                <small>{nextEventMeta(nextEvent)}</small>
                <strong>{nextEvent.kind === "issue" ? nextEvent.issue.title : nextEvent.item.title}</strong>
              </span>
              <Icon name="next" size={14} weight="bold" />
            </button>
          )}
          <div className="hero-subsystems grid min-w-0 grid-cols-4 gap-1" role="group" aria-label={t("CarHeroCard.carParts")}>
            {heroModel.subsystems.items.map((item) => (
              <button
                key={item.zone}
                type="button"
                className="hero-subsystem relative grid min-h-[62px] min-w-0 content-start justify-items-center gap-1 px-1 pt-2 pb-[6px] text-center"
                data-status={item.status}
                aria-label={`${item.label}: ${subsystemStatusLabels[item.status]}`}
                onClick={event => onOpenSubsystem(item.zone, event.currentTarget, event.detail === 0)}
              >
                <span className="hero-subsystem-icon grid place-items-center text-secondary"><ZoneSymbol zone={item.zone} /></span>
                <span className="hero-subsystem-label min-w-0 max-w-full wrap-anywhere">{item.label}</span>
                <span className="hero-subsystem-dot absolute top-1 right-1 grid size-[14px] place-items-center justify-self-center rounded-full"
                  data-status={item.status} aria-hidden="true" title={subsystemStatusLabels[item.status]}>
                  {item.status !== "no_data" && <Icon name={item.status === "urgent" ? "alert" : item.status === "soon" ? "clock" : "check"} size={14} />}
                </span>
              </button>
            ))}
          </div>
          <div className="hero-hub-foot flex min-w-0 flex-wrap items-center justify-between gap-x-3 gap-y-1">
            <p className="hero-disclaimer m-0 min-w-0 flex-[1_1_180px] wrap-anywhere">{heroModel.disclaimer}</p>
            {(onOpenServiceBook || onOpenCheatSheet) && (
              <div className="hero-hub-links inline-flex max-w-full flex-initial flex-wrap items-center gap-x-3 gap-y-1">
                {onOpenServiceBook && (
                  <button type="button" className="hero-passport-link inline-flex min-h-tap flex-none items-center gap-[5px]"
                    aria-label={t("CarHeroCard.openVehicleDetails")}
                    onClick={(event) => onOpenServiceBook(event.currentTarget)}>
                    <Icon name="document" size={16} />
                    <span>{t("CarHeroCard.vehicleDetails")}</span>
                    <Icon name="next" size={12} weight="bold" />
                  </button>
                )}
                {onOpenCheatSheet && (
                  <button type="button" className="hero-passport-link hero-cheat-link inline-flex min-h-tap flex-none items-center gap-[5px]"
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
