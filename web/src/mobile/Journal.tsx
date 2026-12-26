import { useMotion } from "../lib/motion/MotionProvider.tsx";
import { StaggerList } from "../lib/motion/StaggerList.tsx";
import type { ReactElement } from "react";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useQueries } from "@tanstack/react-query";
import type { Expense, ExpenseCategory } from "@shared/types";
import { RecordByline } from "../components/RecordByline.tsx";
import { getErrorMessage } from "../lib/api.ts";
import { useCarScope } from "../lib/car-scope.ts";
import { todayIso } from "../lib/date.ts";
import { exchangeLabel } from "../lib/exchange.ts";
import { t } from "../lib/i18n.ts";
import { formatKopecks, formatLiters, formatOdometerKm } from "../lib/money.ts";
import { useOfflineQueue } from "../lib/offline-queue-context.tsx";
import { expensesOptions, useExpenseQuery, useServiceLogsQuery, useSummaryQuery } from "../lib/queries.ts";
import { Glyph, MobileHead } from "./ui.tsx";
import { useMobile } from "./context.ts";
import { moneyCategories, moneyDay, moneyMonth, moneyOperationCount, normalizeMoneySearch, signedMoneyAmount, isMoneyRefund } from "./MoneyData.ts";
import { MoneyExpenseDetails } from "./MoneyExpenseDetails.tsx";
import { RoadTripDetails } from "./RoadTripDetails.tsx";
import "./Money.css";

const filterKeys = ["fuel", "service", "wash", "parking", "insurance", "other"] as const;
const searchLabel = t("Journal.searchOperations");
const allPeriods = "all";

interface QueuedExpense {
  id: number;
  date: string;
  datePrecision?: Expense["datePrecision"];
  createdAt: string;
  category: ExpenseCategory;
  amountKopecks: number;
  liters: number | null;
  odometerKm: number | null;
  comment: string;
  ledgerCurrency?: string;
  exchange?: Expense["exchange"];
  queuedStatus: "failed" | "pending";
}

type Operation = Expense | QueuedExpense;

function operationStatus(entry: Operation) {
  if ("queuedStatus" in entry) return entry.queuedStatus === "failed" ? t("JournalTab.failedToSend") : t("JournalTab.pending");
  return isMoneyRefund(entry) ? t("ExpenseRow.refund") : null;
}

function operationMeta(entry: Operation, today: string, currency: string) {
  return [moneyDay(entry.date, today, entry.datePrecision), operationStatus(entry), entry.liters != null && formatLiters(entry.liters),
    entry.odometerKm != null && formatOdometerKm(entry.odometerKm),
    entry.exchange && exchangeLabel(entry.exchange, entry.ledgerCurrency ?? currency), entry.comment.trim()].filter(Boolean).join(" · ");
}

function JournalOperation({ entry, today, currency, work, onSelect }: {
  entry: Operation; today: string; currency: string; work?: string; onSelect: (opener: HTMLButtonElement) => void;
}) {
  const category = moneyCategories[entry.category];
  const recorded = "attachmentCount" in entry ? entry : null;
  return <button type="button" className="op-row" data-op={entry.id} aria-haspopup="dialog" onClick={event => onSelect(event.currentTarget)}>
    <span className={`op-ico tint-${category.key}`}><Glyph name={category.glyph} /></span>
    <div className="op-main">
      <div className="op-title">{work || category.label}</div>
      <div className="op-meta">{operationMeta(entry, today, currency)}
        {recorded && recorded.attachmentCount > 0 && <> · <Glyph name="clip" className="sm" /> <span className="sr-only">{t("Journal.attachments")}</span>{recorded.attachmentCount}</>}
      </div>
      <RecordByline author={recorded?.createdBy} />
    </div>
    <span className="op-amt">{formatKopecks(signedMoneyAmount(entry), { currency: entry.ledgerCurrency ?? currency })}</span>
  </button>;
}

