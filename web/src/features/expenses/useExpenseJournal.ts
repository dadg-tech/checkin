import { useCallback, useMemo, useState } from "react";
import type { ExpenseCategory } from "@shared/types";
import { isConnectionError } from "../../lib/api.ts";
import { currentMonthIso } from "../../lib/date.ts";
import { useExpenseQuery, useExpensesQuery, useSummaryQuery, useTemplatesQuery } from "../../lib/queries.ts";
import type { TabId } from "../../lib/tab-memory.ts";

export function useExpenseJournal(tab: TabId, isOnline = true) {
  const [month, setMonth] = useState<string>(() => currentMonthIso());
  const [journalCategory, setJournalCategory] = useState<ExpenseCategory | undefined>(undefined);
  const [historyOpen, setHistoryOpen] = useState(false);
  const showHistory = tab === "journal" && historyOpen;
  const [linkedExpenseId, setLinkedExpenseId] = useState<number | null>(null);
  // Keep the lazy sheet mounted after the first visit so closing can animate.
  const [templatesState, setTemplatesState] = useState<"initial" | "open" | "closed">("initial");
  const [templateEditId, setTemplateEditId] = useState<number | undefined>(undefined);
  const templatesSheetOpen = templatesState === "open";
  const openTemplates = useCallback((templateId?: number) => {
    setTemplateEditId(templateId);
    setTemplatesState("open");
  }, []);
  const closeTemplates = useCallback(() => {
    setTemplateEditId(undefined);
    setTemplatesState(state => state === "open" ? "closed" : state);
  }, []);

  const overviewMonth = currentMonthIso();
  const isJournalTabOpen = tab === "journal" && !historyOpen;
  const needsFullMonth = isJournalTabOpen || tab === "expenses";
  const expensesQuery = useExpensesQuery(month, needsFullMonth);
  const linkedExpenseQuery = useExpenseQuery(linkedExpenseId);
  const summaryQuery = useSummaryQuery(month, needsFullMonth);
  const overviewSummaryQuery = useSummaryQuery(overviewMonth, tab === "overview" || tab === "car");
  // The home screen shows favorite presets as 1-tap chips, so warm them there too.
  const templatesQuery = useTemplatesQuery(templatesSheetOpen || (tab === "overview" && isOnline));
  const availableLatest = summaryQuery.data?.availableMonths[0];
  const maxMonth =
    [overviewMonth, month, availableLatest]
      .filter((value): value is string => Boolean(value))
      .sort()
      .at(-1) ?? overviewMonth;
  const connectionIssue =
    (needsFullMonth && (isConnectionError(expensesQuery.error) || isConnectionError(summaryQuery.error))) ||
    (tab === "overview" && isConnectionError(overviewSummaryQuery.error)) ||
    (tab === "car" && isConnectionError(overviewSummaryQuery.error)) ||
    (templatesSheetOpen && isConnectionError(templatesQuery.error));

  return useMemo(() => ({
    month, setMonth, overviewMonth, maxMonth, journalCategory, setJournalCategory,
    showHistory, setHistoryOpen, isJournalTabOpen, linkedExpenseId, setLinkedExpenseId,
    templatesSheetOpen, templatesSheetEverOpened: templatesState !== "initial", templateEditId, openTemplates, closeTemplates,
    expensesQuery, linkedExpenseQuery, summaryQuery, overviewSummaryQuery, templatesQuery, connectionIssue,
  }), [
    month, overviewMonth, maxMonth, journalCategory, showHistory, isJournalTabOpen, linkedExpenseId,
    templatesSheetOpen, templatesState, templateEditId, openTemplates, closeTemplates,
    expensesQuery, linkedExpenseQuery, summaryQuery, overviewSummaryQuery, templatesQuery, connectionIssue,
  ]);
}
