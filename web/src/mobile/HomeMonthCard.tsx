import { useMemo } from "react";
import type { Expense, MonthlySummaryResponse } from "@shared/types";
import { t } from "../lib/i18n.ts";
import { AnimatedMoney } from "../ui/Number.tsx";
import { moneyCategories, moneyDay, moneyOperationCount, signedMoneyAmount } from "./MoneyData.ts";
import { Glyph } from "./ui.tsx";

export function HomeMonthCard({ month, spending, currency, today, latestExpense, recentExpenses, emptyMonth, onOpenMonth, onOpenExpense, onOpenJournal }: {
  month?: MonthlySummaryResponse;
  spending?: number;
  currency: string;
  today: string;
  latestExpense?: Expense;
  recentExpenses?: Expense[];
  emptyMonth: boolean;
  onOpenMonth: () => void;
  onOpenExpense: (expense: Expense, opener: HTMLButtonElement) => void;
  onOpenJournal: () => void;
}) {
  const recent = latestExpense ? [latestExpense, ...(recentExpenses ?? []).filter(item => item.id !== latestExpense.id).slice(0, 2)] : [];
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
    {recent.length > 0
      ? <section aria-label={t("OverviewTab.recentTransactions")}>
        {recent.map((item, index) => {
          const category = moneyCategories[item.category];
          return <button key={item.id} type="button" className={index ? "home-month-recent" : "home-month-latest"}
            onClick={event => onOpenExpense(item, event.currentTarget)}>
            <span className={index ? "home-month-recent-ico" : "home-month-latest-ico"} style={{ color: category.color }}><Glyph name={category.glyph} /></span>
            <span className="home-month-latest-copy">
              <span className="home-month-latest-title">{item.comment || category.label}</span>
              <span className="home-month-latest-date">{moneyDay(item.date, today, item.datePrecision)}</span>
            </span>
            <AnimatedMoney kopecks={signedMoneyAmount(item)} currency={item.ledgerCurrency ?? currency} />
          </button>;
        })}
        </section>
      : emptyMonth && <button type="button" className="home-month-latest home-month-empty" data-route-opener="empty-journal" onClick={onOpenJournal}>
          <span className="home-month-latest-title">{t("Home.noEntriesThisMonth")}</span>
          <Glyph name="chevron-right" className="sm" />
        </button>}
  </section>;
}