function JournalEmpty({ type, readOnly }: { type: "first" | "period" | "category" | "search"; readOnly: boolean }) {
  const copy = {
    first: [t("Journal.noOperationsYet"), t("Journal.selectThePencilToRecordYourFirstExpense")],
    period: [t("Journal.noOperationsThisMonth"), t("Journal.selectAnotherMonthOrShowAllPeriods")],
    category: [t("Journal.noOperationsInThisCategory"), t("Journal.chooseADifferentCategoryOrResetTheFilters")],
    search: [t("Journal.nothingFound"), t("Journal.changeYourSearchOrResetTheFilters")],
  }[type];
  return <div className="mobile-empty"><strong>{copy[0]}</strong>{(type !== "first" || !readOnly) && <p>{copy[1]}</p>}</div>;
}

function JournalRows({ children, freshId }: { children: ReactElement[]; freshId?: number | null }) {
  const m = useMotion();
  if (!m) return children;
  return <m.Layer><m.AnimatePresence initial={false} mode="popLayout">
    {children.map(row => <m.div key={row.key} layout="position" className="journal-item"
      data-fresh={freshId != null && row.key === String(freshId) || undefined}
      initial={{ opacity: 0, scaleY: .7 }} animate={{ opacity: 1, scaleY: 1 }}
      exit={{ opacity: 0, scaleY: 0 }} transition={{ duration: .18 }}>
      {row}
    </m.div>)}
  </m.AnimatePresence></m.Layer>;
}

