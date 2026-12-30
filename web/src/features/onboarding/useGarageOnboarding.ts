import { useCallback, useEffect, useMemo, useState } from "react";
import type { CarOption, User } from "@shared/types";
import { useCarScope } from "../../lib/car-scope.ts";
import { useGarageAccess } from "../../lib/garage-access.tsx";
import { useOfflineQueue } from "../../lib/offline-queue-context.tsx";
import { useMarkInterfaceTourMutation, type SummarySnapshot } from "../../lib/queries.ts";
import {
  buildActivationChecklist,
  buildActivationGoalOptions,
  INTERFACE_TOUR_VERSION,
  loadActivationGoalState,
  loadChecklistDismissed,
  loadTourBannerDismissed,
  onboardingEventForGoal,
  resolveOnboardingRole,
  resolveSelectedActivationGoal,
  resumeActivationGoal,
  retentionEventForGoal,
  saveActivationGoalState,
  saveChecklistDismissed,
  saveTourBannerDismissed,
  selectActivationGoal,
  setActivationUnknownHistory,
  shouldShowInterfaceTourPrompt,
  skipActivationGoal,
  trackOnboardingEvent,
  type ActivationGoal,
  type ActivationGoalState,
} from "../../lib/onboarding.ts";

interface OnboardingInputs {
  user: User;
  selectedCar: CarOption;
  cars: CarOption[];
  summarySnapshot?: SummarySnapshot;
  hasJournalEntries: boolean;
  hasMaintenance: boolean | undefined;
}

export function useGarageOnboarding({
  user, selectedCar, cars, summarySnapshot, hasJournalEntries, hasMaintenance,
}: OnboardingInputs) {
  const { api: carApi, currency } = useCarScope();
  const { manageCar, editor, readOnly } = useGarageAccess();
  const { isOnline } = useOfflineQueue();
  const markTourSeen = useMarkInterfaceTourMutation();
  const [checklistDismissed, setChecklistDismissed] = useState(() =>
    loadChecklistDismissed(user.id, selectedCar.id),
  );
  const [tourBannerDismissed, setTourBannerDismissed] = useState(() =>
    loadTourBannerDismissed(user.id),
  );
  const [goalState, setGoalState] = useState<ActivationGoalState>(() =>
    loadActivationGoalState(user.id, selectedCar.id),
  );

  useEffect(() => {
    setChecklistDismissed(loadChecklistDismissed(user.id, selectedCar.id));
    setGoalState(loadActivationGoalState(user.id, selectedCar.id));
  }, [user.id, selectedCar.id]);

  const onboardingRole = resolveOnboardingRole({
    manageCar,
    editor,
    readOnly,
    archived: selectedCar.archivedAt !== null,
  });
  const hasExpenses = Boolean(
    (summarySnapshot &&
      (summarySnapshot.entryCount > 0 ||
        summarySnapshot.availableMonths.length > 0 ||
        summarySnapshot.trackingStartedOn !== null ||
        (summarySnapshot.recentExpenses?.length ?? 0) > 0)) ||
    hasJournalEntries,
  );
  const hasPendingOwnedCar = cars.some(
    (item) => item.accessRole === "owner" && item.archivedAt === null && item.onboardingPending,
  );
  const historyUnknown = onboardingRole !== "guest" && (!summarySnapshot || hasMaintenance === undefined);
  const checklist = buildActivationChecklist({
    role: onboardingRole,
    onboardingPending: selectedCar.onboardingPending,
    hasExpenses,
    hasMaintenance: hasMaintenance ?? false,
    dismissed: checklistDismissed || historyUnknown,
  });
  const showTourPrompt = shouldShowInterfaceTourPrompt({
    userTourVersion: user.interfaceTourVersion,
    onboardingPending: selectedCar.onboardingPending,
    hasPendingOwnedCar,
    dismissedLocally: tourBannerDismissed,
  });

  const goalOptions = useMemo(
    () =>
      buildActivationGoalOptions({
        role: onboardingRole,
        isOnline,
        currency: selectedCar.currency ?? currency ?? "RUB",
        unknownHistory: goalState.unknownHistory,
        hasExpenses,
      }),
    [onboardingRole, isOnline, selectedCar.currency, currency, goalState.unknownHistory, hasExpenses],
  );
  const selectedGoal = useMemo(
    () => resolveSelectedActivationGoal(goalState, goalOptions),
    [goalState, goalOptions],
  );

  const handleSelectGoal = useCallback(
    (goal: ActivationGoal) => {
      if (onboardingRole === "guest") return;
      setGoalState((current) => {
        const next = selectActivationGoal(current, goal);
        saveActivationGoalState(user.id, selectedCar.id, next);
        return next;
      });
      trackOnboardingEvent(onboardingEventForGoal());
      const retention = retentionEventForGoal(goal);
      if (retention) carApi.recordRetentionEvent(retention);
    },
    [carApi, onboardingRole, selectedCar.id, user.id],
  );

  const handleSkipGoal = useCallback(() => {
    setGoalState((current) => {
      const next = skipActivationGoal(current);
      saveActivationGoalState(user.id, selectedCar.id, next);
      return next;
    });
    trackOnboardingEvent({ step: "aha_prompt", outcome: "skipped" });
  }, [selectedCar.id, user.id]);

  const handleResumeGoal = useCallback(() => {
    setGoalState((current) => {
      const next = resumeActivationGoal(current);
      saveActivationGoalState(user.id, selectedCar.id, next);
      return next;
    });
    trackOnboardingEvent({ step: "aha_prompt", outcome: "viewed" });
  }, [selectedCar.id, user.id]);

  const handleToggleUnknownHistory = useCallback(
    (unknownHistory: boolean) => {
      setGoalState((current) => {
        const next = setActivationUnknownHistory(current, unknownHistory);
        saveActivationGoalState(user.id, selectedCar.id, next);
        return next;
      });
    },
    [selectedCar.id, user.id],
  );

  function handleDismissChecklist() {
    setChecklistDismissed(true);
    saveChecklistDismissed(user.id, selectedCar.id, true);
  }

  function handleDismissTour() {
    setTourBannerDismissed(true);
    saveTourBannerDismissed(user.id, true);
    markTourSeen.mutate(INTERFACE_TOUR_VERSION);
    trackOnboardingEvent({ step: "interface_tour", outcome: "dismissed", detail: "tour_v1" });
  }

  return {
    onboardingRole,
    checklist,
    showTourPrompt,
    goalState,
    goalOptions,
    selectedGoal,
    handleSelectGoal,
    handleSkipGoal,
    handleResumeGoal,
    handleToggleUnknownHistory,
    handleDismissChecklist,
    handleDismissTour,
  };
}
