import { flushSync } from "react-dom";
import type { CarOption } from "@shared/types";
import type { GarageSheetsState } from "../garage/useGarageSheets.ts";
import type { ExpenseForms } from "../expenses/useExpenseForms.ts";
import type { MaintenanceForms } from "../maintenance/useMaintenanceForms.ts";
import { useGarageAccess } from "../../lib/garage-access.tsx";
import type { TabId } from "../../lib/tab-memory.ts";
import type { ChecklistAction } from "../../lib/onboarding.ts";

interface OnboardingActions {
  sheets: GarageSheetsState;
  selectedCar: CarOption;
  handleOpenBank: () => void;
  handleOpenAddExpense: ExpenseForms["handleOpenAddExpense"];
  openMaintenanceSheet: MaintenanceForms["openMaintenanceSheet"];
  handleTabChange: (tab: TabId, reset?: boolean) => void;
  setAutoOpenMaintenancePlan: (open: boolean) => void;
  setPendingScrollTires: (pending: boolean) => void;
}

export function useOnboardingActions({
  sheets, selectedCar, handleOpenBank, handleOpenAddExpense, openMaintenanceSheet,
  handleTabChange, setAutoOpenMaintenancePlan, setPendingScrollTires,
}: OnboardingActions) {
  const { manageCar, readOnly, onRefresh } = useGarageAccess();
  const isArchived = selectedCar.archivedAt !== null;
  const { rememberSheetOpener, handleCloseSheets, setOnboarding, handleOpenCarSheet } = sheets;

  function handleOpenTour() {
    rememberSheetOpener();
    handleCloseSheets();
    setOnboarding("tour");
  }

  function handleOnboardingAction(
    action: ChecklistAction | "manual" | "passport" | "tires",
  ) {
    if (action === "setup") {
      if (!manageCar || isArchived) return;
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
      if (readOnly) return;
      openMaintenanceSheet({ kind: "ownership", section: "receipt" });
      return;
    }
    if (action === "last_order") {
      if (!manageCar || isArchived) return;
      openMaintenanceSheet({ kind: "ownership", section: "lastOrder" });
      return;
    }
    if (action === "bank") {
      handleOpenBank();
      return;
    }
    if (action === "manual" || action === "expense") {
      handleOpenAddExpense("fuel", false, undefined, undefined, "full");
      return;
    }
    if (action === "maintenance_plan") {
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
    if (action === "passport") {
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
