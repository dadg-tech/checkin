import { VirtualRows, type RowMeasurement } from "../ui/VirtualRows.tsx";
import { t } from "../lib/i18n.ts";
import { EmptyExpenseActions, type EmptyExpenseActionsProps } from "./EmptyExpenseActions.tsx";
import type { SummarySnapshot } from "../lib/queries.ts";
import { useTabFilter } from "../lib/tab-memory.ts";
import { useOptionalWorkspaceSession } from "../lib/workspace-session.ts";
import { memo, useEffect, useMemo, useRef, useState } from "react";
import type { Expense, ExpenseCategory, ServiceLog } from "@shared/types";
import { getErrorMessage } from "../lib/api.ts";
import { useGarageAccess } from "../lib/garage-access.tsx";
import { CATEGORIES, getCategoryMeta } from "../lib/categories.ts";
import { useOfflineQueue } from "../lib/offline-queue-context.tsx";
import type { OfflineOperation } from "../lib/offline-queue-model.ts";
import { formatDateRu, todayIso, yesterdayIso } from "../lib/date.ts";
import { buildBotDeepLink } from "../lib/garage-link.ts";
import { formatKopecks, formatLiters, formatOdometerKm } from "../lib/money.ts";
import type { OnboardingRole } from "../lib/onboarding.ts";
import { useSearchQuery } from "../lib/queries.ts";
import { ExpenseRow, ServiceLogRow } from "./ExpenseRow.tsx";
import { Icon, TelegramIcon } from "../ui/Icon.tsx";
import { MonthPicker } from "./MonthPicker.tsx";
import { TelegramLink } from "./TelegramLink.tsx";
import "./JournalTab.css";

const FILTERS = [
  { id: "all", label: t("JournalTab.all") },
  { id: "jobs", label: t("JournalTab.workOrders") },
  ...CATEGORIES,
] as const;

interface JournalTabProps extends EmptyExpenseActionsProps {
  carId: number;
  month: string;
  maxMonth: string;
  referenceYear: number;
  expenses: Expense[] | undefined;
  serviceLogs: ServiceLog[] | undefined;
  summary: SummarySnapshot | undefined;
  isLoading: boolean;
  expensesError: unknown;
  serviceLogsLoading: boolean;
  serviceLogsError: unknown;
  isOffline: boolean;
  selectedCategory: ExpenseCategory | undefined;
  onSelectCategory: (category: ExpenseCategory | undefined) => void;
  onChangeMonth: (month: string) => void;
  onEditExpense: (expense: Expense) => void;
  onOpenServiceLog: (log: ServiceLog) => void;
  onOpenHistory: () => void;
  role?: OnboardingRole;
  botUsername?: string;
  onRetry: () => void;
}

type JournalEntry =
  | { kind: "expense"; id: number; date: string; createdAt: string; expense: Expense }
  | { kind: "serviceLog"; id: number; date: string; createdAt: string; log: ServiceLog }
  | { kind: "localExpense"; id: number; date: string; createdAt: string; operation: OfflineOperation };

function groupJournalEntriesByDate(
  expenses: readonly Expense[],
  serviceLogs: readonly ServiceLog[],
  localOperations: readonly OfflineOperation[] = [],
): Array<{ date: string; entries: JournalEntry[] }> {
  const byDate = new Map<string, JournalEntry[]>();

  for (const expense of expenses) {
    const list = byDate.get(expense.date) ?? [];
    list.push({
      kind: "expense",
      id: expense.id,
      date: expense.date,
      createdAt: expense.createdAt,
      expense,
    });
    byDate.set(expense.date, list);
  }

  for (const operation of localOperations) {
    const list = byDate.get(operation.date) ?? [];
    list.push({
      kind: "localExpense",
      id: -operation.seq,
      date: operation.date,
      createdAt: new Date(operation.createdAt).toISOString(),
      operation,
    });
    byDate.set(operation.date, list);
  }

  for (const log of serviceLogs) {
    const list = byDate.get(log.doneDate) ?? [];
    list.push({
      kind: "serviceLog",
      id: log.id,
      date: log.doneDate,
      createdAt: log.createdAt,
      log,
    });
    byDate.set(log.doneDate, list);
  }

  return Array.from(byDate.entries())
    .sort(([dateA], [dateB]) => dateB.localeCompare(dateA))
    .map(([date, entries]) => ({
      date,
      entries: entries.sort((a, b) => b.createdAt.localeCompare(a.createdAt) || b.id - a.id),
    }));
}

