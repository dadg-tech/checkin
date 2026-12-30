import { displayCarName } from "../../lib/car-name.ts";
import { t } from "../../lib/i18n.ts";
import { lazy, useEffect, useMemo, type ReactNode } from "react";
import type { CarOption, Expense } from "@shared/types";
import { useCarScope } from "../../lib/car-scope.ts";
import { activeTireContext, parseTankVolumeLiters } from "../../lib/cheat-sheet.ts";
import { loadOfflineCheatSheet, saveOfflineCheatSheet } from "../../lib/cheat-sheet-cache.ts";
import {
  useCarCheatSheetQuery, useCarPassportQuery, useExpenseHistoryQuery, useTiresQuery,
} from "../../lib/queries.ts";
import { ExpenseForm } from "../expenses/ExpenseForm.tsx";
import { ImportSheets, type useExpenseImports } from "../expenses/ImportSheets.tsx";
import type { ExpenseForms } from "../expenses/useExpenseForms.ts";
import type { useExpenseJournal } from "../expenses/useExpenseJournal.ts";
import { MaintenanceSheets } from "../maintenance/MaintenanceSheets.tsx";
import type { MaintenanceForms } from "../maintenance/useMaintenanceForms.ts";
import type { useGarageMaintenance } from "../maintenance/useGarageMaintenance.ts";
import type { GoalActivationProps } from "../../components/ProgressiveOnboarding.tsx";
import type { useOnboardingActions } from "../onboarding/useOnboardingActions.ts";
import type { useCarDetails } from "./useCarDetails.ts";
import type { GarageSheetsState } from "./useGarageSheets.ts";
import { carChoiceLabel } from "../../lib/garage-access.tsx";
import { LazySheet } from "../../components/LazySheet.tsx";
import { LOG_LABELS } from "../../lib/maintenance-format.ts";
import { OfflineQueueSheet } from "../../components/OfflineQueueSheet.tsx";
import type { ThemePreference } from "../../lib/theme.ts";

const VoiceBatchSheet = lazy(() =>
  import("../../components/VoiceBatchSheet.tsx").then((m) => ({ default: m.VoiceBatchSheet })),
);
const OnboardingSheet = lazy(() =>
  import("../../components/OnboardingSheet.tsx").then((m) => ({ default: m.OnboardingSheet })),
);
const WrappedSheet = lazy(() => import("../../components/WrappedSheet.tsx"));
const CarSheet = lazy(() =>
  import("../../components/CarSheet.tsx").then((m) => ({ default: m.CarSheet })),
);
const ServiceLogSheet = lazy(() =>
  import("../../components/ServiceLogSheet.tsx").then((m) => ({ default: m.ServiceLogSheet })),
);
const TemplatesSheet = lazy(() =>
  import("../../components/TemplatesSheet.tsx").then((m) => ({ default: m.TemplatesSheet })),
);
const CarCheatSheet = lazy(() =>
  import("../../components/CarCheatSheet.tsx").then((m) => ({ default: m.CarCheatSheet })),
);
const NoteSheet = lazy(() =>
  import("../../components/NoteSheet.tsx").then((m) => ({ default: m.NoteSheet })),
);

interface GarageSheetsProps {
  sheets: GarageSheetsState;
  details: ReturnType<typeof useCarDetails>;
  journal: ReturnType<typeof useExpenseJournal>;
  maintenance: ReturnType<typeof useGarageMaintenance>;
  expenses: ExpenseForms;
  forms: MaintenanceForms;
  imports: ReturnType<typeof useExpenseImports>;
  handleOnboardingAction: ReturnType<typeof useOnboardingActions>["handleOnboardingAction"];
  goalActivation?: Omit<GoalActivationProps, "onAction" | "compact">;
  selectedCar: CarOption;
  multipleCars: boolean;
  isOnline: boolean;
  allowExpenseHistory: boolean;
  prepareEntry: boolean;
  renderProfile: (onClose: () => void) => ReactNode;
  botUsername?: string;
  tgReadyTick: number;
  themePref: ThemePreference;
  onChangeTheme: (pref: ThemePreference) => void;
}

