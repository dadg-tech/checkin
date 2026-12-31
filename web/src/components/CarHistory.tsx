import { VirtualRows, type RowMeasurement } from "../ui/VirtualRows.tsx";
import { t } from "../lib/i18n.ts";
import { useModuleFeatures } from "../lib/module-features.ts";
import { useMemo, useRef, useState } from "react";
import type { CarIssue, CarResponse, Expense, ServiceLog } from "@shared/types";
import { HeroImage, studioCar } from "../ui/HeroImage.tsx";
import { getErrorMessage } from "../lib/api.ts";
import { buildHistory, filterHistory, historyKinds, type HistoryEntry, type HistoryFilter } from "../lib/car-history.ts";
import { formatDateRu, formatMonthRu } from "../lib/date.ts";
import { LOG_LABELS } from "../lib/maintenance-format.ts";
import { formatOdometerKm, formatWrappableKopecks, signedMoneyAmount } from "../lib/money.ts";
import { useCarHistoryQuery } from "../lib/queries.ts";
import { isBmw, recordCount } from "../lib/service-map.ts";
import { useTabFilter } from "../lib/tab-memory.ts";
import { useOptionalWorkspaceSession } from "../lib/workspace-session.ts";
import { CarCover } from "./CarCover.tsx";
import { Icon } from "../ui/Icon.tsx";
import { RecordByline } from "./RecordByline.tsx";
import "./CarHistory.css";

interface EntryActions {
  onEditExpense: (expense: Expense) => void;
  onOpenServiceLog: (log: ServiceLog) => void;
  onOpenIssue: (issue: CarIssue) => void;
}

interface CarHistoryProps extends EntryActions {
  carName: string;
  car?: CarResponse;
  onBack: () => void;
  fromVehicle: boolean;
  onAddExpense?: () => void;
}

const pageSize = 40;
const initial: HistoryFilter = { year: "", month: "", kind: "all", search: "", oldestFirst: false, limit: pageSize };

function Months({ year, selected, counts, onSelect }: {
  year: string;
  selected: string;
  counts: number[];
  onSelect: (month: string) => void;
}) {
  const peak = Math.max(...counts, 1);
  return (
    <div className="history-months" role="group" aria-label={t("CarHistory.eventsByMonth")}>
      {counts.map((count, i) => {
        const month = `${year}-${String(i + 1).padStart(2, "0")}`;
        const name = formatMonthRu(month);
        const label = `${name}, ${recordCount(count)}`;
        return (
          <button type="button" key={month} disabled={!count && month !== selected} title={label} aria-label={label}
            aria-pressed={month === selected} onClick={() => onSelect(month === selected ? "" : month)}>
            <span className="history-bar" style={{ height: `${Math.round(52 * count / peak)}px` }} />
            <span>{name.slice(0, 3)}</span>
          </button>
        );
      })}
    </div>
  );
}

function EntryIcon({ item }: { item: HistoryEntry }) {
  switch (item.kind) {
    case "reading": return <Icon name="gauge" />;
    case "inspection": return <Icon name="checklist" />;
    case "issue": return <Icon name={item.issue.status === "resolved" ? "check" : "alert"} />;
    case "tires": return <Icon name={item.change.season === "winter" ? "snow" : "sun"} />;
    case "operation": return <Icon name={item.expense?.category ?? "service"} />;
  }
}

