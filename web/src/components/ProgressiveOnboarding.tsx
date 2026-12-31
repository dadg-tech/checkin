import { ReadingInput } from "./ReadingInput.tsx";
import { regional } from "../lib/regional.ts";
import { distanceLabel } from "../lib/money.ts";
import { t } from "../lib/i18n.ts";
import { useEffect, useId, useRef, useState, type FormEvent } from "react";
import type { CarResponse } from "@shared/types";
import { getErrorMessage } from "../lib/api.ts";
import { formatDateRu, isValidIsoDate, todayIso } from "../lib/date.ts";
import { useGarageAccess } from "../lib/garage-access.tsx";
import { useCarScope } from "../lib/car-scope.ts";
import { useOfflineQueue } from "../lib/offline-queue-context.tsx";
import { useModuleFeatures } from "../lib/module-features.ts";
import { buildBotDeepLink } from "../lib/garage-link.ts";
import { nextMaintenanceDate } from "../lib/maintenance-format.ts";
import { formatOdometerKm, parseOdometerKm } from "../lib/money.ts";
import {
  saveMaintenanceSetup,
  type ActivationChecklistModel,
  type ActivationGoal,
  type ActivationGoalOption,
  type ActivationGoalState,
  type ChecklistAction,
  type MaintenanceSetupSubmission,
  type PendingServiceHistory,
} from "../lib/onboarding.ts";
import { useCreateMaintenanceItemMutation, useCreateRepairMutation } from "../lib/queries.ts";
import { isTelegramMiniApp } from "../lib/telegram.ts";
import { Icon, TelegramIcon } from "../ui/Icon.tsx";
import { TelegramLink } from "./TelegramLink.tsx";
import "./ProgressiveOnboarding.css";

export interface GoalActivationProps {
  options: readonly ActivationGoalOption[];
  state: ActivationGoalState;
  selected: ActivationGoalOption | null;
  isOnline: boolean;
  compact?: boolean;
  offlineHintShown?: boolean;
  onSelectGoal: (goal: ActivationGoal) => void;
  onSkipGoal: () => void;
  onResumeGoal: () => void;
  onToggleUnknownHistory: (unknownHistory: boolean) => void;
  onAction: (action: ChecklistAction) => void;
}

