import { lazy, Suspense } from "react";
import { t } from "../lib/i18n.ts";
import { Sheet } from "../ui/Sheet.tsx";
import type { Expense, FuelStats } from "@shared/types";
import { useGarageAccess } from "../lib/garage-access.tsx";
import type { GarageSheetsState } from "./useGarageSheets.ts";
import type { ExpenseForms } from "../features/expenses/useExpenseForms.ts";
import type { MaintenanceForms } from "../features/maintenance/useMaintenanceForms.ts";

const ExpenseSheet = lazy(() => import("../features/expenses/ExpenseSheet.tsx").then(module => ({ default: module.ExpenseSheet })));
const ExpenseRecovery = lazy(() => import("../features/expenses/ExpenseRecovery.tsx"));

interface ExpenseFormProps {
  prepareEntry: boolean;
  sheets: GarageSheetsState;
  expenses: ExpenseForms;
  openMaintenanceSheet: MaintenanceForms["openMaintenanceSheet"];
  setMonth: (month: string) => void;
  carName: string;
  carLabel?: string;
  carOdometerKm: number;
  isOnline: boolean;
  fuelStats?: FuelStats;
  tankVolumeLiters?: number | null;
  recentExpenses?: Expense[];
}

export function ExpenseForm({
  sheets, expenses, openMaintenanceSheet, setMonth, carName, carLabel, carOdometerKm, isOnline,
  fuelStats, tankVolumeLiters, recentExpenses, prepareEntry,
}: ExpenseFormProps) {
  const { readOnly } = useGarageAccess();
  const { expenseSheet, setExpenseSheet, expenseBack } = sheets;
  const {
    receiptPicker, recovery, pausedExpense, setPausedExpense,
    handleOpenAddExpense, handleOpenEditExpense,
    handleExpenseSaved, handleExpenseDeleted, showToast,
  } = expenses;
  return (
    <>
      {!readOnly && <input hidden ref={receiptPicker} type="file" aria-label={t("PassportPrint.receipt")}
        accept="image/jpeg,image/png,image/webp,application/pdf" onChange={event => {
          const file = event.currentTarget.files?.[0];
          event.currentTarget.value = "";
          if (file) handleOpenAddExpense("fuel", false, undefined, file, "full");
        }} />}
      {recovery && <Suspense fallback={null}>
        <ExpenseRecovery key={recovery.entry.idempotencyKey} {...recovery} />
      </Suspense>}
      {/* Prepare the form on the Expenses tab so iOS can focus it inside the tap. */}
      {(expenseSheet || prepareEntry) && <Suspense fallback={expenseSheet &&
        <Sheet open loadingFallback title={expenseSheet.mode === "add" ? t("ExpenseSheet.newExpense") : t("ExpenseSheet.editExpense")}
          leftAction={<button type="button" className="sheet-nav-btn left" onClick={() => setExpenseSheet(null)}>{t("LazySheet.close")}</button>}
          onClose={() => setExpenseSheet(null)}>
          <p role="status">{t("LazySheet.loading")}</p>
        </Sheet>}>
        <ExpenseSheet
          onVisit={expense => openMaintenanceSheet({ kind: "ownership", section: "visit", expense })}
          paused={pausedExpense}
          setPaused={setPausedExpense}
          onEdit={handleOpenEditExpense}
          back={expenseBack}
          onOpen={setExpenseSheet}
          sheetState={expenseSheet}
          carOdometerKm={carOdometerKm}
          carName={carName}
          carLabel={carLabel}
          fuelStats={fuelStats}
          tankVolumeLiters={tankVolumeLiters}
          recentExpenses={recentExpenses}
          onClose={() => setExpenseSheet(null)}
          onSaved={handleExpenseSaved}
          onQueued={(operation) => {
            setExpenseSheet(null);
            setMonth(operation.date.slice(0, 7));
            showToast({
              message: isOnline
                ? t("R5Capture.savedRetry")
                : t("R5Capture.savedOffline"),
            }, 3600);
          }}
          onDeleted={handleExpenseDeleted}
          onNotify={(message) => showToast({ message })}
        />
      </Suspense>}
    </>
  );
}