export default function Journal() {
  const { journal, journalOrigin, journalMemory, back, openTools, sheets, expenses, readOnly, scrollRef } = useMobile();
  const scope = useCarScope();
  const { carId, currency, userId } = scope;
  const currentMonth = journal.overviewMonth;
  const today = todayIso();
  const [period, setPeriod] = useState(() => journalMemory.period ?? (journalOrigin === "expenses" || journalOrigin === undefined ? journal.month : allPeriods));
  const { journalCategory: category, setJournalCategory: setCategory } = journal;
  const [query, setQuery] = useState(journalMemory.query ?? "");
  const [selected, setSelected] = useState<Expense | null>(null);
  const [linkedTrip, setLinkedTrip] = useState<number | null>(null);
  const periodRef = useRef<HTMLSelectElement>(null);
  const operationOpener = useRef<HTMLButtonElement | null>(null);
  const lastNew = useRef(expenses.freshId);
  const [tracked, setTracked] = useState<{ id: number; before?: Expense } | null>(null);
  const trackedQuery = useExpenseQuery(tracked?.id ?? null);

  useLayoutEffect(() => {
    journalMemory.period = period;
    journalMemory.query = query;
  }, [journalMemory, period, query]);

  useEffect(() => {
    const fresh = expenses.freshId;
    if (fresh == null) { lastNew.current = null; return; }
    if (fresh === lastNew.current) return;
    lastNew.current = fresh;
    setQuery("");
    setPeriod(value => value === allPeriods ? value : journal.month);
    if (category !== undefined) setTracked({ id: fresh });
    if (scrollRef.current) scrollRef.current.scrollTop = 0;
  }, [expenses.freshId, journal.month, category, scrollRef]);

  useEffect(() => {
    if (!tracked || sheets.expenseSheet || trackedQuery.isFetching || trackedQuery.isPending) return;
    const saved = trackedQuery.data;
    setTracked(null);
    if (!saved || (tracked.before && tracked.before.date === saved.date && tracked.before.category === saved.category)) return;
    setCategory(value => value === saved.category ? value : undefined);
    setPeriod(value => value === allPeriods ? value : saved.date.slice(0, 7));
  }, [tracked, trackedQuery.data, trackedQuery.isFetching, trackedQuery.isPending, sheets.expenseSheet]);

  function closeDetails(restoreFocus: boolean) {
    setSelected(null);
    setLinkedTrip(null);
    if (restoreFocus) requestAnimationFrame(() => {
      if (document.activeElement !== document.body) return;
      const opener = operationOpener.current;
      (opener?.isConnected ? opener : periodRef.current)?.focus({ preventScroll: true });
    });
  }
  const index = useSummaryQuery(currentMonth);
  const availableMonths = index.data?.availableMonths;
  const { operations } = useOfflineQueue();
  const queued = useMemo(() => {
    const items: QueuedExpense[] = [];
    for (const operation of operations) {
      const { payload, state } = operation;
      if (operation.carId !== carId || operation.userId !== userId || state.status === "synced" ||
        (payload.kind !== "expense" && payload.kind !== "fuel")) continue;
      const { body } = payload;
      items.push({ id: -operation.seq, date: operation.date, datePrecision: body.datePrecision,
        createdAt: new Date(operation.createdAt).toISOString(), category: body.category, amountKopecks: body.amountKopecks,
        liters: body.liters ?? null, odometerKm: body.odometerKm ?? null, comment: body.comment ?? "",
        ledgerCurrency: body.ledgerCurrency, exchange: body.exchange, queuedStatus: state.status });
    }
    return items;
  }, [operations, userId, carId]);
  const months = useMemo(() => {
    const set = new Set(availableMonths);
    for (const item of queued) set.add(item.date.slice(0, 7));
    if (period !== allPeriods) set.add(period);
    return [...set].sort().reverse();
  }, [availableMonths, queued, period]);
  // The unspecific /expenses endpoint returns only the latest 100 rows. Every
  // populated month is indexed by the summary and has an untruncated list.
  const monthQueries = useMemo(() => (period === allPeriods ? availableMonths ?? [] : [period]).map(month => ({
    ...expensesOptions(scope, month), placeholderData: undefined,
  })), [scope, period, availableMonths]);
  const queries = useQueries({ queries: monthQueries });
  const logQuery = useServiceLogsQuery(true);
  const works = useMemo(() => {
    const names = new Map<number, string>();
    for (const log of logQuery.data?.items ?? []) {
      if (log.expenseId != null && !names.has(log.expenseId)) names.set(log.expenseId, log.title);
    }
    return names;
  }, [logQuery.data]);
  const search = normalizeMoneySearch(query);
  const filtered = category !== undefined || period !== allPeriods || search !== "";
  const incomplete = (period === allPeriods && !index.data) || queries.some(result => !result.data);
  const queryError = period === allPeriods && !index.data && (index.isError || index.isPaused)
    ? index : queries.find(result => !result.data && (result.isError || result.isPaused));
  let selectedLinkedExpense = selected;
  const terms = search.split(" ");
  let count = 0;
  let hasPeriodOps = false;
  let hasCategoryOps = false;
  let hasTires = category === "tires";
  const totals = new Map<string, number>();
  const days = new Map<string, Operation[]>();
  const consider = (entry: Operation) => {
    if (period !== allPeriods && !entry.date.startsWith(period)) return;
    hasPeriodOps = true;
    hasTires ||= entry.category === "tires";
    if (category && entry.category !== category) return;
    hasCategoryOps = true;
    const ledger = entry.ledgerCurrency ?? currency;
    const amount = signedMoneyAmount(entry);
    if (search) {
      const abs = Math.abs(amount) / 100;
      const haystack = normalizeMoneySearch([moneyCategories[entry.category].label, entry.category, works.get(entry.id),
        operationMeta(entry, today, ledger), entry.date, "subcategory" in entry && entry.subcategory,
        "refundReason" in entry && entry.refundReason, "lineItems" in entry && entry.lineItems?.map(item => item.name).join(" "),
        entry.category === "fuel" ? t("Journal.fillUpGasPetrolFuelStation") : "",
        abs, abs.toFixed(2), amount / 100, formatKopecks(amount, { currency: ledger })].filter(Boolean).join(" "));
      if (!terms.every(term => haystack.includes(term))) return;
    }
    count++;
    totals.set(ledger, (totals.get(ledger) ?? 0) + amount);
    const group = entry.datePrecision === "month" ? entry.date.slice(0, 7) : entry.date;
    const list = days.get(group);
    if (list) list.push(entry);
    else days.set(group, [entry]);
  };
  for (const { data } of queries) for (const entry of data?.items ?? []) {
    if (entry.id === selected?.id) selectedLinkedExpense = entry;
    consider(entry);
  }
  for (const item of queued) consider(item);
  const hasRecords = Boolean(availableMonths?.length || queued.length || hasPeriodOps);
  const total = totals.size ? [...totals].map(([ledger, amount]) => formatKopecks(amount, { currency: ledger })).join(" · ") : formatKopecks(0, { currency });
  const categories = hasTires ? [...filterKeys, "tires" as const] : filterKeys;

  return <>
    <MobileHead title={t("Journal.operations")} onBack={back} />
    <div className="money-journal">
      <div className="money-journal-facets">
        <label className="mobile-journal-search"><Glyph name="search" className="sm" />
          <input type="search" data-journal-search="" value={query} onChange={event => setQuery(event.target.value)} placeholder={searchLabel} aria-label={searchLabel} autoComplete="off" />
        </label>
        <div className="mobile-journal-controls">
          <label className="mobile-journal-period">{t("Journal.period")}
            <select ref={periodRef} data-journal-period="" value={period} onChange={event => setPeriod(event.target.value)}>
              <option value={allPeriods}>{t("Journal.allPeriods")}</option>
              {months.map(month => <option key={month} value={month} data-journal-context={month === period && !availableMonths?.includes(month) ? "" : undefined}>{moneyMonth(month)}</option>)}
            </select>
          </label>
          <button type="button" data-journal-reset="" hidden={!filtered} aria-label={t("Journal.resetSearchAndFilters")} onClick={() => {
            setQuery(""); setPeriod(allPeriods); setCategory(undefined); periodRef.current?.focus({ preventScroll: true });
          }}>{t("Journal.reset")}</button>
        </div>
        <div className="mobile-journal-filters" data-journal-filters="" role="group" aria-label={t("Journal.operationCategory")}>
          <button type="button" data-filter="all" aria-pressed={category === undefined} onClick={() => setCategory(undefined)}>{t("Journal.allCategories")}</button>
          {categories.map(key => <button type="button" key={key} data-filter={moneyCategories[key].key} aria-pressed={category === key} onClick={() => setCategory(key)}>{moneyCategories[key].label}</button>)}
        </div>
      </div>
      <section className="auto-section mobile-journal-results" aria-label={t("Journal.listOfOperations")}>
        <div className="mobile-journal-summary" role="status" aria-atomic="true">
          <span data-journal-count="">{incomplete ? (queryError ? "—" : t("Journal.loadingOperations")) : moneyOperationCount(count)}</span>
          <span>{t("Journal.total")} <b data-journal-total="">{incomplete ? "—" : total}</b></span>
        </div>
        <div className="op-list mobile-flat-list" data-journal-list="">
          {queryError && <div className="mobile-empty">
            <p role="alert">{queryError.error ? getErrorMessage(queryError.error) : t("Journal.operationsAreUnavailableOffline")}</p>
            <button type="button" className="mobile-text-button" onClick={() => {
              if (queryError === index) void index.refetch();
              for (const result of queries) if (!result.data && (result.isError || result.isPaused)) void result.refetch();
            }}>{t("Journal.retry")}</button>
          </div>}
          {!count && !incomplete && <JournalEmpty type={!hasRecords ? "first" : !hasPeriodOps ? "period" : !hasCategoryOps ? "category" : "search"} readOnly={readOnly} />}
          <JournalRows>{[...days].sort(([left], [right]) => right.localeCompare(left)).map(([day, entries]) => <section className="money-day-group" key={day} aria-labelledby={`money-day-${day}`}>
            <h2 className="money-day" id={`money-day-${day}`}><time dateTime={day}>{day.length === 7 ? moneyMonth(day) : moneyDay(day, today)}</time></h2>
            <StaggerList className="money-day-operations"><JournalRows freshId={expenses.freshId}>{entries.sort((left, right) => right.createdAt.localeCompare(left.createdAt) || right.id - left.id).map(entry =>
              <JournalOperation key={entry.id} entry={entry} today={today} currency={currency} work={works.get(entry.id)} onSelect={opener => {
                if ("queuedStatus" in entry) sheets.handleOpenQueue();
                else {
                  operationOpener.current = opener;
                  setSelected(entry);
                }
              }} />)}</JournalRows></StaggerList>
          </section>)}</JournalRows>
        </div>
      </section>
      <button type="button" className="mobile-text-button money-tools" onClick={() => {
        journal.setMonth(period === allPeriods ? currentMonth : period);
        openTools("journal");
      }}>{t("Journal.journalTools")}</button>
    </div>
    {linkedTrip != null ? <RoadTripDetails tripId={linkedTrip} onClose={() => closeDetails(true)} onBack={() => setLinkedTrip(null)} />
      : selectedLinkedExpense && <MoneyExpenseDetails expense={selectedLinkedExpense} onClose={() => closeDetails(true)} onEdit={before => {
        setTracked({ id: before.id, before });
        closeDetails(false);
      }} onOpenTrip={trip => setLinkedTrip(trip.id)} />}
  </>;
}
