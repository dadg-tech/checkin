import { t } from "../../lib/i18n.ts";
import { useGarageAccess } from "../../lib/garage-access.tsx";
import { useModuleFeatures } from "../../lib/module-features.ts";
import { lazy } from "react";
import type { CarResponse } from "@shared/types";
import { LazySheet } from "../../components/LazySheet.tsx";
import { ownershipTitles } from "../../components/ownership/titles.ts";
import { isActive } from "../../lib/pilot.ts";
import type { ExpenseForms } from "../expenses/useExpenseForms.ts";
import type { GarageSheetsState } from "../garage/useGarageSheets.ts";
import type { useGarageMaintenance } from "./useGarageMaintenance.ts";
import type { MaintenanceForms } from "./useMaintenanceForms.ts";

const OwnershipSheet = lazy(() => import("../../components/ownership/OwnershipSheet.tsx"));
const ZoneSheets = lazy(() =>
  import("../../components/bmw/ZoneSheets.tsx").then((m) => ({ default: m.ZoneSheets })),
);
const TripsSheet = lazy(() => import("../../components/TripsSheet.tsx"));
const MaintenanceItemSheet = lazy(() =>
  import("../../components/MaintenanceItemSheet.tsx").then((m) => ({ default: m.MaintenanceItemSheet })),
);
const PilotSheet = lazy(() => import("../../components/PilotSheet.tsx"));
const SupplySheet = lazy(() =>
  import("../../components/SupplySheet.tsx").then((m) => ({ default: m.SupplySheet })),
);
const IssueSheet = lazy(() =>
  import("../../components/IssueSheet.tsx").then((m) => ({ default: m.IssueSheet })),
);
const BMWGuide = lazy(() => import("../../components/bmw/BMWGuide.tsx"));
const InspectionsSheet = lazy(() =>
  import("../../components/InspectionsSheet.tsx").then((m) => ({ default: m.InspectionsSheet })),
);
const SymptomsSheet = lazy(() =>
  import("../../components/SymptomsSheet.tsx").then((m) => ({ default: m.SymptomsSheet })),
);
const CompleteWorkSheet = lazy(() =>
  import("../../components/CompleteWorkSheet.tsx").then((m) => ({ default: m.CompleteWorkSheet })),
);
const PostponeSheet = lazy(() =>
  import("../../components/PostponeSheet.tsx").then((m) => ({ default: m.PostponeSheet })),
);

interface MaintenanceSheetsProps {
  sheets: GarageSheetsState;
  maintenance: ReturnType<typeof useGarageMaintenance>;
  forms: MaintenanceForms;
  expenses: ExpenseForms;
  car?: CarResponse;
  carName: string;
  isArchived: boolean;
  isOnline: boolean;
}