export function ActivationGoalPanel({
  options,
  state,
  selected: savedGoal,
  isOnline,
  compact = false,
  offlineHintShown = false,
  onSelectGoal,
  onSkipGoal,
  onResumeGoal,
  onToggleUnknownHistory,
  onAction,
}: GoalActivationProps) {
  const [choosing, setChoosing] = useState(false);
  const selected = choosing ? undefined : savedGoal;
  const headingId = useId();
  const unknownId = useId();
  if (options.length === 0) return null;

  if (state.skipped && !selected) {
    return (
      <div className={compact ? "goal-activation-resume compact" : "goal-activation-resume"}>
        <button type="button" className="onboarding-secondary-btn" onClick={onResumeGoal}>
          <Icon name="checklist" size={16} />
          <span>{t("onboarding.goalResume")}</span>
        </button>
      </div>
    );
  }

  const showOfflineHint = !offlineHintShown && (selected
    ? selected.primaryAction.offlineDisabled || selected.secondaryActions.some((item) => item.offlineDisabled)
    : !isOnline);

  return (
    <section
      className={compact ? "goal-activation compact" : "goal-activation"}
      aria-labelledby={headingId}
      data-goal={selected?.id ?? "picker"}
    >
      {selected ? (
        <>
          <div className="goal-activation-head flex flex-wrap items-center justify-between gap-2">
            <div className="goal-activation-selected-title flex items-center gap-2 min-w-0">
              <span className="goal-activation-icon flex-none grid place-items-center" aria-hidden="true">
                <Icon name={selected.icon} size={18} />
              </span>
              <h3 id={headingId}>{selected.title}</h3>
            </div>
            <div className="goal-activation-head-actions flex items-center gap-1">
              <button type="button" className="onboarding-dismiss-btn" onClick={() => setChoosing(true)}>
                {t("onboarding.goalChange")}
              </button>
              <button type="button" className="onboarding-dismiss-btn" onClick={onSkipGoal}>
                {t("onboarding.goalSkip")}
              </button>
            </div>
          </div>
          <p className="onboarding-card-sub">{selected.unknownHistoryHint ?? selected.description}</p>
          {selected.id === "service" && <label className="goal-unknown-toggle flex items-center gap-2 min-h-tap" htmlFor={unknownId}>
            <input
              id={unknownId}
              type="checkbox"
              checked={state.unknownHistory}
              onChange={(event) => onToggleUnknownHistory(event.target.checked)}
            />
            <span>{t("onboarding.goalUnknownHistory")}</span>
          </label>}
          <div className="onboarding-card-actions flex flex-wrap gap-2">
            <button
              type="button"
              className="onboarding-primary-btn"
              disabled={selected.primaryAction.offlineDisabled}
              onClick={() => onAction(selected.primaryAction.action)}
            >
              {selected.primaryAction.label}
            </button>
            {selected.secondaryActions.map((item) => (
              <button
                key={item.action}
                type="button"
                className="onboarding-secondary-btn"
                disabled={item.offlineDisabled}
                onClick={() => onAction(item.action)}
              >
                {item.label}
              </button>
            ))}
          </div>
          {showOfflineHint && (
            <p className="onboarding-card-sub" role="status">
              {t("onboarding.goalOfflineHint")}
            </p>
          )}
        </>
      ) : (
        <>
          <div className="goal-activation-head flex flex-wrap items-center justify-between gap-2">
            <h3 id={headingId}>{t("onboarding.goalPromptTitle")}</h3>
            {choosing ? (
              <button type="button" className="onboarding-dismiss-btn" onClick={() => setChoosing(false)}>
                {t("R5Account.cancelGoalChange")}
              </button>
            ) : (
              <button type="button" className="onboarding-dismiss-btn" onClick={onSkipGoal}>
                {t("onboarding.goalSkip")}
              </button>
            )}
          </div>
          <p className="onboarding-card-sub">{t("onboarding.goalPromptSub")}</p>
          <div className="goal-activation-grid grid gap-2" role="group" aria-label={t("onboarding.goalPromptTitle")}>
            {options.map((option) => (
              <button
                key={option.id}
                type="button"
                className="goal-activation-choice flex items-center gap-2 min-h-tap wrap-anywhere"
                data-activation-goal={option.id}
                onClick={() => {
                  onSelectGoal(option.id);
                  setChoosing(false);
                }}
              >
                <span className="goal-activation-icon flex-none grid place-items-center" aria-hidden="true">
                  <Icon name={option.icon} size={18} />
                </span>
                <span className="goal-activation-choice-copy min-w-0 grid">
                  <strong>{option.title}</strong>
                  <small>{option.description}</small>
                </span>
                <Icon name="next" size={14} />
              </button>
            ))}
          </div>
          {showOfflineHint && (
            <p className="onboarding-card-sub" role="status">
              {t("onboarding.goalOfflineHint")}
            </p>
          )}
        </>
      )}
    </section>
  );
}

interface ActivationChecklistProps {
  carId: number;
  checklist: ActivationChecklistModel;
  showTourPrompt: boolean;
  botUsername?: string;
  goalActivation?: Omit<GoalActivationProps, "onAction" | "compact">;
  onAction: (action: ChecklistAction) => void;
  onDismissChecklist: () => void;
  onOpenTour: () => void;
  onDismissTour: () => void;
}

