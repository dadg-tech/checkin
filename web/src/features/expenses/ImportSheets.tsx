import { lazy, useCallback } from "react";
import { LazySheet } from "../../components/LazySheet.tsx";
import { useGarageAccess } from "../../lib/garage-access.tsx";
import type { TabId } from "../../lib/tab-memory.ts";
import type { GarageSheetsState } from "../garage/useGarageSheets.ts";
import type { useExpenseJournal } from "./useExpenseJournal.ts";

const CsvImportSheet = lazy(() => import("../../components/CsvImportSheet.tsx"));
const BankImportSheet = lazy(() => import("../../components/BankImportSheet.tsx"));

interface ImportOptions {
  sheets: GarageSheetsState;
  journal: ReturnType<typeof useExpenseJournal>;
  isArchived: boolean;
  closeCarSheet: () => void;
  handleTabChange: (tab: TabId, reset?: boolean) => void;
  onImportedJournal: (month: string) => void;
}

export function useExpenseImports({ sheets, journal, isArchived, closeCarSheet, handleTabChange, onImportedJournal }: ImportOptions) {
  const { manageCar } = useGarageAccess();
  const { rememberSheetOpener, handleCloseSheets, setBankSession, setCsvOpen } = sheets;
  const { setMonth } = journal;

  const handleOpenBank = useCallback(() => {
    if (isArchived || !manageCar) return;
    rememberSheetOpener();
    handleCloseSheets();
    handleTabChange("expenses");
    setBankSession({});
  }, [handleCloseSheets, handleTabChange, isArchived, manageCar, rememberSheetOpener, setBankSession]);

  function handleImportCsv() {
    if (!manageCar || isArchived) return;
    closeCarSheet();
    setCsvOpen(true);
  }

  function handleImportedJournal(latestMonth: string) {
    handleCloseSheets();
    onImportedJournal(latestMonth);
  }

  return {
    allowed: manageCar && !isArchived, handleOpenBank, handleImportCsv, handleImportedJournal, setMonth,
  };
}

interface ImportSheetsProps {
  sheets: GarageSheetsState;
  imports: ReturnType<typeof useExpenseImports>;
  carName: string;
  tgReadyTick: number;
}

export function ImportSheets({ sheets, imports, carName, tgReadyTick }: ImportSheetsProps) {
  const { csvOpen, bankSession, handleCloseSheets } = sheets;
  if (!imports.allowed) return null;
  return (
    <>
      <LazySheet open={csvOpen} title="Загрузка из таблицы" onClose={handleCloseSheets}>
        <CsvImportSheet
          carName={carName}
          tgReadyTick={tgReadyTick}
          onClose={handleCloseSheets}
          onOpenJournal={imports.handleImportedJournal}
        />
      </LazySheet>

      <LazySheet
        open={bankSession !== null}
        title={bankSession?.month ? "Сверить месяц" : "Выписка из банка"}
        onClose={handleCloseSheets}
      >
        {bankSession && (
          <BankImportSheet
            initialMonth={bankSession.month}
            carName={carName}
            tgReadyTick={tgReadyTick}
            onImported={imports.setMonth}
            onClose={handleCloseSheets}
          />
        )}
      </LazySheet>
    </>
  );
}
