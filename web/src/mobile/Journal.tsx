import "../styles/records.css";
import "../styles/secondary.css";
import { GlassButton } from "../ui/GlassSurface.tsx";
import { VirtualRows, type RowMeasurement } from "../ui/VirtualRows.tsx";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { AnimatedMoney } from "../ui/Number.tsx";
import { useQueries, type UseQueryResult } from "@tanstack/react-query";
import type { Expense, ExpenseCategory, ExpenseListResponse, ServiceLog } from "@shared/types";
import { RecordByline } from "../components/RecordByline.tsx";
import { getErrorMessage } from "../lib/api.ts";
import { useCarScope } from "../lib/car-scope.ts";
import { todayIso } from "../lib/date.ts";
import { exchangeLabel } from "../lib/exchange.ts";
import { useGarageAccess } from "../lib/garage-access.tsx";
import { t } from "../lib/i18n.ts";
import { LOG_LABELS } from "../lib/maintenance-format.ts";
import { formatKopecks, formatLiters, formatOdometerKm } from "../lib/money.ts";
import { useOfflineQueue } from "../lib/offline-queue-context.tsx";
import { expensesOptions, useDeleteExpenseMutation, useExpenseQuery, useSavedPlacesQuery, useSummaryQuery, useUpdateExpenseMutation } from "../lib/queries.ts";
import { loadSavedPlaces } from "../lib/saved-places.ts";
import { Glyph, MobileHead, MobileSheet } from "./ui.tsx";
import { captureAnchor, consumeAnchor, morphFromRect, type SharedElementHandle } from "../lib/motion/sharedElement.ts";
import { useMobile } from "./context.ts";
import { useHorizontalSwipe } from "../lib/useHorizontalSwipe.ts";
import { formatLedgerFlow, moneyCategories, moneyDay, moneyMonth, moneyOperationCount, normalizeMoneySearch, signedMoneyAmount, isMoneyRefund } from "./MoneyData.ts";
import {
  batchNeedsDeleteConfirmation, batchRecategorizeBody, canInstantUndoDelete, isBatchSelectable,
  pruneBatchSelection, selectedBatchExpenses, volumeLossCount,
} from "./journal-batch-model.ts";
import { MoneyExpenseDetails } from "./MoneyExpenseDetails.tsx";
import { RoadTripDetails } from "./RoadTripDetails.tsx";
import { hasOpenDialog, shouldCloseDetailOnEscape, useWideMasterDetail } from "./master-detail.ts";
import "./Money.css";
import "./master-detail.css";

const filterKeys = ["fuel", "service", "wash", "parking", "insurance", "other"] as const;
const allCategories: ExpenseCategory[] = ["fuel", "service", "wash", "parking", "insurance", "tires", "other"];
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

function operationMeta(entry: Operation, today: string | null, currency: string) {
  return [today && moneyDay(entry.date, today, entry.datePrecision), operationStatus(entry), entry.liters != null && formatLiters(entry.liters),
    entry.odometerKm != null && formatOdometerKm(entry.odometerKm),
    entry.exchange && exchangeLabel(entry.exchange, entry.ledgerCurrency ?? currency)].filter(Boolean).join(" · ");
}

function combineMonthQueries(results: UseQueryResult<ExpenseListResponse>[]) {
  return {
    results,
    incomplete: results.some(result => !result.data),
    queryError: results.find(result => !result.data && (result.isError || result.isPaused)),
    items: results.flatMap(result => result.data?.items ?? []),
  };
}