export function MaintenanceSheets({
  sheets, maintenance, forms, expenses, car, carName, isArchived, isOnline,
}: MaintenanceSheetsProps) {
  const features = useModuleFeatures();
  const { manageCar } = useGarageAccess();
  const { handleCloseSheets, handleOpenServiceLog } = sheets;
  const { receiptPicker, handleOpenAddExpense, handleOpenEditExpense, showToast } = expenses;
  const { maintenanceSheet, setMaintenanceSheet, bmw, hasServices, pilotEnabled, pilot, maintenanceQuery, issuesQuery } = maintenance;
  const { handleMaintenanceSaved, openCompletion, openPostpone, openResolve, openMaintenanceSheet } = forms;
  const maintenanceItems = maintenanceQuery.data?.items ?? [];
  const pilotSource = maintenanceSheet?.kind === "pilot" ? maintenanceSheet.source : undefined;
  const ownershipOpen = maintenanceSheet?.kind === "ownership";
  const guideOpen = features.bmw && maintenanceSheet?.kind === "guide";
  const pilotDraft = pilotSource
    ? !pilot.data?.requests.some((request) => isActive(request) && request.kind === pilotSource.kind && request.sourceId === pilotSource.id)
    : !pilot.data?.requests.length;
  return (
    <>
      <LazySheet open={maintenanceSheet?.kind === "assign" || maintenanceSheet?.kind === "repair"} title={maintenanceSheet?.kind === "assign" ? t("MaintenanceSheets.vehicleSystems") : t("MaintenanceSheets.recordRepair")} onClose={handleCloseSheets}>
        {maintenanceSheet?.kind === "assign" || maintenanceSheet?.kind === "repair" ? (
          <ZoneSheets sheet={maintenanceSheet} onClose={handleCloseSheets} onSaved={handleMaintenanceSaved} />
        ) : null}
      </LazySheet>
      <LazySheet open={maintenanceSheet?.kind === "addItem" || maintenanceSheet?.kind === "editItem"} title={maintenanceSheet?.kind === "editItem" ? t("MaintenanceSheets.task") : t("MaintenanceSheets.newTask")} onClose={handleCloseSheets}>
        {maintenanceSheet?.kind === "addItem" || maintenanceSheet?.kind === "editItem" ? (
          <MaintenanceItemSheet
            bmw={bmw}
            assignees={maintenanceQuery.data?.assignees}
            isOnline={isOnline}
            key={maintenanceSheet.kind === "editItem" ? maintenanceSheet.item.id : maintenanceSheet.initialKind}
            {...(maintenanceSheet.kind === "editItem"
              ? { mode: "edit", item: maintenanceSheet.item }
              : { mode: "add", initialKind: maintenanceSheet.initialKind })}
            onClose={handleCloseSheets}
            onSaved={handleMaintenanceSaved}
            onComplete={openCompletion}
            onPostpone={openPostpone}
            onOrganize={hasServices ? (id) => openMaintenanceSheet({ kind: "pilot", source: { kind: "maintenance", id } }) : undefined}
          />
        ) : null}
      </LazySheet>
      <LazySheet open={Boolean(maintenanceSheet?.kind === "pilot" && car && pilotEnabled && pilot.data)} title={pilotDraft ? t("MaintenanceSheets.request") : t("MaintenanceSheets.myRequests")} onClose={handleCloseSheets}>
        {maintenanceSheet?.kind === "pilot" && car && pilotEnabled && pilot.data ? (
          <PilotSheet
            board={pilot.data}
            car={car}
            source={maintenanceSheet.source}
            items={maintenanceItems}
            issues={issuesQuery.data?.items ?? []}
            isOffline={!isOnline}
            stale={pilot.isError}
            onClose={handleCloseSheets}
            onNotify={(message) => showToast({ message })}
          />
        ) : null}
      </LazySheet>
      <LazySheet open={Boolean(ownershipOpen && car)} title={maintenanceSheet?.kind === "ownership" ? ownershipTitles[maintenanceSheet.section] : ""} onClose={handleCloseSheets}>
        {ownershipOpen && car ? (
          <OwnershipSheet key={car.id} car={car} action={maintenanceSheet} onClose={handleCloseSheets}
            onOpenServiceLog={handleOpenServiceLog}
            onReceipt={() => receiptPicker.current?.click()} />
        ) : null}
      </LazySheet>
      <LazySheet open={Boolean(guideOpen && car)} title={t("MaintenanceSheets.referenceGuide")} loadingLabel={t("MaintenanceSheets.loadingBMWGuide")} onClose={handleCloseSheets}>
        {guideOpen && car ? (
          <BMWGuide key={car.id} car={car} section={maintenanceSheet.section} onClose={handleCloseSheets}
            onInspect={isArchived || !isOnline || !manageCar ? undefined : (draft) => setMaintenanceSheet({ kind: "inspections", draft })} />
        ) : null}
      </LazySheet>
      <LazySheet open={Boolean(maintenanceSheet?.kind === "trips" && car)} title={t("MaintenanceSheets.trips")} loadingLabel={t("MaintenanceSheets.loadingTrips")} onClose={handleCloseSheets}>
        {maintenanceSheet?.kind === "trips" && car ? (
          <TripsSheet car={car} archived={isArchived} offline={!isOnline} onClose={handleCloseSheets}
            onAddExpense={() => handleOpenAddExpense()} onEditExpense={handleOpenEditExpense} />
        ) : null}
      </LazySheet>
      <LazySheet open={maintenanceSheet?.kind === "inspections"} title={maintenanceSheet?.kind === "inspections" && maintenanceSheet.draft ? t("MaintenanceSheets.newTemplate") : t("MaintenanceSheets.inspections")} onClose={handleCloseSheets}>
        {maintenanceSheet?.kind === "inspections" ? (
          <InspectionsSheet draft={maintenanceSheet.draft} onClose={handleCloseSheets} onSaved={handleMaintenanceSaved} />
        ) : null}
      </LazySheet>
      <LazySheet open={maintenanceSheet?.kind === "symptoms"} title={t("MaintenanceSheets.symptoms")} onClose={handleCloseSheets}>
        {maintenanceSheet?.kind === "symptoms" ? (
          <SymptomsSheet
            bmw={bmw}
            carName={carName}
            carOdometerKm={car?.odometerKm ?? 0}
            initialZone={maintenanceSheet.initialZone}
            startAdding={maintenanceSheet.startAdding}
            entryId={maintenanceSheet.entryId}
            isOffline={!isOnline}
            onNotify={(message) => showToast({ message })}
            onSaved={entryId => showToast({
              message: t("R5Service.symptomSaved"), success: true,
              ...(maintenanceSheet.startAdding && {
                actionLabel: t("R5Service.showSymptom"),
                onAction: () => openMaintenanceSheet({ kind: "symptoms", entryId }),
              }),
            }, 6000)}
            onClose={handleCloseSheets}
          />
        ) : null}
      </LazySheet>
      <LazySheet open={maintenanceSheet?.kind === "addSupply"} title={t("MaintenanceSheets.newSupply")} onClose={handleCloseSheets}>
        {maintenanceSheet?.kind === "addSupply" ? (
          <SupplySheet
            key={maintenanceSheet.idempotencyKey}
            idempotencyKey={maintenanceSheet.idempotencyKey}
            onClose={handleCloseSheets}
            onSaved={handleMaintenanceSaved}
          />
        ) : null}
      </LazySheet>
      <LazySheet open={maintenanceSheet?.kind === "issue"} title={maintenanceSheet?.kind === "issue" && maintenanceSheet.issue ? t("MaintenanceSheets.issue") : t("MaintenanceSheets.newIssue")} onClose={handleCloseSheets}>
        {maintenanceSheet?.kind === "issue" ? (
          <IssueSheet
            bmw={bmw}
            key={maintenanceSheet.issue?.id ?? "new"}
            issue={maintenanceSheet.issue}
            items={maintenanceItems}
            onClose={handleCloseSheets}
            onSaved={handleMaintenanceSaved}
            onResolve={openResolve}
            onOrganize={hasServices ? (id) => openMaintenanceSheet({ kind: "pilot", source: { kind: "issue", id } }) : undefined}
          />
        ) : null}
      </LazySheet>
      <LazySheet open={maintenanceSheet?.kind === "work"} title={maintenanceSheet?.kind === "work" && maintenanceSheet.target.kind === "issue" ? t("MaintenanceSheets.closeIssue") : t("MaintenanceSheets.recordWork")} onClose={handleCloseSheets}>
        {maintenanceSheet?.kind === "work" ? (
          <CompleteWorkSheet
            key={maintenanceSheet.idempotencyKey}
            target={maintenanceSheet.target}
            idempotencyKey={maintenanceSheet.idempotencyKey}
            carOdometerKm={car?.odometerKm ?? maintenanceQuery.data?.odometerKm ?? 0}
            items={maintenanceItems}
            onClose={handleCloseSheets}
            onSaved={handleMaintenanceSaved}
          />
        ) : null}
      </LazySheet>
      <LazySheet open={maintenanceSheet?.kind === "postpone"} title={t("MaintenanceSheets.postponeTask")} onClose={handleCloseSheets}>
        {maintenanceSheet?.kind === "postpone" ? (
          <PostponeSheet
            key={maintenanceSheet.item.id}
            item={maintenanceSheet.item}
            onClose={handleCloseSheets}
            onSaved={handleMaintenanceSaved}
          />
        ) : null}
      </LazySheet>
    </>
  );
}
