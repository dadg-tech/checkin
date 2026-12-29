import { t } from "../../lib/i18n.ts";
import { useCallback, useEffect, useMemo } from "react";
import type { CarIssue, MaintenanceItem, ServiceZone } from "@shared/types";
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

  const openMaintenanceSheet = useCallback((sheet: MaintenanceSheetState) => {
    rememberSheetOpener();
    handleCloseSheets();
    setMaintenanceSheet(sheet);
  }, [rememberSheetOpener, handleCloseSheets, setMaintenanceSheet]);

  const openMaintenanceItem = useCallback((item: MaintenanceItem) => {
    openMaintenanceSheet({ kind: "editItem", item });
  }, [openMaintenanceSheet]);

  const openSupply = useCallback(() => {
    openMaintenanceSheet({ kind: "addSupply", idempotencyKey: generateIdempotencyKey() });
  }, [openMaintenanceSheet]);

  const openWork = useCallback((target: WorkTarget) => {
    openMaintenanceSheet({ kind: "work", target, idempotencyKey: generateIdempotencyKey() });
  }, [openMaintenanceSheet]);

  const openCompletion = useCallback((item: MaintenanceItem) => {
    openWork({ kind: "maintenance", item });
  }, [openWork]);

  const openPostpone = useCallback((item: MaintenanceItem) => {
    openMaintenanceSheet({ kind: "postpone", item });
  }, [openMaintenanceSheet]);

  const openResolve = useCallback((issue: CarIssue) => {
    openWork({ kind: "issue", issue });
  }, [openWork]);

  const handleMaintenanceSaved = useCallback((message: string) => {
    setMaintenanceSheet(null);
    showToast({ message });
  }, [setMaintenanceSheet, showToast]);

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

  const serviceControls: Omit<ServiceMapProps, "car" | "garage"> = useMemo(() => ({
    maintenance: maintenanceQuery,
    issues: issuesQuery,
    isOffline: !isOnline,
    onOpenServiceLog: handleOpenServiceLog,
    onZoneSheet: openMaintenanceSheet,
    onParts: (zone) => openMaintenanceSheet({ kind: "ownership", section: "parts", zone }),
    onGuide: (section) => openMaintenanceSheet({ kind: "guide", section }),
    onOpenItem: openMaintenanceItem,
    onOpenIssue: (issue) => openMaintenanceSheet({ kind: "issue", issue }),
    onOpenSymptoms: (zone?: ServiceZone, startAdding?: boolean) => openMaintenanceSheet({ kind: "symptoms", initialZone: zone, startAdding }),
    onOpenReceipt: (id) => {
      rememberSheetOpener();
      setLinkedExpenseId(id);
    },
  }), [
    maintenanceQuery, issuesQuery, isOnline, handleOpenServiceLog,
    openMaintenanceSheet, openMaintenanceItem, rememberSheetOpener, setLinkedExpenseId,
  ]);

  return useMemo(() => ({
    openMaintenanceSheet, openMaintenanceItem, openCompletion, openPostpone, openResolve, openSupply,
    handleMaintenanceSaved, serviceControls,
  }), [
    openMaintenanceSheet, openMaintenanceItem, openCompletion, openPostpone, openResolve, openSupply,
    handleMaintenanceSaved, serviceControls,
  ]);
}

export type MaintenanceForms = ReturnType<typeof useMaintenanceForms>;
