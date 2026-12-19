import { t } from "../lib/i18n.ts";
import { EmptyExpenseActions, type EmptyExpenseActionsProps } from "./EmptyExpenseActions.tsx";
import type { SummarySnapshot } from "../lib/queries.ts";
import { useTabFilter } from "../lib/tab-memory.ts";
import { memo, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { Expense, ExpenseCategory, ServiceLog } from "@shared/types";
import { getErrorMessage } from "../lib/api.ts";
import { CATEGORIES, getCategoryMeta } from "../lib/categories.ts";
import { useOfflineQueue } from "../lib/offline-queue-context.tsx";
import type { OfflineOperation } from "../lib/offline-queue-model.ts";
import { formatDateRu, todayIso, yesterdayIso } from "../lib/date.ts";
import { buildBotDeepLink } from "../lib/garage-link.ts";
import { formatKopecks, formatLiters, formatOdometerKm } from "../lib/money.ts";
import type { OnboardingRole } from "../lib/onboarding.ts";
import { useSearchQuery } from "../lib/queries.ts";
import { ExpenseRow, ServiceLogRow } from "./ExpenseRow.tsx";
import { CategoryIcon, Icon, SearchIcon, TelegramIcon } from "./Icons.tsx";
import { MonthPicker } from "./MonthPicker.tsx";
import { TelegramLink } from "./TelegramLink.tsx";

const FILTERS = [
  { id: "all", label: t("JournalTab.all"), icon: "layers" },
  { id: "jobs", label: t("JournalTab.repairsAndService"), icon: "checklist" },
  ...CATEGORIES.map(({ id, label }) => ({ id, label, icon: id })),
] as const;

interface JournalTabProps extends EmptyExpenseActionsProps {
  carId: number;
  month: string;
  maxMonth: string;
  referenceYear: number;
  expenses: Expense[];
  serviceLogs: ServiceLog[];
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

function LocalExpenseRow({ operation, referenceYear }: { operation: OfflineOperation; referenceYear: number }) {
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
      className="ios-row operation-row offline-local-row"
      data-status={status}
      role="group"
      aria-label={`${t("JournalTab.localEntry")} ${getCategoryMeta(body.category).label}${body.comment ? `, ${body.comment}` : ""}`}
    >
      <span className="row-left">
        <span className="row-glyph" data-category={body.category}>
          <CategoryIcon category={body.category} size={20} />
        </span>
        <span className="row-text">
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
      <span className="row-right">
        <span className="row-amount tnum">{formatKopecks(body.amountKopecks)}</span>
      </span>
    </div>
  );
}

const JournalDays = memo(function JournalDays({
  groupedDays, referenceYear, onEditExpense, onOpenServiceLog,
}: Pick<JournalTabProps, "referenceYear" | "onEditExpense" | "onOpenServiceLog"> & {
  groupedDays: ReturnType<typeof groupJournalEntriesByDate>;
}) {
  const today = todayIso();
  const yesterday = yesterdayIso();
  return groupedDays.map((group) => (
    <section
      key={group.date}
      className="section-block"
      aria-labelledby={`journal-date-${group.date}`}
    >
      <div className="section-head">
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
        {group.entries.map((entry) =>
          entry.kind === "expense" ? (
            <ExpenseRow
              key={`expense-${entry.id}`}
              expense={entry.expense}
              referenceYear={referenceYear}
              groupedByDate
              onSelect={onEditExpense}
            />
          ) : entry.kind === "localExpense" ? (
            <LocalExpenseRow key={`local-${entry.operation.seq}`} operation={entry.operation} referenceYear={referenceYear} />
          ) : (
            <ServiceLogRow
              key={`log-${entry.id}`}
              log={entry.log}
              referenceYear={referenceYear}
              groupedByDate
              onSelect={onOpenServiceLog}
            />
          ),
        )}
      </div>
    </section>
  ));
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
  const [searchInput, setSearchInput] = useTabFilter("search", "");
  const term = searchInput.trim();
  const [debouncedQuery, setDebouncedQuery] = useState(term);
  const [showServiceLogsOnly, setShowServiceLogsOnly] = useTabFilter("jobsOnly", false);
  const queue = useOfflineQueue();
  const filters = useRef<HTMLDivElement>(null);
  const activeFilter = showServiceLogsOnly ? "jobs" : selectedCategory ?? "all";
  const search = useRef<HTMLInputElement>(null);

  function clearSearch() {
    setSearchInput("");
    setDebouncedQuery("");
    search.current?.focus();
  }

  function selectFilter(id: typeof FILTERS[number]["id"]) {
    const next = id === activeFilter ? "all" : id;
    setShowServiceLogsOnly(next === "jobs");
    onSelectCategory(next === "all" || next === "jobs" ? undefined : next);
  }

  function revealActiveFilter() {
    const track = filters.current;
    const active = track?.querySelector<HTMLButtonElement>('[aria-pressed="true"]');
    if (!track || !active || track.scrollWidth <= track.clientWidth) return;
    const bounds = track.getBoundingClientRect();
    const pill = active.getBoundingClientRect();
    if (pill.left >= bounds.left && pill.right <= bounds.right) return;
    // Align to a snap point; a partial reveal would be undone by scroll-snap.
    track.scrollLeft += pill.left - bounds.left;
  }

  function syncFilterOverflow() {
    const track = filters.current;
    if (!track) return;
    const overflow = track.scrollWidth > track.clientWidth + 1;
    track.toggleAttribute("data-more-left", overflow && track.scrollLeft > 1);
    track.toggleAttribute("data-more-right", overflow && track.scrollLeft + track.clientWidth < track.scrollWidth - 1);
  }

  // Reveal the chosen category after returning to a narrow journal without
  // moving its vertical scroll position or taking focus away from search.
  useLayoutEffect(() => {
    revealActiveFilter();
    syncFilterOverflow();
  }, [activeFilter]);

  useEffect(() => {
    const track = filters.current;
    if (!track || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(() => {
      revealActiveFilter();
      syncFilterOverflow();
    });
    observer.observe(track);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    if (term === debouncedQuery) return;
    const timer = window.setTimeout(() => setDebouncedQuery(term), 180);
    return () => window.clearTimeout(timer);
  }, [term, debouncedQuery]);

  useEffect(() => {
    if (selectedCategory !== undefined) {
      setShowServiceLogsOnly(false);
    }
  }, [selectedCategory]);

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
    const recent = isLoading && summary?.recentExpenses;
    const filteredExpenses = showServiceLogsOnly
      ? []
      : selectedCategory !== undefined
        ? expenses.filter((expense) => expense.category === selectedCategory)
        : recent ? recent.filter(row => row.date.startsWith(month)) : expenses;
    const filteredLogs = selectedCategory === undefined
      ? serviceLogs.filter((log) => log.doneDate.startsWith(month))
      : [];
    return {
      groupedDays: groupJournalEntriesByDate(filteredExpenses, filteredLogs, localExpenses),
      categoryTotal: selectedCategory === undefined
        ? 0
        : filteredExpenses.reduce((sum, item) => sum + item.amountKopecks, 0),
    };
  }, [expenses, serviceLogs, month, selectedCategory, showServiceLogsOnly, isSearching, isLoading, summary?.recentExpenses, localExpenses]);

  const loading = (!showServiceLogsOnly && isLoading) || (!selectedCategory && serviceLogsLoading);
  const expensesFailed = !showServiceLogsOnly && Boolean(expensesError);
  const jobsFailed = !selectedCategory && Boolean(serviceLogsError);
  const unavailable = expensesFailed && jobsFailed ? t("JournalTab.entries") : jobsFailed ? t("JournalTab.repairsAndService2") : t("JournalTab.expenses2");
  const loadError = expensesFailed || jobsFailed || (isOffline && expenses.length === 0 && serviceLogs.length === 0);
  const monthRightText = showServiceLogsOnly
    ? undefined
    : selectedCategory === undefined
      ? (summary ? formatKopecks(summary.overviewTotalKopecks ?? summary.totalKopecks) : undefined)
      : ((isLoading || expensesFailed || isOffline) && expenses.length === 0
        ? undefined
        : formatKopecks(categoryTotal));

  return (
    <div className="journal-layout">
      <div className="journal-controls">
        <div className="journal-search-row">
          <div className="search-bar-wrap">
            <SearchIcon size={18} />
            <label htmlFor="journal-search" className="sr-only">
              {t("JournalTab.searchExpensesAndRepairs")}
            </label>
            <input
              id="journal-search"
              ref={search}
              enterKeyHint="search"
              type="search"
              className="search-bar-input"
              placeholder={t("JournalTab.expensesAndRepairs")}
              value={searchInput}
              onChange={(e) => setSearchInput(e.target.value)}
            />
            {searchInput ? (
              <button
                type="button"
                className="search-clear-btn"
                aria-label={t("JournalTab.clearSearch")}
                onClick={clearSearch}
              >
                <Icon name="close" size={16} />
              </button>
            ) : null}
          </div>
          <button type="button" className="journal-history-open" aria-label={t("JournalTab.vehicleHistory")}
            title={t("JournalTab.vehicleHistory")} onClick={onOpenHistory}>
            <Icon name="history" size={21} />
            <span>{t("JournalTab.history")}</span>
          </button>
        </div>

        <div className="journal-filter-row">
          <div
            id="journal-filters"
            ref={filters}
            className="filter-pills"
            onScroll={syncFilterOverflow}
            role="group"
            aria-label={t("JournalTab.filterByCategory")}
          >
            {FILTERS.map(({ id, icon, label }) => (
              <button
                key={id}
                type="button"
                className="filter-pill"
                aria-pressed={activeFilter === id}
                onClick={() => selectFilter(id)}
              >
                <Icon name={activeFilter === id ? "check" : icon} size={17} />
                {label}
              </button>
            ))}
          </div>
        </div>
      </div>

      <div className="journal-main">
        {isSearching ? (
          <>
            {ready && (searchQuery.isError || (searchQuery.isPaused && !searchQuery.data)) ? (
              <div className="ios-group">
                <div className="empty-state" role="alert">
                  <div className="empty-state-title">
                    {isOffline || searchQuery.isPaused ? t("JournalTab.searchUnavailableOffline") : t("JournalTab.searchFailed")}
                  </div>
                  {searchQuery.isPaused ? (
                    <div className="empty-state-sub">{t("JournalTab.searchWillResumeWhenYouReconnect")}</div>
                  ) : (
                    <>
                      <div className="empty-state-sub">{getErrorMessage(searchQuery.error)}</div>
                      <button type="button" className="empty-cta" onClick={() => void searchQuery.refetch()}>
                        {t("JournalTab.retry")}
                      </button>
                    </>
                  )}
                </div>
              </div>
            ) : !ready || searchQuery.isLoading ? (
              <div className="search-summary-row" role="status">{t("JournalTab.searchingAllDates")}</div>
            ) : !foundExpenses.length && !foundLogs.length ? (
              <div className="ios-group">
                <div className="empty-state">
                  <SearchIcon size={28} />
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
                <div className="search-summary-row" role="status">
                  <span className="summary-caption">
                    {t("JournalTab.found")} {resultCount} {t("JournalTab.acrossAllDates")}
                  </span>
                  {foundExpenses.length > 0 && searchQuery.data && (
                    <span className="month-summary-badge tnum">
                      <small>{t("JournalTab.total")}</small>
                      <span>{formatKopecks(searchQuery.data.totalExpenseKopecks)}</span>
                    </span>
                  )}
                </div>
                {foundExpenses.length > 0 && (
                  <section className="section-block" aria-labelledby="search-expenses-heading">
                    <div className="section-head">
                      <h2 id="search-expenses-heading" className="section-title">{t("JournalTab.expenses3")}</h2>
                    </div>
                    <div className="ios-group">
                      {foundExpenses.map((expense) => (
                        <ExpenseRow
                          key={expense.id}
                          expense={expense}
                          referenceYear={referenceYear}
                          onSelect={onEditExpense}
                        />
                      ))}
                    </div>
                  </section>
                )}
                {foundLogs.length > 0 && (
                  <section className="section-block" aria-labelledby="search-repairs-heading">
                    <div className="section-head">
                      <h2 id="search-repairs-heading" className="section-title">{t("JournalTab.repairsAndService3")}</h2>
                    </div>
                    <div className="ios-group">
                      {foundLogs.map((log) => (
                        <ServiceLogRow
                          key={log.id}
                          log={log}
                          referenceYear={referenceYear}
                          onSelect={onOpenServiceLog}
                        />
                      ))}
                    </div>
                  </section>
                )}
              </>
            )}
          </>
        ) : (
          <>
            <MonthPicker
              month={month}
              maxMonth={maxMonth}
              availableMonths={summary?.availableMonths}
              onChange={onChangeMonth}
              rightText={monthRightText}
            />

            {loadError && (
              <div className="ios-group">
                <div className="empty-state" role="alert">
                  <div className="empty-state-title">
                    {isOffline
                      ? localExpenses.length > 0 ? t("JournalTab.offlineLocalEntries") : t("JournalTab.entriesUnavailableOffline")
                      : `${t("JournalTab.couldNotRefresh")} ${unavailable}`}
                  </div>
                  <div className="empty-state-sub">
                    {isOffline
                      ? localExpenses.length > 0
                        ? t("JournalTab.entriesOnThisDeviceWillSyncWhenYou")
                        : t("JournalTab.entriesWillRefreshWhenYouReconnect")
                      : getErrorMessage(expensesFailed ? expensesError : serviceLogsError)}
                  </div>
                  <button type="button" className="empty-cta" onClick={onRetry}>{t("JournalTab.retry")}</button>
                </div>
              </div>
            )}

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
                      onClick={() => setShowServiceLogsOnly(false)}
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
                      onClick={() => onSelectCategory(undefined)}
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
                            <TelegramLink href={botUrl} className="onboarding-bot-link">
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