export function ActivationChecklist({
  carId,
  checklist,
  showTourPrompt,
  botUsername,
  goalActivation,
  onAction,
  onDismissChecklist,
  onOpenTour,
  onDismissTour,
}: ActivationChecklistProps) {
  const checklistHeadingId = useId();
  const tourHeadingId = useId();
  const { currency } = useCarScope();
  const { isOnline } = useOfflineQueue();
  const botReceiptUrl = isOnline && currency === "RUB" && !isTelegramMiniApp()
    ? buildBotDeepLink(botUsername, "receipt", carId) : null;

  const showChecklist = !showTourPrompt && checklist.visible;
  if (!showTourPrompt && !showChecklist) return null;

  return (
    <div className="onboarding-stack grid gap-3 min-w-0">
      {showTourPrompt && (
        <section className="onboarding-card onboarding-tour-banner" aria-labelledby={tourHeadingId}>
          <div className="onboarding-card-head flex items-start justify-between gap-2">
            <h2 id={tourHeadingId} className="onboarding-card-title">{t("ProgressiveOnboarding.updatedInterface")}</h2>
          </div>
          <p className="onboarding-card-sub">
            {t("ProgressiveOnboarding.enterReceiptsFasterSetUpMaintenanceInPlace")}
          </p>
          <div className="onboarding-card-actions flex flex-wrap gap-2">
            <button type="button" className="onboarding-primary-btn" onClick={onOpenTour}>
              {t("ProgressiveOnboarding.view")}
            </button>
            <button type="button" className="onboarding-secondary-btn" onClick={onDismissTour}>
              {t("ProgressiveOnboarding.hide")}
            </button>
          </div>
        </section>
      )}

      {showChecklist && checklist.role === "guest" && (
        <section className="onboarding-card onboarding-guest-card" aria-labelledby={checklistHeadingId}>
          <div className="onboarding-card-head flex items-start justify-between gap-2">
            <h2 id={checklistHeadingId} className="onboarding-card-title">{checklist.title}</h2>
            <button type="button" className="onboarding-dismiss-btn" onClick={onDismissChecklist}>
              {t("ProgressiveOnboarding.hide")}
            </button>
          </div>
          <p className="onboarding-card-sub">{checklist.subtitle}</p>
          <div className="onboarding-card-actions flex flex-wrap gap-2">
            <button
              type="button"
              className="onboarding-secondary-btn"
              onClick={() => onAction("refresh_access")}
            >
              {t("ProgressiveOnboarding.checkAccess")}
            </button>
          </div>
        </section>
      )}

      {showChecklist && checklist.role === "owner" && (() => {
        const nextIndex = checklist.items.findIndex((item) => !item.done);
        const nextItem = nextIndex >= 0 ? checklist.items[nextIndex] : null;
        const firstExpense = nextItem?.id === "first_expense";
        const nextAction = firstExpense ? "expense" : nextItem?.action;
        const nextOffline = !isOnline && (nextAction === "setup" || nextAction === "receipt" || nextAction === "maintenance_plan");
        const stepIcon = nextItem?.action === "setup" ? "car" : nextItem?.action === "maintenance_plan" ? "calendar" : "edit";
        return (
          <section className="onboarding-card onboarding-checklist onboarding-setup-card" aria-labelledby={checklistHeadingId}>
            <div className="onboarding-card-head flex items-start justify-between gap-2">
              <div className="onboarding-card-title-row flex flex-wrap items-center gap-2 min-w-0">
                <h2 id={checklistHeadingId} className="onboarding-card-title">
                  {t("ProgressiveOnboarding.letsSetUpYourCar")}
                </h2>
                <span className="onboarding-progress-badge tnum">
                  {checklist.completedCount} {t("ProgressiveOnboarding.of")} {checklist.totalCount}
                </span>
              </div>
              <button type="button" className="onboarding-dismiss-btn" onClick={onDismissChecklist}>
                {t("ProgressiveOnboarding.hide")}
              </button>
            </div>
            {nextItem && nextAction && (
              <button
                type="button"
                className="onboarding-next-step flex items-center justify-between gap-2 min-h-tap wrap-anywhere"
                disabled={nextOffline}
                onClick={() => onAction(nextAction)}
              >
                <span className="onboarding-next-step-main flex items-start gap-3 min-w-0">
                  <span className="onboarding-next-step-icon flex-none grid place-items-center min-h-tap" aria-hidden="true">
                    <Icon name={stepIcon} size={20} />
                  </span>
                  <span className="onboarding-next-step-copy grid min-w-0">
                    <strong>{nextItem.title}</strong>
                    <small>{firstExpense ? t("OnboardingSheet.firstExpenseHint") : nextItem.description}</small>
                  </span>
                </span>
                <span className="onboarding-next-step-arrow"><Icon name="next" size={18} /></span>
              </button>
            )}
            {nextOffline && <p className="onboarding-card-sub" role="status">{t("onboarding.goalOfflineHint")}</p>}
            <ul className="onboarding-step-summary grid gap-1.5">
              {checklist.items.map((item, index) => (
                <li
                  key={item.id}
                  data-done={item.done || undefined}
                  data-current={index === nextIndex || undefined}
                >
                  <span className="onboarding-step-mark" aria-hidden="true">
                    {item.done && <Icon name="check" size={12} />}
                  </span>
                  <span>{item.title}</span>
                </li>
              ))}
            </ul>
            {goalActivation && (
              <ActivationGoalPanel {...goalActivation} onAction={onAction} offlineHintShown={nextOffline} />
            )}
            {botReceiptUrl && (
              <TelegramLink href={botReceiptUrl} className="onboarding-bot-link inline-flex items-center gap-2 min-h-tap">
                <TelegramIcon />
                <span>{t("ProgressiveOnboarding.quickEntryViaTelegramBot")}</span>
                <Icon name="next" size={14} />
              </TelegramLink>
            )}
          </section>
        );
      })()}

      {showChecklist && checklist.role === "editor" && (
        <section className="onboarding-card onboarding-checklist" aria-labelledby={checklistHeadingId}>
          <div className="onboarding-card-head flex items-start justify-between gap-2">
            <div className="onboarding-card-title-row flex flex-wrap items-center gap-2 min-w-0">
              <h2 id={checklistHeadingId} className="onboarding-card-title">{checklist.title}</h2>
              <span className="onboarding-progress-badge tnum">
                {checklist.completedCount} {t("ProgressiveOnboarding.of")} {checklist.totalCount}
              </span>
            </div>
            <button type="button" className="onboarding-dismiss-btn" onClick={onDismissChecklist}>
              {t("ProgressiveOnboarding.hide")}
            </button>
          </div>
          <p className="onboarding-card-sub">{checklist.subtitle}</p>
          <ul className="onboarding-steps">
            {checklist.items.map((item) => (
              <li key={item.id} className="onboarding-step-item" data-done={item.done || undefined}>
                {item.done ? (
                  <div className="onboarding-step-row">
                    <span className="onboarding-step-mark done" aria-hidden="true">
                      <Icon name="check" size={14} />
                    </span>
                    <span className="onboarding-step-text min-w-0 grid">
                      <strong>{item.title}</strong>
                      <small>{item.description}</small>
                    </span>
                  </div>
                ) : (
                  <button
                    type="button"
                    className="onboarding-step-row onboarding-step-btn"
                    onClick={() => onAction(item.action)}
                  >
                    <span className="onboarding-step-mark" aria-hidden="true" />
                    <span className="onboarding-step-text min-w-0 grid">
                      <strong>{item.title}</strong>
                      <small>{item.description}</small>
                    </span>
                    <span className="onboarding-step-cta inline-flex items-center justify-end">
                      {item.actionLabel}
                      <Icon name="next" size={14} />
                    </span>
                  </button>
                )}
              </li>
            ))}
          </ul>
          {goalActivation && (
            <ActivationGoalPanel {...goalActivation} onAction={onAction} />
          )}
          {botReceiptUrl && (
            <TelegramLink href={botReceiptUrl} className="onboarding-bot-link inline-flex items-center gap-2 min-h-tap">
              <TelegramIcon />
              <span>{t("ProgressiveOnboarding.quickEntryViaTelegramBot")}</span>
              <Icon name="next" size={14} />
            </TelegramLink>
          )}
        </section>
      )}
    </div>
  );
}

