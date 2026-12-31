import { useEffect, useRef } from "react";
import type { CarOption } from "@shared/types";
import type { useCarScope } from "../lib/car-scope.ts";
import type { GarageDeepLink } from "../lib/garage-link.ts";
import type { TabId } from "../lib/tab-memory.ts";
import type { CarSheetFocus } from "../features/garage/useCarDetails.ts";
import type { MaintenanceSheetState } from "../features/maintenance/useGarageMaintenance.ts";
import type { ComposeKind } from "../mobile/draft.ts";
import type { WorkspaceNavigation } from "../mobile/context.ts";

interface LaunchLinkEffectOptions {
  carApi: ReturnType<typeof useCarScope>["api"];
  launchLink: GarageDeepLink | null;
  selectedCar: CarOption;
  isArchived: boolean;
  manageCar: boolean;
  readOnly: boolean;
  canAddExpense: boolean;
  handleTabChange: (nextTab: TabId, reset?: boolean) => void;
  openSetting: WorkspaceNavigation["openSetting"];
  setLinkedItemId: (id: number | null) => void;
  setMaintenanceSheet: (state: MaintenanceSheetState | null) => void;
  setAutoOpenMaintenancePlan: (open: boolean) => void;
  setMonth: (month: string) => void;
  setBankSession: (session: { month?: string } | null) => void;
  setLinkedExpenseId: (id: number | null) => void;
  setOnboarding: (value: "setup" | "aha" | "tour" | null) => void;
  openCarSheet: (focus: CarSheetFocus) => void;
  openComposer: (kind: ComposeKind) => void;
  setParkingOpen: (open: boolean) => void;
  openSeasonalTires: () => void;
}

export function useLaunchLinkEffect({
  carApi,
  launchLink,
  selectedCar,
  isArchived,
  manageCar,
  readOnly,
  canAddExpense,
  handleTabChange,
  openSetting,
  setLinkedItemId,
  setMaintenanceSheet,
  setAutoOpenMaintenancePlan,
  setMonth,
  setBankSession,
  setLinkedExpenseId,
  setOnboarding,
  openCarSheet,
  openComposer,
  setParkingOpen,
  openSeasonalTires,
}: LaunchLinkEffectOptions) {
  const handledLaunchLinkRef = useRef<GarageDeepLink | null>(null);

  useEffect(() => {
    if (launchLink?.notification && launchLink.carId === selectedCar.id) {
      carApi.recordRetentionEvent({ event: "notification_opened", notification: launchLink.notification });
    }
  }, [carApi, launchLink, selectedCar.id]);

  useEffect(() => {
    if (!launchLink || handledLaunchLinkRef.current === launchLink) return;
    handledLaunchLinkRef.current = launchLink;
    if (launchLink.tab === "maintenance") {
      handleTabChange("maintenance", true);
      setLinkedItemId(launchLink.itemId);
      if (launchLink.symptoms) setMaintenanceSheet({ kind: "symptoms" });
      if (launchLink.action === "maintenance_plan") setAutoOpenMaintenancePlan(true);
      return;
    }
    if (launchLink.tab === "expenses") {
      handleTabChange("expenses", true);
      if (launchLink.month) setMonth(launchLink.month);
      if (!isArchived && manageCar && (selectedCar.currency ?? "RUB") === "RUB") setBankSession({ month: launchLink.month });
      return;
    }
    if (launchLink.tab === "journal") {
      handleTabChange("journal", true);
      setLinkedExpenseId(launchLink.expenseId);
      return;
    }
    switch (launchLink.action) {
      case "calendar":
        openSetting("calendar");
        break;
      case "setup":
        if (manageCar && !isArchived) {
          if (selectedCar.onboardingPending) {
            setOnboarding("setup");
          } else {
            openCarSheet("garage");
          }
        }
        break;
      case "estimate":
        if (!readOnly && !isArchived) setMaintenanceSheet({ kind: "ownership", section: "estimate", estimateId: launchLink.estimateId });
        break;
      case "forecast":
        if (!isArchived) setMaintenanceSheet({ kind: "ownership", section: "forecast" });
        break;
      case "receipt":
        if (!readOnly) setMaintenanceSheet({ kind: "ownership", section: "receipt" });
        break;
      case "order":
        if (manageCar && !isArchived) setMaintenanceSheet({ kind: "ownership", section: "lastOrder" });
        break;
      case "parking":
        setParkingOpen(true);
        break;
      case "passport":
        openCarSheet("passport");
        break;
      case "tires":
        openSeasonalTires();
        break;
      case "tour":
        setOnboarding("tour");
        break;
      case "fuel":
        if (canAddExpense && !isArchived) openComposer("fuel");
        break;
      case "expense":
        if (canAddExpense && !isArchived) openComposer("expense");
        break;
      case "mileage":
        if (!readOnly && !isArchived) openComposer("odometer");
        break;
    }
  }, [
    launchLink, handleTabChange, openSetting, openCarSheet, openComposer, isArchived, manageCar, readOnly, canAddExpense,
    selectedCar.onboardingPending, selectedCar.currency,
    setLinkedItemId, setMaintenanceSheet, setAutoOpenMaintenancePlan, setMonth,
    setBankSession, setLinkedExpenseId, setOnboarding, setParkingOpen, openSeasonalTires,
  ]);
}
