import { lazy, Suspense, useEffect, useState, type ReactNode } from "react";
import { flushSync } from "react-dom";
import { t } from "../lib/i18n.ts";
import { isEditableShortcutTarget, resolveWorkspaceShortcut } from "../lib/keyboard-shortcuts.ts";
import type { TabId } from "../lib/tab-memory.ts";
import { useWorkspaceFeatures, useWorkspaceNavigationContext, useWorkspaceSession, type MobilePage } from "../mobile/context.ts";
import { moneyMonth } from "../mobile/MoneyData.ts";
import { BackButton, Glyph, MobileSheet } from "../mobile/ui.tsx";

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

const SettingsTheme = lazy(() => import("../mobile/SettingsTheme.tsx").then(m => ({ default: m.SettingsTheme })));

export function WorkspaceToolbar({ children, disabled, onSectionKey }: {
  children: ReactNode;
  disabled: boolean;
  onSectionKey: (page: typeof sections[number]["page"]) => void;
}) {
  const { platform, onChangeTheme, canAddExpense } = useWorkspaceSession();
  const { page, back, openComposer, openExpense, openSearch } = useWorkspaceNavigationContext();
  const { journal } = useWorkspaceFeatures();
  const [shortcuts, setShortcuts] = useState(false);
  const mac = platform === "mac";
  const title = page === "profile" ? t("More.settings") : sections.find(item => item.page === sectionFor(page))!.name;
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
        readOnly: !canAddExpense, mac, sectionCount: sections.length, overlayOpen,
      });
      if (!shortcut) return;
      event.preventDefault();
      if (shortcut.kind === "section") onSectionKey(sections[shortcut.index]!.page);
      else if (shortcut.kind === "search") flushSync(openSearch);
      else if (shortcut.kind === "new-record") openComposer();
      else if (shortcut.kind === "new-expense") openExpense();
      else setShortcuts(true);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [disabled, mac, canAddExpense, shortcuts, onSectionKey, openComposer, openExpense, openSearch]);
  return <header className="workspace-toolbar">
    <div className={page === "profile" ? "m-title-row" : undefined}>
      {page === "profile" && <BackButton onClick={back} />}
      <h1>{title}</h1>{page === "expenses" && <p>{moneyMonth(journal.month, "heading")}</p>}
    </div>
    <button type="button" className="workspace-find" data-route-opener="search" title={t("WorkspaceChrome.searchTheApp")}
      aria-keyshortcuts={mac ? "Meta+k" : "Control+k"} onClick={event => {
        event.currentTarget.focus({ preventScroll: true });
        openSearch();
      }}>
      <Glyph name="search" /><span>{t("WorkspaceChrome.searchTheApp")}</span><kbd>{mac ? "⌘K" : "Ctrl K"}</kbd>
    </button>
    {page === "profile" ? <Suspense fallback={null}><SettingsTheme /></Suspense> :
    <button type="button" className="workspace-theme" title={t("WorkspaceChrome.switchTheme")}
      aria-label={t("WorkspaceChrome.switchTheme")}
      onClick={() => onChangeTheme(document.documentElement.dataset.theme === "dark" ? "light" : "dark")}>
      <Glyph name="moon" /><Glyph name="sun" />
    </button>}
    {page === "garage" && <div id="toolbar-events" />}
    {children}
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
