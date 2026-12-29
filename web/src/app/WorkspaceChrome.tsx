import { BrandMark } from "../components/Icons.tsx";
import { StaggerList } from "../lib/motion/StaggerList.tsx";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { useCarScope } from "../lib/car-scope.ts";
import { displayCarName } from "../lib/car-name.ts";
import { todayIso } from "../lib/date.ts";
import { t } from "../lib/i18n.ts";
import { isEditableShortcutTarget, resolveWorkspaceShortcut } from "../lib/keyboard-shortcuts.ts";
import { LOG_LABELS } from "../lib/maintenance-format.ts";
import { formatKopecks } from "../lib/money.ts";
import type { TabId } from "../lib/tab-memory.ts";
import { useMobile, type MobilePage } from "../mobile/context.ts";
import { moneyCategories, moneyDay, moneyMonth, signedMoneyAmount } from "../mobile/MoneyData.ts";
import { hasFreshMileage, serviceDay, taskLabels } from "../mobile/ServiceData.ts";
import { AvatarImage, Glyph, MobileSheet } from "../mobile/ui.tsx";
import { moveSearchIndex, type ActionSearchItem, type SearchSectionId, type UnifiedSearchResult } from "./command-search-model.ts";
import { useUnifiedSearch } from "./useUnifiedSearch.ts";
import "./WorkspaceChrome.css";

export type PrimaryTabId = Exclude<TabId, "journal" | "car">;

export const sections = [
  { id: "overview", page: "garage", name: t("WorkspaceChrome.car"), icon: "car" },
  { id: "maintenance", page: "service", name: t("WorkspaceChrome.service"), icon: "wrench" },
  { id: "assistant", page: "assistant", name: t("WorkspaceChrome.assistant"), icon: "sparkles" },
  { id: "expenses", page: "expenses", name: t("WorkspaceChrome.expenses"), icon: "chart" },
  { id: "more", page: "more", name: t("WorkspaceChrome.more"), icon: "more" },
] as const;

export function sectionFor(page: MobilePage) {
  if (page === "journal") return "expenses";
  if (page === "road" || page === "market" || page === "profile") return "more";
  return page;
}

export function WorkspaceSidebar({ children, onOpenPortfolio }: { children: ReactNode; onOpenPortfolio?: () => void }) {
  const { car, openGarage, openProfile, profileRef, user, isArchived, readOnly } = useMobile();
  return <aside className="workspace-rail" aria-label={t("WorkspaceChrome.mainNavigation")}>
    <div className="workspace-brand"><BrandMark /><b>{t("WorkspaceChrome.checkIn")}</b></div>
    <button type="button" className="rail-vehicle" onClick={event => {
      event.currentTarget.focus({ preventScroll: true });
      openGarage();
    }} aria-haspopup="dialog"
      title={t("WorkspaceChrome.selectVehicle") + ": " + displayCarName(car.name)}>
      <Glyph name="car" /><span><span className="sr-only">{t("WorkspaceChrome.selectVehicle")}: </span>
        <b>{displayCarName(car.name)}</b><small>{isArchived ? t("WorkspaceChrome.archived")
        : readOnly ? t("WorkspaceChrome.readOnly") : car.plate || t("WorkspaceChrome.myCars")}</small></span>
      <Glyph name="chevron-right" className="sm" />
    </button>
    {children}
    <div className="rail-footer">
      {onOpenPortfolio && <button type="button" className="rail-portfolio" onClick={onOpenPortfolio}
        aria-label={t("WorkspaceChrome.garageSummary")} title={t("WorkspaceChrome.garageSummary")}>
        <Glyph name="chart" /><span>{t("WorkspaceChrome.garageSummary")}</span>
      </button>}
      <button type="button" className="rail-profile" ref={profileRef} onClick={openProfile}
        title={user.displayName || t("WorkspaceChrome.profileAndSettings")} aria-label={t("WorkspaceChrome.profileAndSettings")}>
        <span className="avatar" aria-hidden="true"><AvatarImage /></span>
        <span><b>{t("WorkspaceChrome.profileAndSettings")}</b></span>
        <Glyph name="sliders" />
      </button>
    </div>
  </aside>;
}

