import { flushSync } from "react-dom";
import type { CarOption } from "@shared/types";
import type { GarageSheetsState } from "../garage/useGarageSheets.ts";
import type { ExpenseForms } from "../expenses/useExpenseForms.ts";
import type { MaintenanceForms } from "../maintenance/useMaintenanceForms.ts";
import { useCarScope } from "../../lib/car-scope.ts";
import { useGarageAccess } from "../../lib/garage-access.tsx";
import type { TabId } from "../../lib/tab-memory.ts";
import {
  onboardingEventForAction,
  retentionEventForAction,
  trackOnboardingEvent,
  type ChecklistAction,
} from "../../lib/onboarding.ts";

interface OnboardingActions {
  sheets: GarageSheetsState;
  selectedCar: CarOption;
  isOnline: boolean;
  handleOpenBank: () => void;
  handleImportCsv: () => void;
  openServiceBook: () => void;
  handleOpenAddExpense: ExpenseForms["handleOpenAddExpense"];
  openMaintenanceSheet: MaintenanceForms["openMaintenanceSheet"];
  handleTabChange: (tab: TabId, reset?: boolean) => void;
  setAutoOpenMaintenancePlan: (open: boolean) => void;
  setPendingScrollTires: (pending: boolean) => void;
}

export function useOnboardingActions({
  sheets, selectedCar, isOnline, handleOpenBank, handleImportCsv, openServiceBook,
  handleOpenAddExpense, openMaintenanceSheet, handleTabChange,
  setAutoOpenMaintenancePlan, setPendingScrollTires,
}: OnboardingActions) {
  const { api: carApi } = useCarScope();
  const { manageCar, readOnly, onRefresh } = useGarageAccess();
  const isArchived = selectedCar.archivedAt !== null;
  const canWrite = !readOnly && !isArchived;
  const isRub = (selectedCar.currency ?? "RUB") === "RUB";
  const { rememberSheetOpener, handleCloseSheets, setOnboarding, handleOpenCarSheet } = sheets;

  function handleOpenTour() {
    rememberSheetOpener();
    handleCloseSheets();
    setOnboarding("tour");
  }

  function trackAction(action: ChecklistAction | "manual") {
    const onboardingEvent = onboardingEventForAction(action);
    if (onboardingEvent) trackOnboardingEvent(onboardingEvent);
    const retentionEvent = retentionEventForAction(action);
    if (retentionEvent) carApi.recordRetentionEvent(retentionEvent);
  }

  function handleOnboardingAction(
    action: ChecklistAction | "manual" | "passport" | "tires",
  ) {
    if (action === "setup") {
      if (!manageCar || isArchived || !isOnline) return;
      if (!selectedCar.onboardingPending) {
        handleOpenCarSheet("garage");
        return;
      }
      rememberSheetOpener();
      handleCloseSheets();
      setOnboarding("setup");
      return;
    }
    if (action === "receipt") {
      if (!canWrite || !isOnline || !isRub) return;
      trackAction(action);
      openMaintenanceSheet({ kind: "ownership", section: "receipt" });
      return;
    }
    if (action === "last_order") {
      if (!manageCar || isArchived || !isOnline) return;
      trackAction(action);
      openMaintenanceSheet({ kind: "ownership", section: "lastOrder" });
      return;
    }
    if (action === "bank") {
      if (!manageCar || isArchived || !isOnline || !isRub) return;
      trackAction(action);
      handleOpenBank();
      return;
    }
    if (action === "csv_import") {
      if (!manageCar || isArchived || !isOnline) return;
      trackAction(action);
      handleCloseSheets();
      handleImportCsv();
      return;
    }
    if (action === "manual" || action === "expense") {
      if (!canWrite) return;
      trackAction(action);
      handleOpenAddExpense("fuel", false, undefined, undefined, "full");
      return;
    }
    if (action === "estimate") {
      if (!canWrite || !isOnline) return;
      trackAction(action);
      openMaintenanceSheet({ kind: "ownership", section: "estimate" });
      return;
    }
    if (action === "maintenance_plan") {
      if (!canWrite || !isOnline) return;
      trackAction(action);
      handleCloseSheets();
      setAutoOpenMaintenancePlan(true);
      handleTabChange("maintenance", true);
      return;
    }
    if (action === "maintenance") {
      handleCloseSheets();
      handleTabChange("maintenance", true);
      return;
    }
    if (action === "service_book") {
      if (!isOnline) return;
      trackAction(action);
      handleCloseSheets();
      openServiceBook();
      return;
    }
    if (action === "passport") {
      if (!isOnline) return;
      trackAction(action);
      handleOpenCarSheet("passport");
      return;
    }
    if (action === "tires") {
      flushSync(() => {
        handleCloseSheets();
        handleTabChange("overview", true);
      });
      setPendingScrollTires(true);
      return;
    }
    if (action === "refresh_access") {
      onRefresh();
    }
  }

  return { handleOpenTour, handleOnboardingAction };
}