function TimelineEntry({ item, actions, measurement, expanded, toggle }: {
  item: HistoryEntry;
  actions: EntryActions;
  measurement?: RowMeasurement;
  expanded: boolean;
  toggle: () => void;
}) {
  const expense = item.kind === "operation" ? item.expense : undefined;
  const logs = item.kind === "operation" ? item.logs : [];
  const files = expense?.attachmentCount || logs.some(log => log.attachmentCount);
  const author = item.kind === "reading" ? item.reading.createdBy
    : item.kind === "issue" ? item.issue.createdBy : expense?.createdBy ?? logs[0]?.createdBy;
  const expandable = item.kind === "inspection" || (!!expense && logs.length > 0);
  const content = (
    <>
      <span className="history-marker grid place-items-center flex-none" data-category={expense?.category ?? (logs.length ? "service" : undefined)}>
        <EntryIcon item={item} />
      </span>
      <span className="history-copy">
        <span className="history-meta block">
          <time dateTime={item.date}>{formatDateRu(item.date)}</time> · {item.label}
          {files ? <Icon name="clip" size={14} /> : null}
        </span>
        <strong>{item.title}</strong>
        <span className="history-values tnum">
          {expense && <b>{formatWrappableKopecks(signedMoneyAmount(expense))}</b>}
          {item.km !== null && <span>{formatOdometerKm(item.km)}</span>}
        </span>
        <RecordByline author={author} />
      </span>
    </>
  );

  function open() {
    if (expandable) toggle();
    else if (expense) actions.onEditExpense(expense);
    else if (logs[0]) actions.onOpenServiceLog(logs[0]);
    else if (item.kind === "issue") actions.onOpenIssue(item.issue);
  }

  return (
    <li {...measurement} className="history-entry" data-kind={item.kind}>
      {item.kind === "reading" || item.kind === "tires" ? (
        <div className="history-row flex gap-3 wrap-anywhere">{content}</div>
      ) : (
        <button type="button" className="history-row flex gap-3 wrap-anywhere" onClick={open}
          aria-expanded={expandable ? expanded : undefined} aria-haspopup={expandable ? undefined : "dialog"}>
          {content}
          <Icon name="next" size={17} />
        </button>
      )}
      {expanded && item.kind === "inspection" && (
        <ul className="history-inspection">
          {item.inspection.items.map((text, i) => {
            const failed = item.inspection.failedIndexes.includes(i);
            return <li key={i}><span>{text}</span><b data-failed={failed}>{failed ? t("CarHistory.failed") : t("CarHistory.ok")}</b></li>;
          })}
        </ul>
      )}
      {expanded && expense && logs.length > 0 && (
        <div className="history-visit">
          {logs.map(log => (
            <button type="button" key={log.id} aria-haspopup="dialog" onClick={() => actions.onOpenServiceLog(log)}>
              <span>
                {LOG_LABELS[log.kind]} · {log.title}
                {log.odometerKm !== null && log.odometerKm !== item.km && ` · ${formatOdometerKm(log.odometerKm)}`}
                <RecordByline author={log.createdBy} />
              </span>
              <Icon name="next" size={16} />
            </button>
          ))}
          <button type="button" aria-haspopup="dialog" onClick={() => actions.onEditExpense(expense)}>
            {t("CarHistory.openExpense")}<Icon name="next" size={16} />
          </button>
        </div>
      )}
    </li>
  );
}