const searchSectionLabels: Record<SearchSectionId, string> = {
  actions: t("WorkspaceChrome.actions"),
  expenses: t("WorkspaceChrome.expenses"),
  service: t("WorkspaceChrome.service"),
  maintenance: t("WorkspaceChrome.maintenance"),
  partsNotes: t("WorkspaceChrome.partsAndNotes"),
};

export function CommandSearch({ close }: { close: () => void }) {
  const { navigate, openJournal, openParking, openExpense, openComposer, openGarage, readOnly, isArchived,
    sheets, forms, openServiceBook, openEstimate, openBank, isOnline, car, maintenance, expenses } = useMobile();
  const { currency } = useCarScope();
  const [query, setQuery] = useState("");
  const [index, setIndex] = useState(0);
  const input = useRef<HTMLInputElement>(null);
  const choices: ActionSearchItem[] = [
    ...sections.map(item => ({
      id: "section:" + item.id,
      name: item.name,
      icon: item.icon,
      keywords: item.page,
      run: () => navigate(item.page),
    })),
    ...(!readOnly ? [
      { id: "new-record", name: t("WorkspaceChrome.newRecord"), icon: "compose", run: () => openComposer() },
      { id: "new-expense", name: t("WorkspaceChrome.newExpense"), icon: "plus", run: () => openExpense() },
    ] : []),
    { id: "journal", name: t("WorkspaceChrome.operationsJournal"), icon: "receipt", run: () => openJournal() },
    { id: "road", name: t("WorkspaceChrome.onTheRoad"), icon: "map", run: () => navigate("road") },
    ...(!isArchived ? [{ id: "parking", name: t("WorkspaceChrome.parking"), icon: "parking", run: openParking }] : []),
    { id: "market", name: t("WorkspaceChrome.marketplace"), icon: "box", run: () => navigate("market") },
    { id: "cars", name: t("WorkspaceChrome.myCars"), icon: "car", run: openGarage },
    { id: "profile", name: t("WorkspaceChrome.profileAndSettings"), icon: "person", run: () => navigate("profile") },
    { id: "passport", name: t("CarPassportSection.vehiclePassport"), icon: "doc", run: () => sheets.handleOpenCarSheet("passport") },
    { id: "service-book", name: t("App.serviceBook"), icon: "journal", run: openServiceBook },
    ...(openEstimate ? [{ id: "estimate", name: t("Service.checkEstimate"), icon: "wrench", run: openEstimate }] : []),
    { id: "forecast", name: t("Service.serviceForecast"), icon: "chart", run: () => forms.openMaintenanceSheet({ kind: "ownership", section: "forecast" }) },
    ...(openBank ? [{ id: "bank", name: t("Expenses.bankStatement"), icon: "receipt", run: openBank }] : []),
  ];
  const maintenanceItems = maintenance.maintenanceQuery.data?.items ?? [];
  const { sections: groups, flat, searching } = useUnifiedSearch({
    query,
    actions: choices,
    isOnline,
    maintenance: maintenanceItems,
  });
  const selectedIndex = flat.length ? Math.min(index, flat.length - 1) : 0;
  const selected = flat[selectedIndex];
  const indexById = new Map(flat.map((item, i) => [item.id, i]));
  const today = todayIso();
  const freshMileage = hasFreshMileage(car.odometerUpdatedAt);
  useEffect(() => { input.current?.focus({ preventScroll: true }); }, []);
  useEffect(() => { document.getElementById("command-" + selectedIndex)?.scrollIntoView({ block: "nearest" }); }, [selectedIndex]);

  function runResult(result: UnifiedSearchResult) {
    close();
    if (result.kind === "action") result.action.run();
    else if (result.kind === "expense") expenses.handleOpenEditExpense(result.expense);
    else if (result.kind === "serviceLog") sheets.handleOpenServiceLog(result.serviceLog);
    else if (result.kind === "maintenance") forms.openMaintenanceItem(result.item);
    else if (result.kind === "part") forms.openMaintenanceSheet({ kind: "ownership", section: "parts", focusPartId: result.part.id });
    else sheets.handleOpenNote(result.note);
  }

  function resultTitle(result: UnifiedSearchResult) {
    if (result.kind === "action") return result.action.name;
    if (result.kind === "expense") return result.expense.comment.trim() || moneyCategories[result.expense.category].label;
    if (result.kind === "serviceLog") return result.serviceLog.title;
    if (result.kind === "maintenance") return result.item.title;
    if (result.kind === "part") return result.part.name || result.part.sku;
    return result.note.text.trim() || result.note.fileName || (result.note.kind === "issue" ? t("Home.issue2") : t("Home.note"));
  }

  function resultMeta(result: UnifiedSearchResult) {
    if (result.kind === "action") return "";
    if (result.kind === "expense") {
      const category = moneyCategories[result.expense.category].label;
      const day = moneyDay(result.expense.date, today, result.expense.datePrecision);
      return result.expense.comment.trim() ? `${category} · ${day}` : day;
    }
    if (result.kind === "serviceLog") {
      return [LOG_LABELS[result.serviceLog.kind], serviceDay(result.serviceLog.doneDate)].filter(Boolean).join(" · ");
    }
    if (result.kind === "maintenance") {
      return taskLabels(result.item, currency, freshMileage).right;
    }
    if (result.kind === "part") {
      return [result.part.manufacturer, result.part.sku].filter(Boolean).join(" · ");
    }
    return [result.note.kind === "issue" ? t("Home.issue2") : t("Home.note"), result.note.createdAt.slice(0, 10)]
      .filter(Boolean).join(" · ");
  }

  function resultRight(result: UnifiedSearchResult) {
    if (result.kind === "expense") {
      return formatKopecks(signedMoneyAmount(result.expense), {
        currency: result.expense.ledgerCurrency ?? currency,
      });
    }
    if (result.kind === "serviceLog" && result.serviceLog.amountKopecks != null) {
      return formatKopecks(result.serviceLog.amountKopecks, { currency });
    }
    if (result.kind === "part" && result.part.amountKopecks != null) {
      return formatKopecks(result.part.amountKopecks, { currency });
    }
    return null;
  }

  function resultGlyph(result: UnifiedSearchResult) {
    if (result.kind === "action") return result.action.icon;
    if (result.kind === "expense") return moneyCategories[result.expense.category].glyph;
    if (result.kind === "serviceLog") return result.serviceLog.kind === "document" ? "doc" : "wrench";
    if (result.kind === "maintenance") return result.item.kind === "document" ? "doc" : "wrench";
    if (result.kind === "part") return "box";
    return result.note.kind === "issue" ? "alert" : "doc";
  }

  return <MobileSheet title={t("WorkspaceChrome.searchTheApp")} className="workspace-search" onClose={close}>
    <input type="search" ref={input} className="input" role="combobox" autoComplete="off" aria-autocomplete="list"
      aria-label={t("WorkspaceChrome.searchRecordsAndActions")} placeholder={t("WorkspaceChrome.searchRecordsAndActions")}
      aria-controls={flat.length ? "workspace-commands" : undefined} aria-expanded={flat.length > 0}
      aria-activedescendant={selected ? "command-" + selectedIndex : undefined}
      value={query} onChange={event => { setIndex(0); setQuery(event.target.value); }}
      onKeyDown={event => {
        if (event.nativeEvent.isComposing || !flat.length) return;
        if (event.key === "ArrowUp" || event.key === "ArrowDown") {
          event.preventDefault();
          const delta = event.key === "ArrowUp" ? -1 : 1;
          setIndex(current => moveSearchIndex(Math.min(current, flat.length - 1), delta, flat.length));
        } else if (event.key === "Enter" && selected) {
          event.preventDefault();
          runResult(selected);
        }
      }} />
    {searching && <p role="status" className="command-search-status">{t("WorkspaceChrome.searching")}</p>}
    {groups.length > 0 && <StaggerList id="workspace-commands" role="listbox" aria-label={t("WorkspaceChrome.searchTheApp")}>
      {groups.map(section => {
        const labelId = `command-section-${section.id}`;
        return <div key={section.id} className="command-section" role="group" aria-labelledby={labelId}>
          <h3 id={labelId} className="command-section-title">{searchSectionLabels[section.id]}</h3>
          {section.items.map(item => {
            const i = indexById.get(item.id) ?? 0;
            const right = resultRight(item);
            return <button type="button" id={"command-" + i} key={item.id} className="auto-row" role="option"
              aria-selected={selectedIndex === i} tabIndex={-1} onClick={() => runResult(item)}>
              <Glyph name={resultGlyph(item)} />
              <span className="command-result-main">
                <b>{resultTitle(item)}</b>
                {resultMeta(item) && <small>{resultMeta(item)}</small>}
              </span>
              {right && <strong>{right}</strong>}
            </button>;
          })}
        </div>;
      })}
    </StaggerList>}
    {!flat.length && !searching && <p role="status" className="mobile-empty">{t("WorkspaceChrome.nothingFound")}</p>}
  </MobileSheet>;
}