interface MaintenanceQuickSetupCardProps {
  car: CarResponse;
  allowSetup: boolean;
  autoOpen?: boolean;
  defaultUnknownHistory?: boolean;
  onOpenLastOrder?: () => void;
  onSaved: (message: string) => void;
}

type PlanErrorField = "lastDate" | "mileage" | "nextDue" | "months" | "distance";

function loadPendingServiceHistory(key: string): PendingServiceHistory | null {
  try {
    const value = JSON.parse(localStorage.getItem(key) ?? "null") as Partial<PendingServiceHistory> | null;
    if (value && typeof value.maintenanceItemId === "number" && value.maintenanceItemId > 0 &&
      typeof value.title === "string" && typeof value.idempotencyKey === "string" &&
      typeof value.doneDate === "string" && isValidIsoDate(value.doneDate) &&
      (value.odometerKm === null || typeof value.odometerKm === "number")) return value as PendingServiceHistory;
  } catch {
    // Setup can still be used when local storage is blocked.
  }
  return null;
}

export function MaintenanceQuickSetupCard({
  car,
  allowSetup,
  autoOpen = false,
  defaultUnknownHistory = false,
  onOpenLastOrder,
  onSaved,
}: MaintenanceQuickSetupCardProps) {
  const { manageCar } = useGarageAccess();
  const { userId } = useCarScope();
  const { isOnline } = useOfflineQueue();
  const historyKey = `checkin:service-setup-history:${userId}:${car.id}`;
  const [pendingHistory, setPendingHistory] = useState(() => loadPendingServiceHistory(historyKey));
  const [expanded, setExpanded] = useState(autoOpen);
  const [unknownLast, setUnknownLast] = useState(defaultUnknownHistory);
  const [lastDate, setLastDate] = useState("");
  const [mileage, setMileage] = useState("");
  const [nextDue, setNextDue] = useState("");
  const [months, setMonths] = useState("12");
  const [distance, setDistance] = useState("10000");
  const [error, setError] = useState<{ field: PlanErrorField; message: string }>();
  const [submitError, setSubmitError] = useState<string | null>(null);
  const cardRef = useRef<HTMLDivElement>(null);
  const baseId = useId();

  const createMaintenance = useCreateMaintenanceItemMutation();
  const createRepair = useCreateRepairMutation();
  const [busy, setBusy] = useState(false);
  const submitting = useRef(false);

  useEffect(() => {
    if (defaultUnknownHistory) setUnknownLast(true);
  }, [defaultUnknownHistory]);

  useEffect(() => {
    if (!autoOpen) return;
    setExpanded(true);
    cardRef.current?.scrollIntoView({ block: "nearest" });
  }, [autoOpen]);

  const today = todayIso();
  const lastKm = parseOdometerKm(mileage);
  const intervalMonths = /^\d+$/.test(months.trim()) ? Number(months.trim()) : 0;
  const validMonths = intervalMonths >= 1 && intervalMonths <= 120;
  const rawDistance = distance.trim();
  const parsedDistance = parseOdometerKm(rawDistance);
  const invalidDistance = Boolean(!unknownLast && lastKm && rawDistance &&
    (!parsedDistance || parsedDistance < 100 || parsedDistance > 500_000));
  const intervalKm = !unknownLast && lastKm ? parsedDistance : null;
  const dueDate = !unknownLast
    ? (validMonths && isValidIsoDate(lastDate) ? nextMaintenanceDate(lastDate, intervalMonths) : "")
    : nextDue;
  const dueKm = !unknownLast && lastKm && intervalKm ? lastKm + intervalKm : null;
  const excessiveMileage = dueKm !== null && dueKm > 9_999_999;
  const overdue = Boolean((dueDate && dueDate < today) || (dueKm !== null && car.odometerKm > 0 && dueKm < car.odometerKm));
  const canImportOrder = isOnline && manageCar && !car.archivedAt && Boolean(onOpenLastOrder);

  function rememberHistory(entry: PendingServiceHistory | null) {
    setPendingHistory(entry);
    try {
      if (entry) localStorage.setItem(historyKey, JSON.stringify(entry));
      else localStorage.removeItem(historyKey);
    } catch {
      // Keep the in-memory retry available.
    }
  }

  async function submit(submission: MaintenanceSetupSubmission) {
    if (submitting.current || !isOnline) return;
    submitting.current = true;
    setBusy(true);
    setSubmitError(null);
    try {
      await saveMaintenanceSetup(submission, createRepair.mutateAsync, rememberHistory);
      onSaved(t("ProgressiveOnboarding.serviceCalendarReady"));
    } catch (err) {
      setSubmitError(getErrorMessage(err));
    } finally {
      submitting.current = false;
      setBusy(false);
    }
  }

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (submitting.current || !isOnline || pendingHistory || !allowSetup) return;
    setError(undefined);
    setSubmitError(null);

    if (!unknownLast) {
      if (!isValidIsoDate(lastDate) || lastDate > today) {
        setError({ field: "lastDate", message: t("ProgressiveOnboarding.lastServiceCannotBeInTheFuture") });
        return;
      }
      if (mileage.trim() && !lastKm) {
        setError({ field: "mileage", message: t("ProgressiveOnboarding.checkServiceMileageOrLeaveBlank") });
        return;
      }
      if (lastKm && car.odometerKm > 0 && lastKm > car.odometerKm) {
        setError({
          field: "mileage",
          message: t("ProgressiveOnboarding.serviceMileageExceedsTheCurrentReadingFormatOdometerKm", { formatOdometerKm: formatOdometerKm(car.odometerKm) }),
        });
        return;
      }
    } else if (!isValidIsoDate(nextDue)) {
      setError({ field: "nextDue", message: t("ProgressiveOnboarding.chooseTheNextServiceDate") });
      return;
    }

    if (!validMonths) {
      setError({ field: "months", message: t("ProgressiveOnboarding.enter1To120Months") });
      return;
    }
    if (invalidDistance) {
      setError({ field: "distance", message: t("ProgressiveOnboarding.enter100To500000KmOrLeave") });
      return;
    }
    if (excessiveMileage) {
      setError({ field: "distance", message: t("ProgressiveOnboarding.nextServiceMileageExceeds9999999Km") });
      return;
    }
    if (!dueDate || !isValidIsoDate(dueDate)) {
      setError({ field: unknownLast ? "nextDue" : "lastDate", message: t("ProgressiveOnboarding.couldNotCalculateTheNextServiceDate") });
      return;
    }

    const title = t("ProgressiveOnboarding.scheduledService");
    await submit({
      createSchedule: () => createMaintenance.mutateAsync({
        kind: "service",
        title,
        intervalMonths,
        intervalKm: intervalKm ?? null,
        lastDoneDate: !unknownLast ? lastDate : null,
        lastDoneOdometerKm: !unknownLast ? (lastKm ?? null) : null,
        dueDate,
        dueOdometerKm: dueKm,
      }),
      previousService: unknownLast ? null : { title, doneDate: lastDate, odometerKm: lastKm ?? null },
    });
  }

  if (pendingHistory) return (
    <div className="maintenance-quick-setup grid gap-2">
      <p className="onboarding-card-sub" role="status">{t("ProgressiveOnboarding.serviceScheduleSavedHistoryPending")}</p>
      {submitError && <p className="sheet-error-box" role="alert">{submitError}</p>}
      {!isOnline && <p className="onboarding-card-sub">{t("onboarding.goalOfflineHint")}</p>}
      <button type="button" className="onboarding-primary-btn" disabled={busy || !isOnline}
        onClick={() => void submit({ history: pendingHistory })}>
        {busy ? t("ProgressiveOnboarding.saving") : t("ProgressiveOnboarding.retryServiceHistory")}
      </button>
    </div>
  );

  if (!allowSetup && !busy) return null;

  return (
    <div ref={cardRef} className="maintenance-quick-setup">
      {!expanded ? (
        <div className="maintenance-quick-intro">
          <div className="maintenance-quick-head flex items-start gap-3">
            <span className="row-glyph"><Icon name="calendar" /></span>
            <div className="maintenance-quick-copy grid min-w-0">
              <strong>{t("ProgressiveOnboarding.setUpServiceCalendar")}</strong>
              <span>{t("ProgressiveOnboarding.enterTheLastOrNextServiceDateFor")}</span>
            </div>
          </div>
          <div className="onboarding-card-actions flex flex-wrap gap-2">
            <button
              type="button"
              className="onboarding-primary-btn"
              onClick={() => setExpanded(true)}
            >
              {t("ProgressiveOnboarding.setUpServicePlan")}
            </button>
            {canImportOrder && onOpenLastOrder && (
              <button
                type="button"
                className="onboarding-secondary-btn"
                onClick={onOpenLastOrder}
              >
                {t("ProgressiveOnboarding.uploadWorkOrder")}
              </button>
            )}
          </div>
        </div>
      ) : (
        <form
          className="maintenance-quick-form"
          noValidate
          onSubmit={(event) => void handleSubmit(event)}
          onInput={() => {
            setError(undefined);
            setSubmitError(null);
          }}
        >
          <div className="maintenance-quick-form-head flex items-center justify-between gap-2">
            <strong>{t("ProgressiveOnboarding.serviceCalendar")}</strong>
            <button
              type="button"
              className="onboarding-dismiss-btn"
              disabled={busy}
              onClick={() => setExpanded(false)}
            >
              {t("ProgressiveOnboarding.collapse")}
            </button>
          </div>

          <div className="mini-seg maintenance-quick-mode" role="group" aria-label={t("ProgressiveOnboarding.calculateServiceFrom")}>
            <button
              type="button"
              disabled={busy}
              aria-pressed={!unknownLast}
              onClick={() => {
                setUnknownLast(false);
                setError(undefined);
              }}
            >
              {t("ProgressiveOnboarding.lastService")}
            </button>
            <button
              type="button"
              disabled={busy}
              aria-pressed={unknownLast}
              onClick={() => {
                setUnknownLast(true);
                setError(undefined);
              }}
            >
              {t("ProgressiveOnboarding.unknownNoPreviousService")}
            </button>
          </div>

          <fieldset className="maintenance-quick-fields grid gap-3 min-w-0" disabled={busy}>
            {!unknownLast ? (
              <div className="maintenance-quick-grid grid gap-3">
                <div className="onboarding-field grid gap-1 min-w-0">
                  <label htmlFor={`${baseId}-last-date`}>{t("ProgressiveOnboarding.lastServiceDate")}</label>
                  <input
                    id={`${baseId}-last-date`}
                    type="date"
                    max={today}
                    required
                    value={lastDate}
                    aria-invalid={error?.field === "lastDate" ? true : undefined}
                    onChange={(event) => setLastDate(event.target.value)}
                  />
                  {error?.field === "lastDate" && (
                    <span className="onboarding-field-error" role="alert">{error.message}</span>
                  )}
                </div>

                <div className="onboarding-field grid gap-1 min-w-0">
                  <label htmlFor={`${baseId}-mileage`}>{distanceLabel(t("ProgressiveOnboarding.serviceMileageKm"))}</label>
                  <ReadingInput unit={regional.distance}
                    id={`${baseId}-mileage`}
                    type="text"
                    inputMode="numeric"
                    placeholder={t("ProgressiveOnboarding.optional")}
                    value={mileage}
                    aria-invalid={error?.field === "mileage" ? true : undefined}
                    onReading={reading => setMileage(reading)}
                  />
                  {error?.field === "mileage" && (
                    <span className="onboarding-field-error" role="alert">{error.message}</span>
                  )}
                </div>
              </div>
            ) : (
              <div className="onboarding-field grid gap-1 min-w-0">
                <label htmlFor={`${baseId}-next-due`}>{t("ProgressiveOnboarding.nextServiceDate")}</label>
                <input
                  id={`${baseId}-next-due`}
                  type="date"
                  required
                  value={nextDue}
                  aria-invalid={error?.field === "nextDue" ? true : undefined}
                  onChange={(event) => setNextDue(event.target.value)}
                />
                {error?.field === "nextDue" && (
                  <span className="onboarding-field-error" role="alert">{error.message}</span>
                )}
              </div>
            )}

            <div className="maintenance-quick-grid grid gap-3">
              <div className="onboarding-field grid gap-1 min-w-0">
                <label htmlFor={`${baseId}-months`}>{t("ProgressiveOnboarding.intervalMonths")}</label>
                <input
                  id={`${baseId}-months`}
                  type="text"
                  inputMode="numeric"
                  required
                  value={months}
                  aria-invalid={error?.field === "months" ? true : undefined}
                  onChange={(event) => setMonths(event.target.value)}
                />
                {error?.field === "months" && (
                  <span className="onboarding-field-error" role="alert">{error.message}</span>
                )}
              </div>

              {!unknownLast && lastKm && (
                <div className="onboarding-field grid gap-1 min-w-0">
                  <label htmlFor={`${baseId}-distance`}>{distanceLabel(t("ProgressiveOnboarding.intervalKm"))}</label>
                  <ReadingInput unit={regional.distance}
                    id={`${baseId}-distance`}
                    type="text"
                    inputMode="numeric"
                    placeholder={t("ProgressiveOnboarding.withoutMileage")}
                    value={distance}
                    aria-invalid={error?.field === "distance" ? true : undefined}
                    onReading={reading => setDistance(reading)}
                  />
                  {error?.field === "distance" && (
                    <span className="onboarding-field-error" role="alert">{error.message}</span>
                  )}
                </div>
              )}
            </div>
          </fieldset>

          {dueDate && isValidIsoDate(dueDate) && validMonths && !invalidDistance && !excessiveMileage && (
            <div className="maintenance-quick-preview flex items-center gap-3" aria-live="polite" data-overdue={overdue || undefined}>
              <Icon name="calendar" size={18} />
              <div>
                <strong>{overdue ? t("ProgressiveOnboarding.serviceOverdue") : t("ProgressiveOnboarding.nextService")}</strong>
                <span>
                  {formatDateRu(dueDate, 0)}
                  {dueKm !== null ? t("ProgressiveOnboarding.orFormatOdometerKm", { formatOdometerKm: formatOdometerKm(dueKm) }) : ""}
                </span>
              </div>
            </div>
          )}

          {!isOnline && <p className="onboarding-card-sub" role="status">{t("UserProfile.connectToChangeSettings")}</p>}
          {submitError && (
            <div role="alert" className="sheet-error-box">
              {submitError}
            </div>
          )}

          <div className="onboarding-card-actions flex flex-wrap gap-2">
            <button type="submit" className="onboarding-primary-btn" disabled={busy || !isOnline}>
              {busy ? t("ProgressiveOnboarding.saving") : t("ProgressiveOnboarding.saveCalendar")}
            </button>
            {canImportOrder && onOpenLastOrder && (
              <button
                type="button"
                className="onboarding-secondary-btn"
                disabled={busy}
                onClick={onOpenLastOrder}
              >
                {t("ProgressiveOnboarding.uploadWorkOrder")}
              </button>
            )}
          </div>
        </form>
      )}
    </div>
  );
}