export default function CarHistory({ car, carName, onBack, fromVehicle, onAddExpense, ...actions }: CarHistoryProps) {
  const compact = useOptionalWorkspaceSession()?.platform === "mobile";
  const Heading = compact ? "h1" : "h2";
  const SectionHeading = compact ? "h2" : "h3";
  const backLabel = fromVehicle ? t("CarHistory.backToVehicle") : t("CarHistory.backToTransactions");
  const [filter, setFilter] = useTabFilter("history", initial);
  const search = useRef<HTMLInputElement>(null);
  const [expanded, setExpanded] = useState(() => new Set<string>());
  function toggle(key: string) {
    setExpanded(previous => {
      const next = new Set(previous);
      if (!next.delete(key)) next.add(key);
      return next;
    });
  }
  const query = useCarHistoryQuery(filter.year);
  const data = query.data;
  const year = data?.year ?? filter.year;
  // The latest recorded year can change after an edit or a refresh from Telegram.
  const month = filter.month.startsWith(year) ? filter.month : "";
  const entries = useMemo(() => data ? buildHistory(data) : [], [data]);
  const { items, counts, totalKopecks } = useMemo(() =>
    filterHistory(entries, { ...filter, month }), [entries, filter, month]);
  const groups = new Map<string, HistoryEntry[]>();
  for (const item of items.slice(0, filter.limit)) {
    const month = item.date.slice(0, 7);
    const group = groups.get(month) ?? [];
    group.push(item);
    groups.set(month, group);
  }

  function update(patch: Partial<HistoryFilter>) {
    setFilter(current => ({ ...current, limit: pageSize, ...patch }));
  }

  const unavailable = query.isError || (query.isPaused && !data);
  const custom = car?.coverSource === "custom";
  const studio = useModuleFeatures().bmw && car && car.coverSource === "default" && isBmw(car);
  return (
    <section className="car-history" aria-labelledby="history-heading">
      <header className="history-heading">
        <button type="button" className="section-action min-w-tap" aria-label={backLabel} onClick={onBack}>
          <Icon name="chevron-left" size={22} /><span>{backLabel}</span>
        </button>
        <Heading id="history-heading" className="desktop-page-title">{t("CarHistory.vehicleHistory")}</Heading>
        <select aria-label={t("CarHistory.historyYear")} value={year} onChange={event => update({ year: event.target.value, month: "" })}>
          {!data?.availableYears.includes(year) && <option value={year}>{year || "…"}</option>}
          {data?.availableYears.map(value => <option key={value} value={value}>{value}</option>)}
        </select>
      </header>

      {unavailable ? (
        <div className="ios-group empty-state" role="alert">
          <strong>{query.isPaused ? t("CarHistory.historyUnavailableOffline") : t("CarHistory.couldNotLoadHistory")}</strong>
          {query.error && <span className="empty-state-sub">{getErrorMessage(query.error)}</span>}
          <button type="button" className="empty-cta" onClick={() => void query.refetch()}>{t("CarHistory.retry")}</button>
          {filter.year && <button type="button" className="section-action" onClick={() => setFilter(initial)}>{t("CarHistory.backToLatestRecords")}</button>}
        </div>
      ) : !data ? (
        <div className="empty-state" role="status">{t("CarHistory.loadingHistory")}</div>
      ) : !entries.length ? (
        <div className="ios-group empty-state">
          <Icon name="history" size={32} />
          <strong role="status">{data.availableYears.length ? t("CarHistory.noRecordsForThisYear") : t("CarHistory.noHistoryYet")}</strong>
          <span className="empty-state-sub">{t("CarHistory.expensesWorkInspectionsAndOdometerReadingsWillAppear")}</span>
          {onAddExpense && <button type="button" className="empty-cta" onClick={onAddExpense}>{t("CarHistory.addExpense")}</button>}
        </div>
      ) : (
        <div className="history-layout grid gap-4 grid-cols-1">
          <div className="history-panel ios-group">
            <div className="history-vehicle">
              <div>
                <SectionHeading>{carName}</SectionHeading>
                <span>{month ? formatMonthRu(month) : t("CarHistory.allOfYear", { year: year })}</span>
              </div>
              {studio ? (
                <HeroImage src={studioCar} width="1220" height="555" fetchPriority="auto" />
              ) : car && car.coverSource !== "default" ? (
                <CarCover src={car.photoPreviewUrl ?? car.coverUrl} photo={custom ? car : undefined} alt="" />
              ) : <Icon name="car" size={40} />}
            </div>
            <div className="history-totals" role="status">
              <span>{recordCount(items.length)}<small className="block text-secondary">{t("CarHistory.netSpending")}</small></span>
              <strong className="tnum">{formatWrappableKopecks(totalKopecks)}</strong>
            </div>
            <Months year={year} counts={counts} selected={month} onSelect={month => update({ month })} />
            <div className="history-chart-caption min-h-tap grid place-items-center">
              {month ? (
                <button type="button" className="section-action" onClick={() => update({ month: "" })}>
                  {t("CarHistory.showFullYear")}
                </button>
              ) : t("CarHistory.recordsPerMonth")}
            </div>
          </div>

          <div className="history-timeline min-w-0">
            <div className="search-bar-wrap flex items-center gap-2">
              <Icon name="search" size={18} />
              <input ref={search} className="search-bar-input min-w-0 min-h-tap" type="search" aria-label={t("CarHistory.searchHistory")}
                placeholder={t("CarHistory.searchYear", { year: year })} value={filter.search}
                onChange={event => update({ search: event.target.value })} />
              {filter.search && (
                <button type="button" className="search-clear-btn grid place-items-center" aria-label={t("CarHistory.clearSearch")}
                  onClick={() => { update({ search: "" }); search.current?.focus(); }}>
                  <Icon name="close" size={16} />
                </button>
              )}
            </div>
            <div className="history-options">
              <select aria-label={t("CarHistory.eventType")} value={filter.kind}
                onChange={event => update({ kind: event.target.value as HistoryFilter["kind"] })}>
                {Object.entries(historyKinds).map(([id, label]) => <option key={id} value={id}>{label}</option>)}
              </select>
              <button type="button" className="section-action" onClick={() => update({ oldestFirst: !filter.oldestFirst })}>
                <Icon name="sort" size={16} />
                {filter.oldestFirst ? t("CarHistory.oldestFirst") : t("CarHistory.newestFirst")}
              </button>
            </div>
            {!items.length && (
              <div className="ios-group empty-state">
                <strong role="status">{t("CarHistory.noResults")}</strong>
                <button type="button" className="empty-cta" onClick={() => setFilter({ ...initial, year: filter.year })}>
                  {t("CarHistory.resetFilters")}
                </button>
              </div>
            )}
            <VirtualRows items={Array.from(groups)} threshold={filter.limit > pageSize ? 4 : 12} itemKey={([month]) => month} estimate={([, group]) => 52 + 100 * group.length}>
              {([month, group], section) => <section {...section} className="history-group" aria-labelledby={`history-${month}`}>
                <SectionHeading id={`history-${month}`}>{formatMonthRu(month)}</SectionHeading>
                <ol>
                  <VirtualRows ordered items={group} itemKey={item => item.key} estimate={() => 100}>
                    {(item, row) => <TimelineEntry measurement={row} item={item} actions={actions}
                      expanded={expanded.has(item.key)} toggle={() => toggle(item.key)} />}
                  </VirtualRows>
                </ol>
              </section>}
            </VirtualRows>
            {items.length > filter.limit && (
              <button className="empty-cta" type="button" onClick={() => update({ limit: filter.limit + pageSize })}>
                {t("CarHistory.showMore")}
              </button>
            )}
          </div>
        </div>
      )}
    </section>
  );
}