export function WorkspaceToolbar({ children, disabled }: { children: ReactNode; disabled: boolean }) {
  const { platform, page, onChangeTheme, journal, navigate, openComposer, openExpense, readOnly } = useMobile();
  const [search, setSearch] = useState(false);
  const [shortcuts, setShortcuts] = useState(false);
  const mac = platform === "mac";
  const title = sections.find(item => item.page === sectionFor(page))!.name;
  useEffect(() => {
    if (disabled) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing || isEditableShortcutTarget(event.target)) return;
      if (shortcuts) {
        if (event.key === "?" && !event.metaKey && !event.ctrlKey && !event.altKey) {
          event.preventDefault();
          setShortcuts(false);
        }
        return;
      }
      const overlayOpen = Boolean(document.querySelector('dialog[open], [role="menu"], [role="dialog"][data-open="true"]'));
      const shortcut = resolveWorkspaceShortcut(event, {
        readOnly, mac, sectionCount: sections.length, overlayOpen,
      });
      if (!shortcut) return;
      event.preventDefault();
      if (shortcut.kind === "section") navigate(sections[shortcut.index]!.page);
      else if (shortcut.kind === "search") setSearch(true);
      else if (shortcut.kind === "new-record") openComposer();
      else if (shortcut.kind === "new-expense") openExpense();
      else setShortcuts(true);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [disabled, mac, readOnly, shortcuts, navigate, openComposer, openExpense]);
  return <header className="workspace-toolbar">
    <div><h1>{title}</h1>{page === "expenses" && <p>{moneyMonth(journal.month, "heading")}</p>}</div>
    <button type="button" className="workspace-find" title={t("WorkspaceChrome.searchTheApp")}
      aria-keyshortcuts={mac ? "Meta+k" : "Control+k"} onClick={event => {
        event.currentTarget.focus({ preventScroll: true });
        setSearch(true);
      }}>
      <Glyph name="search" /><span>{t("WorkspaceChrome.search")}</span><kbd>{mac ? "⌘K" : "Ctrl K"}</kbd>
    </button>
    <button type="button" className="workspace-theme" title={t("WorkspaceChrome.switchTheme")}
      aria-label={t("WorkspaceChrome.switchTheme")}
      onClick={() => onChangeTheme(document.documentElement.dataset.theme === "dark" ? "light" : "dark")}>
      <Glyph name="moon" /><Glyph name="sun" />
    </button>
    {page === "garage" && <div id="toolbar-events" />}
    {children}
    {search && <CommandSearch close={() => setSearch(false)} />}
    {shortcuts && <MobileSheet className="shortcut-sheet" title={t("WorkspaceChrome.keyboardShortcuts")} onClose={() => setShortcuts(false)}>
      <dl className="shortcut-list">
        <div className="shortcut-row"><dt>{t("WorkspaceChrome.searchTheApp")}</dt><dd><kbd>{mac ? "⌘K" : "Ctrl+K"}</kbd></dd></div>
        <div className="shortcut-row"><dt>{t("WorkspaceChrome.newRecord")}</dt><dd><kbd>N</kbd></dd></div>
        <div className="shortcut-row"><dt>{t("WorkspaceChrome.newExpense")}</dt><dd><kbd>E</kbd></dd></div>
        <div className="shortcut-row"><dt>{t("WorkspaceChrome.sectionsShortcut")}</dt><dd><kbd>1–5</kbd></dd></div>
        <div className="shortcut-row"><dt>{t("WorkspaceChrome.shortcutsHelp")}</dt><dd><kbd>?</kbd></dd></div>
      </dl>
    </MobileSheet>}
  </header>;
}
