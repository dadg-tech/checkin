import { t } from "../../lib/i18n.ts";
import { useEffect } from "react";
import type { CarIssue, MaintenanceItem } from "@shared/types";
import type { GarageSheetsState } from "../garage/useGarageSheets.ts";
import type { ExpenseForms } from "../expenses/useExpenseForms.ts";
import type { MaintenanceSheetState, useGarageMaintenance } from "./useGarageMaintenance.ts";
import type { WorkTarget } from "../../components/CompleteWorkSheet.tsx";
import type { ServiceMapProps } from "../../components/bmw/ServiceMap.tsx";
import { generateIdempotencyKey } from "../../lib/draft.ts";

interface MaintenanceFormOptions {
  sheets: GarageSheetsState;
  maintenance: ReturnType<typeof useGarageMaintenance>;
  isOnline: boolean;
  showToast: ExpenseForms["showToast"];
  setLinkedExpenseId: (id: number) => void;
}

export function useMaintenanceForms({
  sheets, maintenance, isOnline, showToast, setLinkedExpenseId,
}: MaintenanceFormOptions) {
  const { linkedItemId, setLinkedItemId, rememberSheetOpener, handleCloseSheets, handleOpenServiceLog } = sheets;
  const { setMaintenanceSheet, maintenanceQuery, issuesQuery } = maintenance;

  function openMaintenanceSheet(sheet: MaintenanceSheetState) {
    rememberSheetOpener();
    handleCloseSheets();
    setMaintenanceSheet(sheet);
  }

  function openMaintenanceItem(item: MaintenanceItem) {
    openMaintenanceSheet({ kind: "editItem", item });
  }

  function openSupply() {
    openMaintenanceSheet({ kind: "addSupply", idempotencyKey: generateIdempotencyKey() });
  }

  function openWork(target: WorkTarget) {
    openMaintenanceSheet({ kind: "work", target, idempotencyKey: generateIdempotencyKey() });
  }

  function openCompletion(item: MaintenanceItem) {
    openWork({ kind: "maintenance", item });
  }

  function openPostpone(item: MaintenanceItem) {
    openMaintenanceSheet({ kind: "postpone", item });
  }

  function openResolve(issue: CarIssue) {
    openWork({ kind: "issue", issue });
  }

  function handleMaintenanceSaved(message: string) {
    setMaintenanceSheet(null);
    showToast({ message });
  }

  useEffect(() => {
    if (linkedItemId === null || !maintenanceQuery.data) {
      return;
    }
    const item = maintenanceQuery.data.items.find((entry) => entry.id === linkedItemId);
    setLinkedItemId(null);
    if (item) {
      setMaintenanceSheet({ kind: "editItem", item });
    } else {
      showToast({ message: t("useMaintenanceForms.taskNotFound") });
    }
  }, [linkedItemId, maintenanceQuery.data, showToast, setLinkedItemId, setMaintenanceSheet]);

  const serviceControls: Omit<ServiceMapProps, "car" | "garage"> = {
    maintenance: maintenanceQuery,
    issues: issuesQuery,
    isOffline: !isOnline,
    onOpenServiceLog: handleOpenServiceLog,
    onZoneSheet: openMaintenanceSheet,
    onParts: (zone) => openMaintenanceSheet({ kind: "ownership", section: "parts", zone }),
    onGuide: (section) => openMaintenanceSheet({ kind: "guide", section }),
    onOpenItem: openMaintenanceItem,
    onOpenIssue: (issue) => openMaintenanceSheet({ kind: "issue", issue }),
    onOpenSymptoms: () => openMaintenanceSheet({ kind: "symptoms" }),
    onOpenReceipt: (id) => {
      rememberSheetOpener();
      setLinkedExpenseId(id);
    },
  };

  return {
    openMaintenanceSheet, openMaintenanceItem, openCompletion, openPostpone, openResolve, openSupply,
    handleMaintenanceSaved, serviceControls,
  };
}

export type MaintenanceForms = ReturnType<typeof useMaintenanceForms>;
