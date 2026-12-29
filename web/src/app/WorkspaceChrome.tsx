import { BrandMark } from "../components/Icons.tsx";
import { StaggerList } from "../lib/motion/StaggerList.tsx";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { displayCarName } from "../lib/car-name.ts";
import { t } from "../lib/i18n.ts";
import { isEditableShortcutTarget, resolveWorkspaceShortcut } from "../lib/keyboard-shortcuts.ts";
import type { TabId } from "../lib/tab-memory.ts";
import { useMobile, type MobilePage } from "../mobile/context.ts";
import { moneyMonth } from "../mobile/MoneyData.ts";
import { AvatarImage, Glyph, MobileSheet } from "../mobile/ui.tsx";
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

export function CommandSearch({ close }: { close: () => void }) {
  const { navigate, openJournal, openParking, openExpense, openComposer, openGarage, readOnly, isArchived,
    sheets, forms, openServiceBook, openEstimate, openBank } = useMobile();
  const [query, setQuery] = useState("");
  const [index, setIndex] = useState(0);
  const input = useRef<HTMLInputElement>(null);
  const choices = [
    ...sections.map(item => ({ ...item, run: () => navigate(item.page) })),
    ...(!readOnly ? [
      { name: t("WorkspaceChrome.newRecord"), icon: "compose", run: () => openComposer() },
      { name: t("WorkspaceChrome.newExpense"), icon: "plus", run: () => openExpense() },
    ] : []),
    { name: t("WorkspaceChrome.operationsJournal"), icon: "receipt", run: () => openJournal() },
    { name: t("WorkspaceChrome.onTheRoad"), icon: "map", run: () => navigate("road") },
    ...(!isArchived ? [{ name: t("WorkspaceChrome.parking"), icon: "parking", run: openParking }] : []),
    { name: t("WorkspaceChrome.marketplace"), icon: "box", run: () => navigate("market") },
    { name: t("WorkspaceChrome.myCars"), icon: "car", run: openGarage },
    { name: t("WorkspaceChrome.profileAndSettings"), icon: "person", run: () => navigate("profile") },
    { name: t("CarPassportSection.vehiclePassport"), icon: "doc", run: () => sheets.handleOpenCarSheet("passport") },
    { name: t("App.serviceBook"), icon: "journal", run: openServiceBook },
    ...(openEstimate ? [{ name: t("Service.checkEstimate"), icon: "wrench", run: openEstimate }] : []),
    { name: t("Service.serviceForecast"), icon: "chart", run: () => forms.openMaintenanceSheet({ kind: "ownership", section: "forecast" }) },
    ...(openBank ? [{ name: t("Expenses.bankStatement"), icon: "receipt", run: openBank }] : []),
  ];
  const term = query.trim().toLocaleLowerCase();
  const results = term ? choices.filter(item => item.name.toLocaleLowerCase().includes(term)) : choices;
  const selected = results[index];
  useEffect(() => { input.current?.focus({ preventScroll: true }); }, []);
  useEffect(() => { document.getElementById("command-" + index)?.scrollIntoView({ block: "nearest" }); }, [index]);
  function choose(run: () => void) { close(); run(); }
  return <MobileSheet title={t("WorkspaceChrome.searchTheApp")} className="workspace-search" onClose={close}>
    <input type="search" ref={input} className="input" role="combobox" autoComplete="off" aria-autocomplete="list"
      aria-label={t("WorkspaceChrome.sectionOrAction")} placeholder={t("WorkspaceChrome.sectionOrAction")}
      aria-controls={results.length ? "workspace-commands" : undefined} aria-expanded={results.length > 0}
      aria-activedescendant={selected ? "command-" + index : undefined}
      value={query} onChange={event => { setIndex(0); setQuery(event.target.value); }}
      onKeyDown={event => {
        if (event.nativeEvent.isComposing || !results.length) return;
        if (event.key === "ArrowUp" || event.key === "ArrowDown") {
          event.preventDefault();
          setIndex((index + (event.key === "ArrowUp" ? -1 : 1) + results.length) % results.length);
        } else if (event.key === "Enter" && selected) {
          event.preventDefault();
          choose(selected.run);
        }
      }} />
    {results.length > 0 && <StaggerList id="workspace-commands" role="listbox" aria-label={t("WorkspaceChrome.actions")}>
      {results.map((item, i) => <button type="button" id={"command-" + i} key={item.name} className="auto-row" role="option" aria-selected={index === i}
        tabIndex={-1} onClick={() => choose(item.run)}><Glyph name={item.icon} /><span>{item.name}</span></button>)}
    </StaggerList>}
    {!results.length && <p role="status" className="mobile-empty">{t("WorkspaceChrome.nothingFound")}</p>}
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