function vinDismissedKey(carId: number): string {
  return `checkin:onboarding:vin:${carId}`;
}

function loadVinDismissed(carId: number): boolean {
  try {
    return window.localStorage.getItem(vinDismissedKey(carId)) === "1";
  } catch {
    return false;
  }
}

function saveVinDismissed(carId: number): void {
  try {
    window.localStorage.setItem(vinDismissedKey(carId), "1");
  } catch {
    // Ignore storage unavailability.
  }
}

interface ProgressiveVinCardProps {
  carId: number;
  onOpenPassport: () => void;
}

export function ProgressiveVinCard({ carId, onOpenPassport }: ProgressiveVinCardProps) {
  const [dismissed, setDismissed] = useState(() => loadVinDismissed(carId));
  const { bmw } = useModuleFeatures();
  const headingId = useId();

  useEffect(() => {
    setDismissed(loadVinDismissed(carId));
  }, [carId]);

  if (dismissed) return null;

  return (
    <section className="onboarding-card onboarding-vin-card" aria-labelledby={headingId}>
      <div className="onboarding-card-head flex items-start justify-between gap-2">
        <h2 id={headingId} className="onboarding-card-title">{t("ProgressiveOnboarding.addVehicleVIN")}</h2>
      </div>
      <p className="onboarding-card-sub">
        {t(bmw ? "ProgressiveOnboarding.unlockPartsDetailsSuppliesAndTheBMWParts" : "ProgressiveOnboarding.vehicleVinHint")}
      </p>
      <div className="onboarding-card-actions flex flex-wrap gap-2">
        <button type="button" className="onboarding-primary-btn" onClick={onOpenPassport}>
          {t("ProgressiveOnboarding.enterVIN")}
        </button>
        <button
          type="button"
          className="onboarding-secondary-btn"
          onClick={() => {
            saveVinDismissed(carId);
            setDismissed(true);
          }}
        >
          {t("ProgressiveOnboarding.later")}
        </button>
      </div>
    </section>
  );
}
