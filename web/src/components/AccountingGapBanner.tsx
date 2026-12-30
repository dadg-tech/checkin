import { t } from "../lib/i18n.ts";
import { useEffect, useId, useState } from "react";
import type { Expense, OdometerReading } from "@shared/types";
import { detectAccountingGaps, type AccountingGap } from "../lib/accounting-gaps.ts";
import { formatDateRu, todayIso } from "../lib/date.ts";
import { formatOdometerKm } from "../lib/money.ts";
import "./AccountingGapBanner.css";

function gapStorageKey(carId: number): string {
  return `checkin:accounting-gap:${carId}`;
}

function readDismissedGapKey(carId: number): string | null {
  try {
    return window.localStorage.getItem(gapStorageKey(carId));
  } catch {
    return null;
  }
}

function writeDismissedGapKey(carId: number, gapKey: string): void {
  try {
    window.localStorage.setItem(gapStorageKey(carId), gapKey);
  } catch {
    // Storage may be unavailable in the WebView.
  }
}

function gapCopy(gap: AccountingGap, referenceYear: number): { title: string; body: string } {
  if (gap.kind === "odometer_without_fuel") {
    return {
      title: t("AccountingGapBanner.possibleGapInFuelRecords"),
      body:
        `${t("AccountingGapBanner.theOdometerIncreasedBy")} ${formatOdometerKm(gap.deltaKm)} ${t("AccountingGapBanner.from")} ${formatDateRu(gap.fromDate, referenceYear)}` +
        ` ${t("AccountingGapBanner.to")} ${formatDateRu(gap.toDate, referenceYear)}, ${t("AccountingGapBanner.butNoFillUpsWereRecordedDuringThis")}` +
        t("AccountingGapBanner.checkYourReceiptsOrStatement"),
    };
  }
  return {
    title: t("AccountingGapBanner.noRecentExpenses"),
    body:
      `${t("AccountingGapBanner.lastExpenseRecordedOn")} ${formatDateRu(gap.lastDate, referenceYear)} — ${gap.daysSinceLast} ${t("AccountingGapBanner.daysAgo")}` +
      t("AccountingGapBanner.addRecentExpensesOrImportAStatementTo"),
  };
}

export function AccountingGapBanner({
  carId,
  expenses,
  readings,
  historyTruncated = false,
  onOpenBank,
  onAddExpense,
}: {
  carId: number;
  expenses?: Expense[];
  readings?: OdometerReading[];
  historyTruncated?: boolean;
  onOpenBank?: () => void;
  onAddExpense?: () => void;
}) {
  const headingId = useId();
  const [dismissedKey, setDismissedKey] = useState<string | null>(() => readDismissedGapKey(carId));

  useEffect(() => {
    setDismissedKey(readDismissedGapKey(carId));
  }, [carId]);

  const today = todayIso();
  const gap = detectAccountingGaps({
    expenses: expenses ?? [],
    readings: readings ?? [],
    today,
    historyTruncated,
  });

  if (!gap || dismissedKey === gap.key) return null;

  const copy = gapCopy(gap, Number(today.slice(0, 4)));
  function dismiss() {
    if (!gap) return;
    writeDismissedGapKey(carId, gap.key);
    setDismissedKey(gap.key);
  }

  return (
    <section className="accounting-gap-banner grid gap-2 min-w-0 wrap-anywhere" aria-labelledby={headingId} role="status">
      <div className="accounting-gap-head flex items-center gap-2 min-w-0">
        <span className="accounting-gap-dot" aria-hidden="true" />
        <h3 id={headingId} className="accounting-gap-title">{copy.title}</h3>
      </div>
      <p className="accounting-gap-body tnum">{copy.body}</p>
      <div className="accounting-gap-actions flex flex-wrap items-center gap-2">
        {onOpenBank ? (
          <button type="button" className="accounting-gap-btn accounting-gap-primary" onClick={onOpenBank}>
            {t("AccountingGapBanner.importStatement")}
          </button>
        ) : null}
        {onAddExpense ? (
          <button type="button" className="accounting-gap-btn accounting-gap-secondary" onClick={onAddExpense}>
            {t("AccountingGapBanner.addExpense")}
          </button>
        ) : null}
        <button type="button" className="accounting-gap-btn accounting-gap-ghost" onClick={dismiss}>
          {t("AccountingGapBanner.dismiss")}
        </button>
      </div>
    </section>
  );
}
