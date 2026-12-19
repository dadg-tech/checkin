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
      title: "Возможен пробел в учёте заправок",
      body:
        `Одометр вырос на ${formatOdometerKm(gap.deltaKm)} с ${formatDateRu(gap.fromDate, referenceYear)}` +
        ` по ${formatDateRu(gap.toDate, referenceYear)}, но заправки за этот период не записаны.` +
        " Проверьте чеки или выписку.",
    };
  }
  return {
    title: "Давно не было записей о расходах",
    body:
      `Последний расход записан ${formatDateRu(gap.lastDate, referenceYear)} — ${gap.daysSinceLast} дн. назад.` +
      " Добавьте свежие траты или импортируйте выписку, чтобы история не теряла расходы.",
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
    <section className="accounting-gap-banner" aria-labelledby={headingId} role="status">
      <div className="accounting-gap-head">
        <span className="accounting-gap-dot" aria-hidden="true" />
        <h3 id={headingId} className="accounting-gap-title">{copy.title}</h3>
      </div>
      <p className="accounting-gap-body tnum">{copy.body}</p>
      <div className="accounting-gap-actions">
        {onOpenBank ? (
          <button type="button" className="accounting-gap-btn accounting-gap-primary" onClick={onOpenBank}>
            Импортировать выписку
          </button>
        ) : null}
        {onAddExpense ? (
          <button type="button" className="accounting-gap-btn accounting-gap-secondary" onClick={onAddExpense}>
            Записать расход
          </button>
        ) : null}
        <button type="button" className="accounting-gap-btn accounting-gap-ghost" onClick={dismiss}>
          Скрыть
        </button>
      </div>
    </section>
  );
}