function LocalExpenseRow({ operation, referenceYear, measurement }: { operation: OfflineOperation; referenceYear: number; measurement?: RowMeasurement }) {
  if (operation.payload.kind !== "fuel" && operation.payload.kind !== "expense") return null;
  const body = operation.payload.body;
  const status = operation.state.status === "failed" ? "failed" : "pending";
  const details = [
    body.liters != null ? formatLiters(body.liters) : null,
    body.odometerKm != null ? formatOdometerKm(body.odometerKm) : null,
    body.comment?.trim() || null,
  ].filter(Boolean).join(" · ");
  return (
    <div
      {...measurement}
      className="ios-row operation-row offline-local-row"
      data-status={status}
      role="group"
      aria-label={`${t("JournalTab.localEntry")} ${getCategoryMeta(body.category).label}${body.comment ? `, ${body.comment}` : ""}`}
    >
      <span className="row-left flex items-center min-w-0">
        <span className="row-glyph" data-category={body.category}>
          <Icon name={body.category} size={20} />
        </span>
        <span className="row-text min-w-0 wrap-anywhere">
          <span className="row-title">{getCategoryMeta(body.category).label}</span>
          <span className="row-sub">
            <span className="offline-queue-status" data-status={status}>
              {status === "failed" ? t("JournalTab.failedToSend") : t("JournalTab.pending")}
            </span>
            {details ? ` · ${details}` : ""}
          </span>
          {operation.state.status === "failed" ? (
            <span className="offline-queue-reason">{operation.state.message}</span>
          ) : (
            <span className="sr-only">{t("JournalTab.date")} {formatDateRu(operation.date, referenceYear)}</span>
          )}
        </span>
      </span>
      <span className="row-right flex items-center gap-2">
        <span className="row-amount tnum">{formatKopecks(body.amountKopecks)}</span>
      </span>
    </div>
  );
}

function ExpenseOperationRow(props: Parameters<typeof ExpenseRow>[0]) {
  const { canChangeRecord } = useGarageAccess();
  const action = canChangeRecord(props.expense.createdBy) ? "ExpenseSheet.editRecord" : "ExpenseSheet.viewExpense";
  return <ExpenseRow {...props} actionLabel={t(action)} />;
}

const JournalDays = memo(function JournalDays({
  groupedDays, referenceYear, onEditExpense, onOpenServiceLog,
}: Pick<JournalTabProps, "referenceYear" | "onEditExpense" | "onOpenServiceLog"> & {
  groupedDays: ReturnType<typeof groupJournalEntriesByDate>;
}) {
  const today = todayIso();
  const yesterday = yesterdayIso();
  return <VirtualRows items={groupedDays} threshold={12} itemKey={group => group.date} estimate={group => 48 + group.entries.length * 78}>
    {(group, section) => <section
      {...section}
      className="section-block"
      aria-labelledby={`journal-date-${group.date}`}
    >
      <div className="section-head flex items-center justify-between gap-2 flex-wrap">
        <h2 id={`journal-date-${group.date}`} className="journal-date-heading">
          <time dateTime={group.date}>
            {group.date === today && t("JournalTab.today")}
            {group.date === yesterday && t("JournalTab.yesterday")}
            {group.date === today || group.date === yesterday
              ? <span> · {formatDateRu(group.date, referenceYear)}</span>
              : formatDateRu(group.date, referenceYear)}
          </time>
        </h2>
      </div>
      <div className="ios-group">
        <VirtualRows items={group.entries} itemKey={entry => `${entry.kind}-${entry.id}`} estimate={() => 78}>
          {(entry, row) =>
          entry.kind === "expense" ? (
            <ExpenseOperationRow
              measurement={row}
              expense={entry.expense}
              referenceYear={referenceYear}
              groupedByDate
              onSelect={onEditExpense}
            />
          ) : entry.kind === "localExpense" ? (
            <LocalExpenseRow measurement={row} operation={entry.operation} referenceYear={referenceYear} />
          ) : (
            <ServiceLogRow
              measurement={row}
              log={entry.log}
              referenceYear={referenceYear}
              groupedByDate
              onSelect={onOpenServiceLog}
            />
          )}
        </VirtualRows>
      </div>
    </section>}
  </VirtualRows>;
});