export function GarageSheets({
  sheets, details, journal, maintenance, expenses, forms, imports, handleOnboardingAction, goalActivation,
  selectedCar, multipleCars, isOnline, prepareEntry, allowExpenseHistory, renderProfile, botUsername, tgReadyTick, themePref, onChangeTheme,
}: GarageSheetsProps) {
  const {
    wrapped, handleCloseSheets, profileOpen, queueOpen, setQueueOpen, onboarding, setOnboarding,
    serviceLogEverOpened, serviceLogSheet, setServiceLogSheet,
    noteSheet, setNoteSheet,
    cheatSheetOpen, closeCheatSheet, handleOpenCheatSheet,
  } = sheets;
  const { car, carSheetEverOpened, carSheetOpen, carSheetFocus, odometerQuery, finishCarSheet } = details;
  const { templatesSheetEverOpened, templatesSheetOpen, templatesQuery, templateEditId, closeTemplates } = journal;
  const { showToast, handleSelectTemplate } = expenses;
  const { userId, carId } = useCarScope();
  const carName = displayCarName(car?.name ?? selectedCar.name);
  const templates = templatesQuery.data?.items ?? [];

  const warmEnabled = Boolean(car && isOnline);
  const warmCheatSheet = useCarCheatSheetQuery(warmEnabled);
  const warmPassport = useCarPassportQuery(warmEnabled);
  const warmTires = useTiresQuery(false);
  const expenseHistory = useExpenseHistoryQuery(
    allowExpenseHistory && sheets.expenseSheet !== null && journal.expensesQuery.isFetched,
  );
  const recentExpenses = useMemo(() => {
    const byId = new Map<number, Expense>();
    for (const item of expenseHistory.data?.items ?? []) byId.set(item.id, item);
    for (const item of journal.expensesQuery.data?.items ?? []) byId.set(item.id, item);
    for (const item of journal.overviewSummaryQuery.data?.recentExpenses ?? []) byId.set(item.id, item);
    return [...byId.values()];
  }, [expenseHistory.data, journal.expensesQuery.data, journal.overviewSummaryQuery.data]);

  useEffect(() => {
    if (!car || !isOnline || !warmCheatSheet.data) return;
    const cachedContext = loadOfflineCheatSheet(userId, carId)?.context;
    const liveTires = activeTireContext(warmTires.data, car);
    saveOfflineCheatSheet({
      userId,
      carId,
      sheet: warmCheatSheet.data,
      context: {
        vin: warmPassport.data ? warmPassport.data.vin : cachedContext?.vin ?? "",
        engine: warmPassport.data ? warmPassport.data.engine : cachedContext?.engine ?? "",
        plate: car.plate || cachedContext?.plate || "",
        activeTireSize: warmTires.data ? liveTires.activeTireSize : cachedContext?.activeTireSize ?? "",
        activeTireSeason: warmTires.data ? liveTires.activeTireSeason : cachedContext?.activeTireSeason ?? "",
      },
    });
  }, [
    car, isOnline, userId, carId,
    warmCheatSheet.data, warmPassport.data, warmTires.data,
  ]);

  return (
    <>
      <LazySheet open={wrapped !== null} title={t("GarageSheets.recap")} loadingLabel={t("GarageSheets.preparingYourCard")} onClose={handleCloseSheets}>
        {wrapped && <WrappedSheet {...wrapped} onClose={handleCloseSheets} />}
      </LazySheet>

      <ImportSheets sheets={sheets} imports={imports} carName={carName} tgReadyTick={tgReadyTick} />
      {profileOpen ? renderProfile(handleCloseSheets) : null}

      {queueOpen && <OfflineQueueSheet open onClose={() => setQueueOpen(false)} repairAction={expenses.repairAction} />}

      {sheets.voiceSheetOpen && car ? (
        <LazySheet open title={t("VoiceBatchSheet.voiceExpenses")} onClose={() => sheets.setVoiceSheetOpen(false)}>
          <VoiceBatchSheet
            autoStart={sheets.voiceSheetOpen === "capture" && isOnline}
            car={car}
            back={sheets.voiceBack}
            onClose={() => sheets.setVoiceSheetOpen(false)}
            onSaved={expenses.handleVoiceSaved}
          />
        </LazySheet>
      ) : null}

      <ExpenseForm
        prepareEntry={prepareEntry}
        sheets={sheets}
        expenses={expenses}
        openMaintenanceSheet={forms.openMaintenanceSheet}
        setMonth={journal.setMonth}
        carName={carName}
        carLabel={multipleCars ? carChoiceLabel(selectedCar) : undefined}
        carOdometerKm={car?.odometerKm ?? 0}
        isOnline={isOnline}
        fuelStats={car?.fuelStats}
        tankVolumeLiters={(warmCheatSheet.data
          ? parseTankVolumeLiters(warmCheatSheet.data.fluids.fuelTankLiters)
          : car?.fuelStats.tankVolumeLiters) ?? null}
        recentExpenses={recentExpenses}
      />

      <LazySheet
        open={Boolean(car && onboarding)}
        title={onboarding === "setup" ? t("GarageSheets.carSetup") : onboarding === "aha" ? t("GarageSheets.firstStep") : t("GarageSheets.whatSNewInCheckIn")}
        onClose={handleCloseSheets}
      >
        {car && onboarding && (
          <OnboardingSheet
            car={car}
            initialStep={onboarding}
            botUsername={botUsername}
            tgReadyTick={tgReadyTick}
            goalActivation={goalActivation}
            onClose={handleCloseSheets}
            onAction={handleOnboardingAction}
          />
        )}
      </LazySheet>

      {templatesSheetEverOpened && (
        <LazySheet open={templatesSheetOpen} keepMounted title={t("GarageSheets.templates")} loadingLabel={t("GarageSheets.loadingTemplates")} onClose={closeTemplates}>
          <TemplatesSheet
            open={templatesSheetOpen}
            initialTemplateId={templateEditId}
            templates={templates}
            isLoading={templatesQuery.isLoading}
            error={templatesQuery.error}
            onRetry={() => void templatesQuery.refetch()}
            onApplyTemplate={handleSelectTemplate}
            onClose={closeTemplates}
            onNotify={(message) => showToast({ message })}
          />
        </LazySheet>
      )}

      {serviceLogEverOpened && (
        <LazySheet
          open={serviceLogSheet !== null}
          keepMounted
          title={serviceLogSheet ? LOG_LABELS[serviceLogSheet.kind] : t("GarageSheets.work")}
          onClose={() => setServiceLogSheet(null)}
        >
          <ServiceLogSheet
            log={serviceLogSheet}
            isArchived={selectedCar.archivedAt !== null}
            onClose={() => setServiceLogSheet(null)}
            onDeleted={() => {
              setServiceLogSheet(null);
              showToast({ message: t("GarageSheets.serviceRecordDeleted") });
            }}
            onNotify={(message) => showToast({ message })}
          />
        </LazySheet>
      )}

      <LazySheet open={noteSheet !== null} title={noteSheet?.kind === "issue" ? t("Home.issue2") : t("Home.note")} onClose={() => setNoteSheet(null)}>
        {noteSheet && <NoteSheet note={noteSheet} />}
      </LazySheet>

      {car && carSheetEverOpened && (
        <LazySheet open={carSheetOpen} keepMounted title={t("GarageSheets.car")} onClose={finishCarSheet}>
          <CarSheet
            open={carSheetOpen}
            focusSection={carSheetFocus}
            car={car}
            odometerQuery={odometerQuery}
            readingLinks={{ openExpense: expenses.handleOpenEditExpense, openService: sheets.handleOpenServiceLog }}
            onOpenCheatSheet={handleOpenCheatSheet}
            onImportCsv={imports.handleImportCsv}
            onOpenJournal={imports.handleImportedJournal}
            onOpenGuide={() => {
              handleCloseSheets();
              setOnboarding("tour");
            }}
            themePref={themePref}
            onChangeTheme={onChangeTheme}
            onClose={finishCarSheet}
            onNotify={(message) => showToast({ message })}
          />
        </LazySheet>
      )}

      {car && (
        <LazySheet
          open={cheatSheetOpen}
          title={t("GarageSheets.carReference")}
          loadingLabel={t("GarageSheets.loadingCarReference")}
          onClose={closeCheatSheet}
        >
          <CarCheatSheet
            open={cheatSheetOpen}
            car={car}
            isOnline={isOnline}
            onClose={closeCheatSheet}
            onNotify={(message) => showToast({ message })}
          />
        </LazySheet>
      )}

      <MaintenanceSheets
        sheets={sheets}
        maintenance={maintenance}
        forms={forms}
        expenses={expenses}
        car={car}
        carName={carName}
        isArchived={selectedCar.archivedAt !== null}
        isOnline={isOnline}
      />
    </>
  );
}