function JournalOperation({ measurement, entry, today, currency, work, fresh, revealed, selectionMode, selected, active, inline, onReveal, onSelect, onToggleSelect }: {
  measurement?: RowMeasurement;
  entry: Operation; today: string; currency: string; work?: string; fresh: boolean; revealed: boolean;
  selectionMode: boolean; selected: boolean; active: boolean; inline: boolean;
  onReveal: (id: number | null) => void;
  onSelect: (opener: HTMLButtonElement, action?: "edit" | "delete") => void;
  onToggleSelect: () => void;
}) {
  const category = moneyCategories[entry.category];
  const recorded = "attachmentCount" in entry ? entry : null;
  const { platform, isArchived } = useMobile();
  const { canChangeExpense } = useGarageAccess();
  const selectable = Boolean(recorded && canChangeExpense(recorded));
  const canSwipe = platform === "mobile" && !isArchived && !selectionMode && !!recorded && selectable;
  const swipe = useHorizontalSwipe(canSwipe, step => onReveal(step > 0 ? entry.id : null), true, "row");
  const row = useRef<HTMLButtonElement>(null);
  const morph = useRef<SharedElementHandle | null>(null);
  const cancelMorph = () => {
    morph.current?.cancel();
    morph.current = null;
  };
  useLayoutEffect(() => {
    if (!fresh) return;
    const el = row.current;
    if (!el) return;
    const anchor = consumeAnchor("saved-entry");
    if (!anchor) return;
    cancelMorph();
    morph.current = morphFromRect(el, anchor, { durationMs: 300 });
    return cancelMorph;
  }, [fresh]);
  const open = canSwipe && revealed;
  const meta = operationMeta(entry, null, currency);
  const attachments = recorded?.attachmentCount ?? 0;
  return <div {...measurement} className="journal-item" data-fresh={fresh || undefined} data-revealed={open || undefined}
    data-selection-mode={selectionMode || undefined}
    data-selectable={selectionMode ? (selectable ? "true" : "false") : undefined}
    data-selected={selectionMode && selected || undefined}
    {...swipe} onPointerDown={event => { cancelMorph(); swipe.onPointerDown(event); }}>
    <button ref={row} type="button" className={`op-row${active ? " is-selected" : ""}`} data-op={entry.id}
      aria-current={active ? "true" : undefined}
      aria-controls={active ? "journal-operation-details" : undefined}
      aria-haspopup={selectionMode || inline ? undefined : "dialog"}
      aria-pressed={selectionMode && selectable ? selected : undefined}
      disabled={selectionMode && !selectable}
      onClick={event => {
        cancelMorph();
        if (selectionMode) {
          if (selectable) onToggleSelect();
          return;
        }
        if (open) onReveal(null);
        else onSelect(event.currentTarget);
      }}>
      {selectionMode && selectable && <span className="journal-check grid place-items-center flex-none size-[22px] rounded-full" data-checked={selected || undefined} aria-hidden="true"><Glyph name="check" className="sm" /></span>}
      <span className={`op-ico tint-${category.key}`} style={{ color: category.color }}><Glyph name={category.glyph} /></span>
      <div className="op-main">
        <div className="op-title">{work || category.label}</div>
        {platform !== "mobile" && <span className="sr-only">{moneyDay(entry.date, today, entry.datePrecision)}</span>}
        {(meta || attachments > 0) && <div className="op-meta">{meta}
          {attachments > 0 && <>{meta && " · "}<Glyph name="clip" className="sm" /> <span className="sr-only">{t("Journal.attachments")}</span>{attachments}</>}
        </div>}
        {entry.comment.trim() && <div className="op-meta op-comment">{entry.comment.trim()}</div>}
        <RecordByline author={recorded?.createdBy} />
      </div>
      <span className="op-amt">{formatLedgerFlow(signedMoneyAmount(entry), entry.ledgerCurrency ?? currency)}</span>
    </button>
    {canSwipe && <div className="journal-actions" inert={!open} aria-hidden={!open}>
      <button type="button" aria-label={t("ExpenseSheet.change")} title={t("ExpenseSheet.change")}
        onClick={() => row.current && onSelect(row.current, "edit")}><Glyph name="edit" /></button>
      <button type="button" aria-label={t("MoneyExpenseDetails.delete")} title={t("MoneyExpenseDetails.delete")}
        onClick={() => row.current && onSelect(row.current, "delete")}><Glyph name="trash" /></button>
    </div>}
  </div>;
}

function JournalServiceLog({ measurement, log, workshops, selectionMode, onOpen }: {
  measurement?: RowMeasurement;
  log: ServiceLog; workshops: string[] | undefined; selectionMode: boolean; onOpen: (opener: HTMLButtonElement) => void;
}) {
  const category = moneyCategories.service;
  const meta = [LOG_LABELS[log.kind], ...(workshops ?? [])].filter(Boolean).join(" · ");
  return <div {...measurement} className="journal-item" data-selection-mode={selectionMode || undefined} data-selectable={selectionMode ? "false" : undefined}>
    <button type="button" className="op-row" aria-haspopup={selectionMode ? undefined : "dialog"} disabled={selectionMode}
      onClick={event => onOpen(event.currentTarget)}>
      <span className={`op-ico tint-${category.key}`} style={{ color: category.color }}><Glyph name={category.glyph} /></span>
      <div className="op-main">
        <div className="op-title">{log.title}</div>
        <div className="op-meta">{meta}</div>
        {log.comment && <div className="op-meta op-comment">{log.comment}</div>}
        <RecordByline author={log.createdBy} />
      </div>
      <Glyph name="chevron-right" className="sm" />
    </button>
  </div>;
}

function JournalEmpty({ type, readOnly }: { type: "first" | "period" | "category" | "search"; readOnly: boolean }) {
  const copy = {
    first: [t("Journal.noOperationsYet"), t("Journal.selectThePencilToRecordYourFirstExpense")],
    period: [t("Journal.noOperationsThisMonth"), t("Journal.selectAnotherMonthOrShowAllPeriods")],
    category: [t("Journal.noOperationsInThisCategory"), t("Journal.chooseADifferentCategoryOrResetTheFilters")],
    search: [t("Journal.nothingFound"), t("Journal.changeYourSearchOrResetTheFilters")],
  }[type];
  return <div className="mobile-empty" role="status"><strong>{copy[0]}</strong>{(type !== "first" || !readOnly) && <p>{copy[1]}</p>}</div>;
}

