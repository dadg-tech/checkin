import { displayCarName } from "../../lib/car-name.ts";
import { t } from "../../lib/i18n.ts";
import { lazy, useEffect, useMemo, type ReactNode } from "react";
import { hashKey, useQueryClient } from "@tanstack/react-query";
import type { CarOption, Expense } from "@shared/types";
import { useCarScope } from "../../lib/car-scope.ts";
import { activeTireContext, parseTankVolumeLiters } from "../../lib/cheat-sheet.ts";
import { loadOfflineCheatSheet, saveOfflineCheatSheet } from "../../lib/cheat-sheet-cache.ts";
import {
  carCheatSheetOptions, carPassportOptions, tiresOptions, useCarCheatSheetQuery, useExpenseHistoryQuery,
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
  const scope = useCarScope();
  const queryClient = useQueryClient();
  const isArchived = selectedCar.archivedAt !== null;
  const carName = displayCarName(car?.name ?? selectedCar.name);
  const templates = templatesQuery.data?.items ?? [];

  const { data: cheatSheet } = useCarCheatSheetQuery(Boolean(
    car && isOnline && !isArchived && sheets.expenseSheet !== null,
  ));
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
    if (!car || !isOnline || isArchived) return;
    const { userId, carId } = scope;
    const referenceOptions = carCheatSheetOptions(scope);
    const passportOptions = carPassportOptions(scope);
    const tireOptions = tiresOptions(scope);
    const options = [referenceOptions, passportOptions, tireOptions];
    const hashes = new Set(options.map(({ queryKey }) => hashKey(queryKey)));
    function saveSnapshot() {
      const sheet = queryClient.getQueryData(referenceOptions.queryKey);
      if (!sheet) return;
      const passport = queryClient.getQueryData(passportOptions.queryKey);
      const tires = queryClient.getQueryData(tireOptions.queryKey);
      const cachedContext = loadOfflineCheatSheet(userId, carId)?.context;
      const tireContext = activeTireContext(tires, car);
      saveOfflineCheatSheet({
        userId,
        carId,
        sheet,
        context: {
          vin: passport ? passport.vin : cachedContext?.vin ?? "",
          engine: passport ? passport.engine : cachedContext?.engine ?? "",
          plate: car?.plate || cachedContext?.plate || "",
          activeTireSize: tires ? tireContext.activeTireSize : cachedContext?.activeTireSize ?? "",
          activeTireSeason: tires ? tireContext.activeTireSeason : cachedContext?.activeTireSeason ?? "",
        },
      });
    }
    let unsubscribe: (() => void) | undefined;
    function warmCache() {
      if (!navigator.onLine) return;
      unsubscribe = queryClient.getQueryCache().subscribe(event => {
        if (event.type === "updated" && event.action.type === "success" && hashes.has(event.query.queryHash)) {
          saveSnapshot();
        }
      });
      saveSnapshot();
      void queryClient.prefetchQuery(referenceOptions);
      void queryClient.prefetchQuery(passportOptions);
      void queryClient.prefetchQuery(tireOptions);
    }
    if (typeof window.requestIdleCallback === "function") {
      const id = window.requestIdleCallback(warmCache, { timeout: 2_000 });
      return () => {
        window.cancelIdleCallback(id);
        unsubscribe?.();
      };
    }
    const id = window.setTimeout(warmCache, 250);
    return () => {
      window.clearTimeout(id);
      unsubscribe?.();
    };
  }, [car, isArchived, isOnline, queryClient, scope]);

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
        tankVolumeLiters={(cheatSheet
          ? parseTankVolumeLiters(cheatSheet.fluids.fuelTankLiters)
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
            isArchived={isArchived}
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
        isArchived={isArchived}
        isOnline={isOnline}
      />
    </>
  );
}
