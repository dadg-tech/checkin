import { BrandMark } from "../ui/Icon.tsx";
import { lazy, Suspense, useEffect, useState, type ReactNode } from "react";
import { displayCarName } from "../lib/car-name.ts";
import { t } from "../lib/i18n.ts";
import { isEditableShortcutTarget, resolveWorkspaceShortcut } from "../lib/keyboard-shortcuts.ts";
import type { TabId } from "../lib/tab-memory.ts";
import { useMobile, type MobilePage } from "../mobile/context.ts";
import { moneyMonth } from "../mobile/MoneyData.ts";
import { AvatarImage, Glyph, MobileSheet } from "../mobile/ui.tsx";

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

function Shortcut({ label, keys }: { label: string; keys: string }) {
  return <div className="shortcut-row flex items-center justify-between gap-3 rounded-[var(--radius-sm)] border border-solid border-divider bg-(--surface-1) px-3 py-2.5">
    <dt className="min-w-0 text-content text-caption wrap-anywhere">{label}</dt>
    <dd className="m-0 flex flex-none gap-1">
      <kbd className="min-w-7 rounded-[var(--radius-xs)] border border-solid border-(--line-strong) bg-group px-2 py-1 text-center text-content text-[length:var(--fs-11)] [font-family:var(--font-mono,ui-monospace,monospace)] [font-weight:var(--weight-semibold)] whitespace-nowrap">
        {keys}
      </kbd>
    </dd>
  </div>;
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

const SearchPanel = lazy(() => import("../ui/CommandSearch.tsx"));

export function CommandSearch({ close }: { close: () => void }) {
  return <Suspense fallback={null}><SearchPanel close={close} /></Suspense>;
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
      <dl className="shortcut-list m-0 grid gap-2">
        <Shortcut label={t("WorkspaceChrome.searchTheApp")} keys={mac ? "⌘K" : "Ctrl+K"} />
        <Shortcut label={t("WorkspaceChrome.newRecord")} keys="N" />
        <Shortcut label={t("WorkspaceChrome.newExpense")} keys="E" />
        <Shortcut label={t("WorkspaceChrome.sectionsShortcut")} keys="1–5" />
        <Shortcut label={t("WorkspaceChrome.shortcutsHelp")} keys="?" />
      </dl>
    </MobileSheet>}
  </header>;
}
