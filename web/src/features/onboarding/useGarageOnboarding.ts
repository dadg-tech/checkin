import { useState } from "react";
import type { CarOption, User } from "@shared/types";
import { useGarageAccess } from "../../lib/garage-access.tsx";
import { useMarkInterfaceTourMutation, type SummarySnapshot } from "../../lib/queries.ts";
import {
  buildActivationChecklist,
  INTERFACE_TOUR_VERSION,
  loadChecklistDismissed,
  loadTourBannerDismissed,
  resolveOnboardingRole,
  saveChecklistDismissed,
  saveTourBannerDismissed,
  shouldShowInterfaceTourPrompt,
  trackOnboardingEvent,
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
  const { manageCar, editor, readOnly } = useGarageAccess();
  const markTourSeen = useMarkInterfaceTourMutation();
  const [checklistDismissed, setChecklistDismissed] = useState(() =>
    loadChecklistDismissed(user.id, selectedCar.id),
  );
  const [tourBannerDismissed, setTourBannerDismissed] = useState(() =>
    loadTourBannerDismissed(user.id),
  );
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

  return { onboardingRole, checklist, showTourPrompt, handleDismissChecklist, handleDismissTour };
}
