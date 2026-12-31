import { useMemo } from "react";
import type { Expense, MonthlySummaryResponse } from "@shared/types";
import { t } from "../lib/i18n.ts";
import { AnimatedMoney } from "../ui/Number.tsx";
import { moneyCategories, moneyDay, moneyOperationCount, signedMoneyAmount } from "./MoneyData.ts";
import { Glyph } from "./ui.tsx";

export function HomeMonthCard({ month, spending, currency, today, latestExpense, emptyMonth, onOpenMonth, onOpenExpense, onOpenJournal }: {
  month?: MonthlySummaryResponse;
  spending?: number;
  currency: string;
  today: string;
  latestExpense?: Expense;
  emptyMonth: boolean;
  onOpenMonth: () => void;
  onOpenExpense: (expense: Expense, opener: HTMLButtonElement) => void;
  onOpenJournal: () => void;
}) {
  const latestCategory = latestExpense ? moneyCategories[latestExpense.category] : undefined;
  const topCategories = useMemo(() => {
    const list = (month?.byCategory ?? []).filter(item => item.totalKopecks > 0);
    return [...list].sort((a, b) => b.totalKopecks - a.totalKopecks).slice(0, 3);
  }, [month?.byCategory]);
  const maxCategoryTotal = topCategories[0]?.totalKopecks || 1;

  return <section className="home-month-card" aria-label={t("ExpensesTab.monthlyTotal")}>
    <button type="button" className="home-month-head" onClick={onOpenMonth}>
      <span className="home-month-head-copy">
        <span className="home-month-title">{t("ExpensesTab.monthlyTotal")}</span>
        <span className="home-month-sub">
          {spending === undefined ? t("Home.noData") : <AnimatedMoney kopecks={spending} currency={currency} />}
          {month && month.entryCount > 0 && <> · {moneyOperationCount(month.entryCount)}</>}
        </span>
      </span>
      {topCategories.length > 0
        ? <span className="home-month-bars" aria-hidden="true">
            {topCategories.map(item => {
              const cat = moneyCategories[item.category];
              const height = Math.round(28 + (item.totalKopecks / maxCategoryTotal) * 18);
              return <span className="home-month-bar" key={item.category} data-category={item.category} style={{ height: `${height}px` }}>
                <Glyph name={cat.glyph} className="sm" />
              </span>;
            })}
          </span>
        : <span className="home-month-total"><Glyph name="chevron-right" className="sm" /></span>}
    </button>
    {latestExpense && latestCategory
      ? <button type="button" className="home-month-latest" onClick={event => onOpenExpense(latestExpense, event.currentTarget)}>
          <span className="home-month-latest-ico" style={{ color: latestCategory.color }}><Glyph name={latestCategory.glyph} /></span>
          <span className="home-month-latest-copy">
            <span className="home-month-latest-title">{latestExpense.comment || latestCategory.label}</span>
            <span className="home-month-latest-date">{moneyDay(latestExpense.date, today, latestExpense.datePrecision)}</span>
          </span>
          <AnimatedMoney kopecks={signedMoneyAmount(latestExpense)} currency={latestExpense.ledgerCurrency ?? currency} />
        </button>
      : emptyMonth && <button type="button" className="home-month-latest home-month-empty" data-route-opener="empty-journal" onClick={onOpenJournal}>
          <span className="home-month-latest-title">{t("Home.noEntriesThisMonth")}</span>
          <Glyph name="chevron-right" className="sm" />
        </button>}
  </section>;
}