export default function Journal() {
  const { journal, journalOrigin, journalMemory, back, openHistory, openBank, openCsvImport, forms, sheets, expenses, maintenance, canAddExpense, isOnline, isArchived, scrollRef, platform } = useMobile();
  const compact = platform === "mobile";
  const DayHeading = compact ? "h2" : "h3";
  const masterDetail = useWideMasterDetail(platform);
  const scope = useCarScope();
  const { carId, currency, userId } = scope;
  const { canChangeExpense: canEdit, canWriteNonFuel } = useGarageAccess();
  const deleteExpenseMutation = useDeleteExpenseMutation();
  const updateExpenseMutation = useUpdateExpenseMutation();
  const currentMonth = journal.overviewMonth;
  const today = todayIso();
  const [period, setPeriod] = useState(() => journalMemory.period ?? (journalOrigin === "expenses" || journalOrigin === undefined ? journal.month : allPeriods));
  const { journalCategory: category, setJournalCategory: setCategory } = journal;
  const [query, setQuery] = useState(journalMemory.query ?? "");
  const [selected, setSelected] = useState<Expense | null>(null);
  const [revealed, setRevealed] = useState<number | null>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [selectionMode, setSelectionMode] = useState(false);
  const selectionToggle = useRef<HTMLButtonElement>(null);
  const focusSelectionToggle = useRef(false);
  useLayoutEffect(() => {
    if (focusSelectionToggle.current) selectionToggle.current?.focus();
    focusSelectionToggle.current = false;
  }, [selectionMode]);
  const [selectedIds, setSelectedIds] = useState<Set<number>>(() => new Set());
  const [destructiveCategory, setDestructiveCategory] = useState<ExpenseCategory | null>(null);
  const [batchCategoryOpen, setBatchCategoryOpen] = useState(false);
  const [batchConfirmDelete, setBatchConfirmDelete] = useState(false);
  const [batchBusy, setBatchBusy] = useState(false);
  const deleteInFlight = useRef(false);
  const unlockSelection = useCallback(() => {
    setSelectionMode(false);
    setSelectedIds(new Set());
    setBatchCategoryOpen(false);
    setBatchConfirmDelete(false);
    setRevealed(null);
  }, []);
  useEffect(() => {
    if (revealed == null && !selectionMode) return;
    function dismiss(event: PointerEvent) {
      if (!(event.target instanceof Element) || !event.target.closest(".journal-item[data-revealed]")) setRevealed(null);
    }
    function closeOnEscape(event: KeyboardEvent) {
      if (event.key !== "Escape" || event.defaultPrevented || event.repeat || event.isComposing || hasOpenDialog(document)) return;
      event.preventDefault();
      event.stopPropagation();
      if (batchBusy) return;
      if (revealed != null) {
        scrollRef.current?.querySelector<HTMLElement>(".journal-item[data-revealed] .op-row")?.focus();
        setRevealed(null);
      } else {
        focusSelectionToggle.current = true;
        unlockSelection();
      }
    }
    if (revealed != null) document.addEventListener("pointerdown", dismiss, true);
    document.addEventListener("keydown", closeOnEscape);
    return () => {
      document.removeEventListener("pointerdown", dismiss, true);
      document.removeEventListener("keydown", closeOnEscape);
    };
  }, [revealed, selectionMode, batchBusy, scrollRef, unlockSelection]);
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
  const { results: queries, incomplete: queriesIncomplete, queryError: monthQueryError, items: expenseItems } = useQueries({
    queries: monthQueries,
    combine: combineMonthQueries,
  });
  const logQuery = maintenance.serviceLogsQuery;
  const works = useMemo(() => {
    const names = new Map<number, string>();
    for (const log of logQuery.data?.items ?? []) {
      if (log.expenseId != null && !names.has(log.expenseId)) names.set(log.expenseId, log.title);
    }
    return names;
  }, [logQuery.data]);
  const search = normalizeMoneySearch(query);
  const searchLogs = search !== "" && (category === undefined || category === "service");
  const savedPlaces = useSavedPlacesQuery(searchLogs && !!logQuery.data?.items.length);
  const workshopNames = useMemo(() => {
    const namesByLog = new Map<number, string[]>();
    if (searchLogs && logQuery.data?.items.length) {
      for (const place of savedPlaces.data?.places ?? loadSavedPlaces(userId, carId)) {
        if (place.category !== "service") continue;
        for (const id of place.serviceLogIds) {
          const names = namesByLog.get(id);
          if (names) names.push(place.name);
          else namesByLog.set(id, [place.name]);
        }
      }
    }
    return namesByLog;
  }, [searchLogs, logQuery.data, savedPlaces.data, userId, carId]);
  const filtered = category !== undefined || search !== "" || (period !== allPeriods && (!compact || period !== journal.month));
  const incomplete = (period === allPeriods && !index.data) || queriesIncomplete || (searchLogs && !logQuery.data);
  const queryError = period === allPeriods && !index.data && (index.isError || index.isPaused)
    ? index : monthQueryError ??
      (searchLogs && !logQuery.data && (logQuery.isError || logQuery.isPaused) ? logQuery : undefined);
  const selectedLinkedExpense = useMemo(
    () => selected ? (expenseItems.find(entry => entry.id === selected.id) ?? selected) : null,
    [selected, expenseItems],
  );
  const { count, hasPeriodOps, hasCategoryOps, hasTires, totals, queuedCounts, sortedDays } = useMemo(() => {
    const terms = search.split(" ");
    let matchCount = 0;
    const queuedCounts = { failed: 0, pending: 0 };
    let periodOps = false;
    let categoryOps = false;
    let tires = category === "tires";
    const ledgerTotals = new Map<string, number>();
    const dayGroups = new Map<string, (Operation | ServiceLog)[]>();
    const expenseIds = new Set<number>();
    const linkedLogIds = new Set<number>();
    const addResult = (day: string, entry: Operation | ServiceLog) => {
      matchCount++;
      const list = dayGroups.get(day);
      if (list) list.push(entry);
      else dayGroups.set(day, [entry]);
    };
    const consider = (entry: Operation) => {
      if (period !== allPeriods && !entry.date.startsWith(period)) return;
      periodOps = true;
      tires ||= entry.category === "tires";
      if (category && entry.category !== category) return;
      categoryOps = true;
      const ledger = entry.ledgerCurrency ?? currency;
      const amount = signedMoneyAmount(entry);
      if (search) {
        const abs = Math.abs(amount) / 100;
        const haystack = normalizeMoneySearch([moneyCategories[entry.category].label, entry.category, works.get(entry.id),
          operationMeta(entry, today, ledger), entry.comment, entry.date, "subcategory" in entry && entry.subcategory,
          "refundReason" in entry && entry.refundReason, "lineItems" in entry && entry.lineItems?.map(item => item.name).join(" "),
          entry.category === "fuel" ? t("Journal.fillUpGasPetrolFuelStation") : "",
          abs, abs.toFixed(2), amount / 100, formatKopecks(amount, { currency: ledger })].filter(Boolean).join(" "));
        if (!terms.every(term => haystack.includes(term))) return;
      }
      if ("queuedStatus" in entry) queuedCounts[entry.queuedStatus]++;
      else ledgerTotals.set(ledger, (ledgerTotals.get(ledger) ?? 0) + amount);
      const group = entry.datePrecision === "month" ? entry.date.slice(0, 7) : entry.date;
      addResult(group, entry);
    };
    for (const entry of expenseItems) {
      if (searchLogs) {
        expenseIds.add(entry.id);
        for (const link of entry.links ?? []) {
          if (link.targetType === "service_log" || link.targetType === "document") linkedLogIds.add(link.targetId);
        }
      }
      consider(entry);
    }
    for (const item of queued) consider(item);
    if (searchLogs) for (const log of logQuery.data?.items ?? []) {
      if (linkedLogIds.has(log.id) || (log.expenseId != null && expenseIds.has(log.expenseId))) continue;
      if (period !== allPeriods && !log.doneDate.startsWith(period)) continue;
      periodOps = categoryOps = true;
      const haystack = normalizeMoneySearch([log.title, log.comment, log.kind, LOG_LABELS[log.kind],
        moneyCategories.service.label, ...(workshopNames.get(log.id) ?? [])].join(" "));
      if (terms.every(term => haystack.includes(term))) addResult(log.doneDate, log);
    }
    const orderedDays = [...dayGroups]
      .sort(([left], [right]) => right.localeCompare(left))
      .map(([day, entries]) => [
        day,
        entries.sort((left, right) => right.createdAt.localeCompare(left.createdAt) || right.id - left.id),
      ] as const);
    return {
      count: matchCount,
      hasPeriodOps: periodOps,
      hasCategoryOps: categoryOps,
      hasTires: tires,
      totals: ledgerTotals,
      queuedCounts,
      sortedDays: orderedDays,
    };
  }, [expenseItems, queued, logQuery.data, searchLogs, period, category, search, currency, works, workshopNames, today]);
  const hasRecords = Boolean(availableMonths?.length || queued.length || hasPeriodOps || (searchLogs && logQuery.data?.items.length));
  const total = totals.size === 1 ? [...totals].map(([ledger, amount]) =>
    <AnimatedMoney key={ledger} kopecks={amount} currency={ledger} />) : totals.size ? [...totals].map(([ledger, amount]) => formatKopecks(amount, { currency: ledger })).join(" · ") : formatKopecks(0, { currency });
  const categories = hasTires ? [...filterKeys, "tires" as const] : filterKeys;
  const [toolsVisible, setToolsVisible] = useState(false);

  useEffect(() => {
    if (!masterDetail || !selected) return;
    function closeOnEscape(event: KeyboardEvent) {
      if (event.defaultPrevented) return;
      if (linkedTrip != null || batchCategoryOpen || batchConfirmDelete || toolsVisible) return;
      if (hasOpenDialog(typeof document === "undefined" ? undefined : document)) return;
      if (!shouldCloseDetailOnEscape(event.key, false)) return;
      event.preventDefault();
      event.stopPropagation();
      setConfirmDelete(false);
      closeDetails(true);
    }
    document.addEventListener("keydown", closeOnEscape);
    return () => document.removeEventListener("keydown", closeOnEscape);
  }, [masterDetail, selected, linkedTrip, batchCategoryOpen, batchConfirmDelete, toolsVisible]);

  const batchCandidates = useMemo(() => {
    const seen = new Set<number>();
    const list: Expense[] = [];
    for (const [, entries] of sortedDays) {
      for (const entry of entries) {
        if (!isBatchSelectable(entry, canEdit) || seen.has(entry.id)) continue;
        seen.add(entry.id);
        list.push(entry);
      }
    }
    return list;
  }, [sortedDays, canEdit]);
  const editableCount = batchCandidates.length;
  const selectableIds = useMemo(() => new Set(batchCandidates.map(entry => entry.id)), [batchCandidates]);
  const selectedEntries = useMemo(
    () => selectedBatchExpenses(batchCandidates, selectedIds, canEdit),
    [batchCandidates, selectedIds, canEdit],
  );
  const selectedTotal = useMemo(() => {
    const amounts = new Map<string, number>();
    for (const entry of selectedEntries) {
      const ledger = entry.ledgerCurrency ?? currency;
      amounts.set(ledger, (amounts.get(ledger) ?? 0) + signedMoneyAmount(entry));
    }
    return [...amounts].map(([ledger, amount]) => formatKopecks(amount, { currency: ledger })).join(" · ");
  }, [selectedEntries, currency]);

  useEffect(() => {
    if (!selectionMode) return;
    if (!canAddExpense || isArchived || editableCount === 0) {
      setSelectionMode(false);
      setSelectedIds(new Set());
      setBatchCategoryOpen(false);
      setBatchConfirmDelete(false);
    }
  }, [selectionMode, canAddExpense, isArchived, editableCount]);

  useEffect(() => {
    if (!selectionMode) return;
    setSelectedIds(current => {
      const next = pruneBatchSelection(current, selectableIds);
      return next.size === current.size && [...next].every(id => current.has(id)) ? current : next;
    });
  }, [selectionMode, selectableIds]);

  function toggleBatchSelection(id: number) {
    setSelectedIds(current => {
      const next = new Set(current);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  async function deleteWithUndo(entry: Expense) {
    if (deleteInFlight.current) return;
    deleteInFlight.current = true;
    try {
      const { tripId, canUndo } = await deleteExpenseMutation.mutateAsync(entry);
      expenses.handleExpenseDeleted({ ...entry, tripId }, canUndo);
    } catch (err) {
      expenses.showToast({ message: getErrorMessage(err) }, 3600);
    } finally {
      deleteInFlight.current = false;
    }
  }

  async function applyBatchCategory(category: ExpenseCategory) {
    if (batchBusy || !isOnline || !canWriteNonFuel) return;
    const targets = selectedEntries.filter(entry => entry.category !== category && canEdit(entry));
    if (volumeLossCount(targets, category) > 0 && category !== destructiveCategory) {
      setDestructiveCategory(category);
      return;
    }
    if (!targets.length) return;
    setBatchBusy(true);
    let updated = 0;
    let failed = 0;
    const failedIds = new Set<number>();
    for (const entry of targets) {
      if (!canEdit(entry)) continue;
      try {
        await updateExpenseMutation.mutateAsync({
          id: entry.id,
          body: batchRecategorizeBody(entry, category, entry.ledgerCurrency ?? currency),
        });
        updated++;
      } catch {
        failedIds.add(entry.id);
        failed++;
      }
    }
    setBatchBusy(false);
    setBatchCategoryOpen(false);
    expenses.showToast({
      message: failed === 0
        ? t("Journal.batchCategoryUpdated", { count: updated })
        : t("Journal.batchCategoryPartial", { updated, failed }),
    }, failed === 0 ? 3200 : 4000);
    if (failed > 0) setSelectedIds(failedIds);
    else unlockSelection();
  }

  async function deleteBatch(targets: Expense[]) {
    if (batchBusy) return;
    setBatchBusy(true);
    let deleted = 0;
    let failed = 0;
    const failedIds = new Set<number>();
    for (const entry of targets) {
      if (!canEdit(entry)) continue;
      try {
        await deleteExpenseMutation.mutateAsync(entry);
        deleted++;
      } catch {
        failedIds.add(entry.id);
        failed++;
      }
    }
    setBatchBusy(false);
    setBatchConfirmDelete(false);
    expenses.showToast({
      message: failed === 0
        ? t("Journal.batchDeleted", { count: deleted })
        : t("Journal.batchDeletePartial", { deleted, failed }),
    }, 4000);
    if (failed > 0) setSelectedIds(failedIds);
    else unlockSelection();
  }

  function requestBatchDelete() {
    if (batchBusy || !selectedEntries.length) return;
    const targets = selectedEntries.filter(entry => canEdit(entry));
    if (!targets.length) return;
    if (!isOnline || batchNeedsDeleteConfirmation(targets)) {
      setBatchConfirmDelete(true);
      return;
    }
    const [single] = targets;
    if (!single) return;
    unlockSelection();
    void deleteWithUndo(single);
  }

  const done = <button ref={selectionToggle} type="button" className="journal-selection-done" disabled={batchBusy} onClick={() => {
    focusSelectionToggle.current = true;
    unlockSelection();
  }}>{t("Journal.done")}</button>;
  return <>
    <MobileHead title={t("Journal.operations")} onBack={back} action={<div className="m-actions">
      {selectionMode ? compact && done : <GlassButton className="m-icon" data-history-opener="" type="button" aria-label={t("Journal.journalTools")} title={t("Journal.journalTools")} aria-haspopup="dialog" onClick={event => {
        sheets.rememberSheetOpener(event.currentTarget);
        setToolsVisible(true);
      }}>
        <Glyph name="ellipsis" />
      </GlassButton>}
    </div>} />
    {toolsVisible && <MobileSheet title={t("Journal.journalTools")} onClose={() => setToolsVisible(false)}>
      <div className="car-actions">
        <button className="auto-row" type="button" onClick={() => { setToolsVisible(false); openHistory(); }}>
          <Glyph name="history" /><span>{t("JournalTab.vehicleHistory")}</span><Glyph name="chevron-right" className="sm" />
        </button>
        {openBank && <button className="auto-row" type="button" onClick={() => { setToolsVisible(false); openBank(); }}>
          <Glyph name="receipt" /><span>{t("Expenses.bankStatementReconciliation")}</span><Glyph name="chevron-right" className="sm" />
        </button>}
        {openCsvImport && <button className="auto-row" type="button" onClick={() => { setToolsVisible(false); openCsvImport(); }}>
          <Glyph name="doc" /><span>{t("Expenses.importSpreadsheet")}</span><Glyph name="chevron-right" className="sm" />
        </button>}
        <button className="auto-row" type="button" onClick={() => {
          setToolsVisible(false);
          forms.openMaintenanceSheet({ kind: "ownership", section: "forecast" });
        }}>
          <Glyph name="chart" /><span>{t("Service.serviceForecast")}</span><Glyph name="chevron-right" className="sm" />
        </button>
      </div>
    </MobileSheet>}
    <div className={`money-journal${masterDetail ? " money-journal-split" : ""}`}>
      <div className="money-journal-master">
      <div className="money-journal-facets">
        <label className="mobile-journal-search" data-has-query={query ? "" : undefined}><Glyph name="search" className="md" />
          <input type="search" data-journal-search="" value={query} onChange={event => setQuery(event.target.value)} placeholder={searchLabel} aria-label={searchLabel} autoComplete="off" />
          {query && <button type="button" className="grid size-tap flex-none place-items-center rounded-circle bg-transparent border-0 text-secondary cursor-pointer" aria-label={t("JournalTab.clearSearch")} onClick={() => setQuery("")}><Glyph name="xmark" className="sm" /></button>}
        </label>
        <div className="mobile-journal-controls">
          <label className="mobile-journal-period">
            {compact ? <><span aria-hidden="true">{period === allPeriods ? t("Journal.allPeriods") : moneyMonth(period, "heading")}</span><Glyph name="chevron-down" /></> : t("Journal.period")}
            <select ref={periodRef} data-journal-period="" aria-label={t("Journal.period")} value={period} onChange={event => setPeriod(event.target.value)}>
              <option value={allPeriods}>{t("Journal.allPeriods")}</option>
              {months.map(month => <option key={month} value={month} data-journal-context={month === period && !availableMonths?.includes(month) ? "" : undefined}>{moneyMonth(month)}</option>)}
            </select>
          </label>
          {compact && <label className="journal-category">
            <span aria-hidden="true">{category ? moneyCategories[category].label : t("Journal.allCategories")}</span><Glyph name="chevron-down" />
            <select aria-label={t("Journal.operationCategory")} value={category ?? ""}
              onChange={event => setCategory(categories.find(key => key === event.target.value))}>
              <option value="">{t("Journal.allCategories")}</option>
              {categories.map(key => <option key={key} value={key}>{moneyCategories[key].label}</option>)}
            </select>
          </label>}
          <button type="button" data-journal-reset="" hidden={!filtered} aria-label={t("Journal.resetSearchAndFilters")} title={t("CarHistory.resetFilters")} onClick={() => {
            setQuery(""); setPeriod(allPeriods); setCategory(undefined); periodRef.current?.focus({ preventScroll: true });
          }}>{compact ? <Glyph name="xmark" className="sm" /> : t("CarHistory.resetFilters")}</button>
          {!selectionMode && canAddExpense && !isArchived && editableCount > 0 && <button ref={selectionToggle} type="button" className="journal-select-toggle min-h-tap min-w-tap whitespace-nowrap" data-journal-select=""
            onClick={() => {
              focusSelectionToggle.current = true;
              setRevealed(null);
              setSelected(null);
              setLinkedTrip(null);
              setSelectionMode(true);
            }}>{t("Journal.select")}</button>}
        </div>
        {!compact && <div className="mobile-journal-filters" data-journal-filters="" role="group" aria-label={t("Journal.operationCategory")}>
          <button type="button" data-filter="all" aria-pressed={category === undefined} onClick={() => setCategory(undefined)}>{t("Journal.allCategories")}</button>
          {categories.map(key => <button type="button" key={key} data-filter={moneyCategories[key].key} aria-pressed={category === key} onClick={() => setCategory(key)}>{moneyCategories[key].label}</button>)}
        </div>}
      </div>
      {selectionMode && <div className="journal-batch-bar sticky top-0 z-[3] flex flex-wrap items-center justify-between gap-2 my-2 px-3 py-2" role="toolbar" aria-label={t("Journal.batchActions")}>
        <div className="journal-batch-summary flex-auto flex flex-wrap items-center gap-2">
          <strong role="status" aria-atomic="true">
            {t("Journal.selectedCount", { count: selectedEntries.length })}
            {selectedTotal && <span data-journal-selected-total="">{selectedTotal}</span>}
          </strong>
          <button type="button" disabled={batchBusy || selectedEntries.length === editableCount} onClick={() => setSelectedIds(new Set(selectableIds))}>{t("Journal.selectAll")}</button>
          {selectedEntries.length > 0 && <button type="button" disabled={batchBusy} onClick={() => {
            setSelectedIds(new Set());
            selectionToggle.current?.focus({ preventScroll: true });
          }}>{t("Journal.clearSelection")}</button>}
          {!compact && done}
        </div>
        {selectedEntries.length > 0 && <div className="journal-batch-actions flex flex-wrap items-center gap-2">
          {canWriteNonFuel && <button type="button" disabled={batchBusy || !isOnline} onClick={() => {
            setDestructiveCategory(null);
            setBatchCategoryOpen(true);
          }}>{t("Journal.changeCategory")}</button>}
          <button type="button" className="danger" disabled={batchBusy || !isOnline} onClick={requestBatchDelete}><Glyph name="trash" className="sm" /> {t("Journal.delete")}</button>
        </div>}
      </div>}
      <section className="auto-section mobile-journal-results" aria-label={t("Journal.listOfOperations")} aria-busy={incomplete && !queryError}>
        <div className="mobile-journal-summary" role="status" aria-atomic="true">
          <span data-journal-count="">{incomplete ? (queryError ? "—" : t("Journal.loadingOperations")) : moneyOperationCount(count)}
            {queuedCounts.pending > 0 && <small className="block">{t("JournalTab.pending")} · {queuedCounts.pending}</small>}
            {queuedCounts.failed > 0 && <small className="block text-danger">{t("JournalTab.failedToSend")} · {queuedCounts.failed}</small>}
          </span>
          <span><span className={compact && !selectionMode ? "sr-only" : undefined}>{t("Journal.total")}</span> <b data-journal-total="">{incomplete ? "—" : total}</b></span>
        </div>
        <div className="op-list mobile-flat-list" data-journal-list="">
          {queryError && <div className="mobile-empty">
            <p role="alert">{queryError.error ? getErrorMessage(queryError.error) : t("Journal.operationsAreUnavailableOffline")}</p>
            <button type="button" className="mobile-text-button" onClick={() => {
              if (queryError === index) void index.refetch();
              if (queryError === logQuery) void logQuery.refetch();
              for (const result of queries) if (!result.data && (result.isError || result.isPaused)) void result.refetch();
            }}>{t("Journal.retry")}</button>
          </div>}
          {!count && !incomplete && <JournalEmpty type={!hasRecords ? "first" : !hasPeriodOps ? "period" : !hasCategoryOps ? "category" : "search"} readOnly={!canAddExpense} />}
          <VirtualRows items={sortedDays} threshold={12} itemKey={([day]) => day} estimate={([, entries]) => 42 + entries.length * (compact ? 68 : 52)}>
            {([day, entries], group) => <section {...group} className="money-day-group" aria-labelledby={`money-day-${day}`}>
            <DayHeading className="money-day" id={`money-day-${day}`}><time dateTime={day}>{day.length === 7 ? moneyMonth(day) : moneyDay(day, today)}</time></DayHeading>
            <div className="money-day-operations">
              <VirtualRows items={entries} itemKey={entry => "doneDate" in entry ? `service:${entry.id}` : entry.id} estimate={() => compact ? 68 : 52}>
              {(entry, row) =>
              "doneDate" in entry ? <JournalServiceLog measurement={row} log={entry} workshops={workshopNames.get(entry.id)}
                selectionMode={selectionMode}
                onOpen={opener => {
                  setRevealed(null);
                  sheets.handleOpenServiceLog(entry);
                  sheets.rememberSheetOpener(opener);
                }} /> : <JournalOperation measurement={row} entry={entry} today={today} currency={currency} work={works.get(entry.id)}
                fresh={expenses.freshId === entry.id} revealed={revealed === entry.id} selectionMode={selectionMode}
                inline={masterDetail && !("queuedStatus" in entry)}
                selected={selectedIds.has(entry.id)} active={masterDetail && linkedTrip == null && selected?.id === entry.id} onReveal={setRevealed}
                onToggleSelect={() => toggleBatchSelection(entry.id)}
                onSelect={(opener, action) => {
                  setRevealed(null);
                  if ("queuedStatus" in entry) sheets.handleOpenQueue();
                  else if (action === "edit") {
                    setTracked({ id: entry.id, before: entry });
                    expenses.handleOpenEditExpense(entry, opener);
                  } else if (action === "delete" && canInstantUndoDelete(entry) && isOnline) {
                    void deleteWithUndo(entry);
                  } else {
                    if (compact && !action) captureAnchor("expense-detail", opener);
                    operationOpener.current = opener;
                    setConfirmDelete(action === "delete");
                    setSelected(entry);
                  }
                }} />}
              </VirtualRows>
            </div>
          </section>}
          </VirtualRows>
        </div>
      </section>
      </div>
      {masterDetail && (selectedLinkedExpense
        ? linkedTrip != null
          ? <RoadTripDetails tripId={linkedTrip} onClose={() => closeDetails(true)} onBack={() => setLinkedTrip(null)} />
          : <MoneyExpenseDetails key={selectedLinkedExpense.id} mode="inline" expense={selectedLinkedExpense} confirmDelete={confirmDelete} onClose={() => closeDetails(true)} onEdit={before => {
            setTracked({ id: before.id, before });
            closeDetails(false);
          }} onOpenTrip={trip => setLinkedTrip(trip.id)} />
        : <aside className="master-detail-pane master-detail-empty-pane" aria-label={t("Journal.operationDetails")}>
          <div className="master-detail-empty" role="status">
            <Glyph name="receipt" />
            <p>{t("Journal.selectOperationToViewDetails")}</p>
          </div>
        </aside>)}
    </div>
    {batchCategoryOpen && canWriteNonFuel && <MobileSheet title={t("Journal.chooseCategory")} sub={t("Journal.selectedCount", { count: selectedEntries.length })} onClose={() => { if (!batchBusy) setBatchCategoryOpen(false); }} busy={batchBusy}>
      {destructiveCategory ? <div className="grid gap-3">
        <p role="alert">{t("R5Journal.clearVolume", { category: moneyCategories[destructiveCategory].label,
          count: volumeLossCount(selectedEntries, destructiveCategory) })}</p>
        <div className="batch-confirm-actions flex gap-2">
          <button type="button" className="btn-ghost" disabled={batchBusy} onClick={() => setDestructiveCategory(null)}>{t("Journal.keep")}</button>
          <button type="button" className="btn-ghost danger" disabled={batchBusy || !isOnline} onClick={() => void applyBatchCategory(destructiveCategory)}>{t("Journal.changeCategory")}</button>
        </div>
      </div> : <div className="car-actions batch-category-list">
        {allCategories.filter(key => selectedEntries.some(entry => entry.category !== key)).map(key => <button key={key} type="button" className="auto-row" disabled={batchBusy} onClick={() => void applyBatchCategory(key)}>
          <span className={`op-ico tint-${moneyCategories[key].key}`} style={{ color: moneyCategories[key].color }}><Glyph name={moneyCategories[key].glyph} /></span>
          <span>{moneyCategories[key].label}</span>
        </button>)}
      </div>}
    </MobileSheet>}
    {batchConfirmDelete && <MobileSheet title={t("Journal.deleteSelectedTitle")} onClose={() => { if (!batchBusy) setBatchConfirmDelete(false); }} busy={batchBusy}
      footer={<div className="batch-confirm-actions flex gap-2">
        <button type="button" className="btn-ghost" disabled={batchBusy} onClick={() => setBatchConfirmDelete(false)}>{t("Journal.keep")}</button>
        <button type="button" className="btn-ghost danger" disabled={batchBusy || !isOnline} onClick={() => void deleteBatch(selectedEntries)}>
          {batchBusy ? t("MoneyExpenseDetails.deleting") : t("Journal.delete")}
        </button>
      </div>}>
      <p className="batch-confirm-text text-caption text-content">{t("Journal.deleteSelectedBody", { count: selectedEntries.length })}</p>
      {selectedEntries.some(entry => entry.attachmentCount > 0) && <p className="batch-confirm-text text-caption text-content">{t("Journal.batchDeleteAttachmentsWarning")}</p>}
      {!isOnline && <p className="batch-confirm-text text-caption text-content" role="status">{t("MoneyExpenseDetails.anInternetConnectionIsNeededToDeleteAn")}</p>}
    </MobileSheet>}
    {!masterDetail && (linkedTrip != null ? <RoadTripDetails tripId={linkedTrip} onClose={() => closeDetails(true)} onBack={() => setLinkedTrip(null)} />
      : selectedLinkedExpense && <MoneyExpenseDetails key={selectedLinkedExpense.id} expense={selectedLinkedExpense} confirmDelete={confirmDelete} onClose={() => closeDetails(true)} onEdit={before => {
        setTracked({ id: before.id, before });
        closeDetails(false);
      }} onOpenTrip={trip => setLinkedTrip(trip.id)} />)}
  </>;
}