export function JournalTab({
  carId,
  month,
  maxMonth,
  referenceYear,
  expenses,
  serviceLogs,
  summary,
  isLoading,
  expensesError,
  serviceLogsLoading,
  serviceLogsError,
  isOffline,
  selectedCategory,
  onSelectCategory,
  onChangeMonth,
  onEditExpense,
  onOpenServiceLog,
  onOpenHistory,
  role,
  botUsername,
  onOpenReceipt,
  onOpenBank,
  onOpenLastOrder,
  onAddExpense,
  onRetry,
}: JournalTabProps) {
  const compact = useOptionalWorkspaceSession()?.platform === "mobile";
  const [searchInput, setSearchInput] = useTabFilter("search", "");
  const term = searchInput.trim();
  const [debouncedQuery, setDebouncedQuery] = useState(term);
  const [jobsOnly, setJobsOnly] = useTabFilter("jobsOnly", false);
  const queue = useOfflineQueue();
  const activeFilter = selectedCategory ?? (jobsOnly ? "jobs" : "all");
  const showServiceLogsOnly = activeFilter === "jobs";
  const search = useRef<HTMLInputElement>(null);

  function clearSearch() {
    setSearchInput("");
    setDebouncedQuery("");
    search.current?.focus();
  }

  function selectFilter(id: typeof FILTERS[number]["id"]) {
    setJobsOnly(id === "jobs");
    onSelectCategory(id === "all" || id === "jobs" ? undefined : id);
  }

  useEffect(() => {
    if (term === debouncedQuery) return;
    const timer = window.setTimeout(() => setDebouncedQuery(term), 180);
    return () => window.clearTimeout(timer);
  }, [term, debouncedQuery]);

  useEffect(() => {
    if (selectedCategory !== undefined) {
      setJobsOnly(false);
    }
  }, [selectedCategory, setJobsOnly]);

  const isSearching = term !== "";
  // Unsubscribe from the old result immediately, including during the debounce.
  const ready = isSearching && term === debouncedQuery;
  const searchQuery = useSearchQuery(
    {
      q: ready ? term : undefined,
      category: selectedCategory,
      type: showServiceLogsOnly ? "service_logs" : undefined,
    },
    ready,
  );

  const foundExpenses = (showServiceLogsOnly ? undefined : searchQuery.data?.expenses) ?? [];
  const foundLogs = (selectedCategory ? undefined : searchQuery.data?.serviceLogs) ?? [];
  const resultCount = [
    foundExpenses.length > 0 && `${t("JournalTab.expenses")} ${foundExpenses.length}`,
    foundLogs.length > 0 && `${t("JournalTab.repairs")} ${foundLogs.length}`,
  ].filter(Boolean).join(", ");

  const localExpenses = useMemo(() => {
    if (isSearching || showServiceLogsOnly) return [];
    return queue.operations.filter((operation) =>
      operation.carId === carId &&
      (operation.payload.kind === "fuel" || operation.payload.kind === "expense") &&
      operation.state.status !== "synced" &&
      operation.date.startsWith(month) &&
      (selectedCategory === undefined || operation.payload.body.category === selectedCategory));
  }, [queue.operations, carId, isSearching, showServiceLogsOnly, month, selectedCategory]);

  const { groupedDays, categoryTotal } = useMemo(() => {
    if (isSearching) return { groupedDays: [], categoryTotal: 0 };
    // The same car/month summary already includes confirmed writes. Never
    // use this partial list for search, category totals or the query cache.
    const recent = summary?.month === month ? summary.recentExpenses : undefined;
    const monthExpenses = expenses ?? recent ?? [];
    const filteredExpenses = showServiceLogsOnly
      ? []
      : selectedCategory !== undefined
        ? monthExpenses.filter((expense) => expense.category === selectedCategory)
        : monthExpenses;
    const filteredLogs = selectedCategory === undefined
      ? serviceLogs?.filter((log) => log.doneDate.startsWith(month)) ?? []
      : [];
    return {
      groupedDays: groupJournalEntriesByDate(filteredExpenses, filteredLogs, localExpenses),
      categoryTotal: selectedCategory === undefined
        ? 0
        : filteredExpenses.reduce((sum, item) => sum + item.amountKopecks, 0),
    };
  }, [expenses, serviceLogs, month, selectedCategory, showServiceLogsOnly, isSearching, summary, localExpenses]);

  const loading = (!showServiceLogsOnly && isLoading) || (!selectedCategory && serviceLogsLoading);
  const expensesFailed = !showServiceLogsOnly && (Boolean(expensesError) || (isOffline && !expenses));
  const jobsFailed = !selectedCategory && (Boolean(serviceLogsError) || (isOffline && !serviceLogs));
  const unavailable = expensesFailed && jobsFailed ? t("JournalTab.entries") : jobsFailed ? t("JournalTab.repairsAndService2") : t("JournalTab.expenses2");
  const loadError = expensesFailed || jobsFailed;
  const monthSummary = summary?.month === month ? summary : undefined;
  const monthRightText = showServiceLogsOnly
    ? undefined
    : selectedCategory === undefined
      ? (monthSummary ? formatKopecks(monthSummary.overviewTotalKopecks ?? monthSummary.totalKopecks) : undefined)
      : expenses ? formatKopecks(categoryTotal) : monthSummary
        ? formatKopecks(monthSummary.byCategory.find(({ category }) => category === selectedCategory)?.totalKopecks ?? 0)
        : undefined;
  const searchUnavailable = ready && (isOffline || searchQuery.isError || searchQuery.isPaused);
  const searchHasData = searchQuery.data !== undefined;
  const picker = <MonthPicker month={month} maxMonth={maxMonth} availableMonths={summary?.availableMonths}
    onChange={onChangeMonth} rightText={compact ? undefined : monthRightText} />;

  return (
    <div className="journal-layout">
      <div className="journal-controls gap-2">
        <div className="journal-search-row grid gap-2">
          <div className="search-bar-wrap flex items-center gap-2">
            <Icon name="search" size={18} />
            <label htmlFor="journal-search" className="sr-only">
              {t("JournalTab.searchExpensesAndRepairs")}
            </label>
            <input
              id="journal-search"
              ref={search}
              enterKeyHint="search"
              type="search"
              className="search-bar-input min-w-0 min-h-tap"
              placeholder={t("JournalTab.expensesAndRepairs")}
              value={searchInput}
              onChange={(e) => setSearchInput(e.target.value)}
            />
            {searchInput ? (
              <button
                type="button"
                className="search-clear-btn grid place-items-center"
                aria-label={t("JournalTab.clearSearch")}
                onClick={clearSearch}
              >
                <Icon name="close" size={16} />
              </button>
            ) : null}
          </div>
          <button type="button" className="journal-history-open flex items-center justify-center gap-2" aria-label={t("JournalTab.vehicleHistory")}
            title={t("JournalTab.vehicleHistory")} onClick={onOpenHistory}>
            <Icon name="history" size={21} />
            <span>{t("JournalTab.history")}</span>
          </button>
        </div>

        {compact && !isSearching && picker}
        <label className="journal-filter flex flex-wrap items-center">
          <span>{t("JournalTab.filterByCategory")}</span>
          <select value={activeFilter} onChange={(event) => {
            const option = FILTERS.find(({ id }) => id === event.target.value);
            if (option) selectFilter(option.id);
          }}>
            {FILTERS.map(({ id, label }) => <option key={id} value={id}>{label}</option>)}
          </select>
        </label>
      </div>

      <div className="journal-main">
        {isSearching ? (
          <>
            {searchUnavailable && (
              <div className="journal-notice flex flex-wrap items-center wrap-anywhere" role="status">
                <div>
                  <strong>{isOffline || searchQuery.isPaused ? t("JournalTab.searchUnavailableOffline") : t("JournalTab.searchFailed")}</strong>
                  <p>{searchHasData ? t("JournalTab.showingSavedSearch") : isOffline || searchQuery.isPaused
                    ? t("JournalTab.searchWillResumeWhenYouReconnect")
                    : getErrorMessage(searchQuery.error)}</p>
                </div>
                {!isOffline && !searchQuery.isPaused && (
                  <button type="button" className="empty-cta" onClick={() => void searchQuery.refetch()}>
                    {t("JournalTab.retry")}
                  </button>
                )}
              </div>
            )}
            {searchUnavailable && !searchHasData ? null : !ready || searchQuery.isLoading ? (
              <div className="search-summary-row flex flex-wrap items-center gap-2" role="status">{t("JournalTab.searchingAllDates")}</div>
            ) : !foundExpenses.length && !foundLogs.length ? (
              <div className="ios-group">
                <div className="empty-state">
                  <Icon name="search" size={28} />
                  <div className="empty-state-title" role="status">{t("JournalTab.noEntriesFound")}</div>
                  <div className="empty-state-sub">
                    {activeFilter === "all"
                      ? t("JournalTab.checkTheSpellingOrTryAnotherSearch")
                      : t("JournalTab.trySearchingAllCategories")}
                  </div>
                  {activeFilter === "all" ? (
                    <button type="button" className="empty-cta" onClick={() => {
                      search.current?.focus();
                      search.current?.select();
                    }}>{t("JournalTab.editSearch")}</button>
                  ) : (
                    <button type="button" className="empty-cta" onClick={() => selectFilter("all")}>{t("JournalTab.clearFilter")}</button>
                  )}
                </div>
              </div>
            ) : (
              <>
                <div className="search-summary-row flex flex-wrap items-center gap-2" role="status">
                  <span className="summary-caption">
                    {t("JournalTab.found")} {resultCount} {t("JournalTab.acrossAllDates")}
                  </span>
                  {foundExpenses.length > 0 && searchQuery.data && (
                    <span className="month-summary-badge tnum">
                      <small>{t("JournalTab.total")}</small>
                      <span>{formatKopecks(Number(searchQuery.data.totalExpenseKopecks) || 0)}</span>
                    </span>
                  )}
                </div>
                {foundExpenses.length > 0 && (
                  <section className="section-block" aria-labelledby="search-expenses-heading">
                    <div className="section-head flex items-center justify-between gap-2 flex-wrap">
                      <h2 id="search-expenses-heading" className="section-title">{t("JournalTab.expenses3")}</h2>
                    </div>
                    <div className="ios-group">
                      <VirtualRows items={foundExpenses} itemKey={item => item.id} estimate={() => 78}>
                        {(expense, row) => (
                        <ExpenseOperationRow
                          measurement={row}
                          expense={expense}
                          referenceYear={referenceYear}
                          onSelect={onEditExpense}
                        />
                        )}
                      </VirtualRows>
                    </div>
                  </section>
                )}
                {foundLogs.length > 0 && (
                  <section className="section-block" aria-labelledby="search-repairs-heading">
                    <div className="section-head flex items-center justify-between gap-2 flex-wrap">
                      <h2 id="search-repairs-heading" className="section-title">{t("JournalTab.repairsAndService3")}</h2>
                    </div>
                    <div className="ios-group">
                      <VirtualRows items={foundLogs} itemKey={item => item.id} estimate={() => 78}>
                        {(log, row) => (
                        <ServiceLogRow
                          measurement={row}
                          log={log}
                          referenceYear={referenceYear}
                          onSelect={onOpenServiceLog}
                        />
                        )}
                      </VirtualRows>
                    </div>
                  </section>
                )}
              </>
            )}
          </>
        ) : (
          <>
            {compact ? monthRightText && <div className="mobile-journal-summary">
              <span>{t("MonthPicker.total")}</span><b className="tnum">{monthRightText}</b>
            </div> : picker}

            {loadError ? (
              <div className="journal-notice flex flex-wrap items-center wrap-anywhere" role="status">
                <div>
                  <strong>{isOffline
                    ? t("JournalTab.unavailableOffline", { entries: unavailable })
                    : `${t("JournalTab.couldNotRefresh")} ${unavailable}`}</strong>
                  <p>{isOffline
                    ? localExpenses.length > 0
                      ? t("JournalTab.entriesOnThisDeviceWillSyncWhenYou")
                      : t("JournalTab.entriesWillRefreshWhenYouReconnect")
                    : getErrorMessage(expensesFailed ? expensesError : serviceLogsError)}</p>
                </div>
                <button type="button" className="empty-cta" onClick={onRetry}>{t("JournalTab.retry")}</button>
              </div>
            ) : isOffline ? <p className="journal-notice flex flex-wrap items-center wrap-anywhere" role="status">{t("JournalTab.showingSavedEntries")}</p> : null}

            {groupedDays.length > 0 ? (
              <JournalDays
                groupedDays={groupedDays}
                referenceYear={referenceYear}
                onEditExpense={onEditExpense}
                onOpenServiceLog={onOpenServiceLog}
              />
            ) : loadError ? null : (
              <div className="ios-group">
                {loading ? (
                  <div className="empty-state">
                    <div className="empty-state-sub" role="status">{t("JournalTab.loadingEntries")}</div>
                  </div>
                ) : showServiceLogsOnly ? (
                  <div className="empty-state">
                    <Icon name="checklist" size={28} />
                    <div className="empty-state-title" role="status">{t("JournalTab.noRepairsOrServiceThisMonth")}</div>
                    <div className="empty-state-sub">
                      {t("JournalTab.changeTheMonthOrClearTheFilter")}
                    </div>
                    <button
                      type="button"
                      className="empty-cta"
                      onClick={() => selectFilter("all")}
                    >
                      {t("JournalTab.showAll")}
                    </button>
                  </div>
                ) : selectedCategory !== undefined ? (
                  <div className="empty-state">
                    <Icon name={selectedCategory} size={28} />
                    <div className="empty-state-title" role="status">{t("JournalTab.noEntriesInThisCategory")}</div>
                    <div className="empty-state-sub">
                      {t("JournalTab.changeTheMonthOrChooseADifferentCategory")}
                    </div>
                    <button
                      type="button"
                      className="empty-cta"
                      onClick={() => selectFilter("all")}
                    >
                      {t("JournalTab.showAll")}
                    </button>
                  </div>
                ) : (
                  (() => {
                    const effectiveRole: OnboardingRole = role ?? (onAddExpense ? "owner" : "guest");
                    const botUrl = effectiveRole === "owner" ? buildBotDeepLink(botUsername, "receipt", carId) : null;
                    if (effectiveRole === "owner") {
                      return (
                        <div className="empty-state">
                          <Icon name="journal" size={28} />
                          <div className="empty-state-title" role="status">{t("JournalTab.noEntriesThisMonth")}</div>
                          <div className="empty-state-sub">
                            {t("JournalTab.addYourFirstExpenseOrChooseAnotherMonth")}
                          </div>
                          <EmptyExpenseActions
                            onOpenReceipt={onOpenReceipt}
                            onOpenLastOrder={onOpenLastOrder}
                            onOpenBank={onOpenBank}
                            onAddExpense={onAddExpense}
                          />
                          {botUrl && (
                            <TelegramLink href={botUrl} className="onboarding-bot-link inline-flex items-center gap-2 min-h-tap">
                              <TelegramIcon />
                              <span>{t("JournalTab.sendReceiptToTheTelegramBot")}</span>
                              <Icon name="next" size={14} />
                            </TelegramLink>
                          )}
                        </div>
                      );
                    }
                    if (effectiveRole === "editor") {
                      return (
                        <div className="empty-state">
                          <Icon name="journal" size={28} />
                          <div className="empty-state-title" role="status">{t("JournalTab.noEntriesThisMonth")}</div>
                          <div className="empty-state-sub">
                            {t("JournalTab.addAnEntryForThisMonthYouCan")}
                          </div>
                          <EmptyExpenseActions onOpenReceipt={onOpenReceipt} onAddExpense={onAddExpense} />
                        </div>
                      );
                    }
                    return (
                      <div className="empty-state">
                        <Icon name="journal" size={28} />
                        <div className="empty-state-title" role="status">{t("JournalTab.noEntriesThisMonth")}</div>
                        <div className="empty-state-sub">
                          {t("JournalTab.chooseAnotherMonthOrOpenTheVehicleHistory")}
                        </div>
                        <button type="button" className="empty-cta" onClick={onOpenHistory}>
                          {t("JournalTab.vehicleHistory")}
                        </button>
                      </div>
                    );
                  })()
                )}
              </div>
            )}
          </>
        )}
      </div>
    </div>
  );
}
