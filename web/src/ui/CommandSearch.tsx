import "../styles/records.css";
import "../styles/secondary.css";
import { Command } from "cmdk";
import { useEffect, useRef, useState } from "react";
import { sections } from "../app/WorkspaceChrome.tsx";
import { t } from "../lib/i18n.ts";
import { useMobile } from "../mobile/context.ts";
import { DocumentInboxSheet } from "../mobile/DocumentInboxSheet.tsx";
import { Glyph, MobileSheet } from "../mobile/ui.tsx";
import { moneyCategories, moneyDay, signedMoneyAmount } from "../mobile/MoneyData.ts";
import { useCarScope } from "../lib/car-scope.ts";
import { todayIso } from "../lib/date.ts";
import { LOG_LABELS } from "../lib/maintenance-format.ts";
import { formatKopecks } from "../lib/money.ts";
import { hasFreshMileage, serviceDay, taskLabels } from "../mobile/ServiceData.ts";
import { shouldLoadSearchCollections, type ActionSearchItem, type SearchSectionId, type UnifiedSearchResult } from "../app/command-search-model.ts";
import { useSupportUrl } from "../components/TelegramLink.tsx";
import { openExternalUrl } from "../lib/host-bridge.ts";
import { useUnifiedSearch } from "../app/useUnifiedSearch.ts";

const searchSectionLabels: Record<SearchSectionId, string> = {
  recent: t("WorkspaceChrome.recentActions"),
  actions: t("WorkspaceChrome.actions"),
  expenses: t("WorkspaceChrome.expenses"),
  service: t("WorkspaceChrome.service"),
  maintenance: t("WorkspaceChrome.maintenance"),
  partsNotes: t("WorkspaceChrome.partsAndNotes"),
};

export default function CommandSearch({ close }: { close: () => void }) {
  const { platform, navigate, openJournal, openParking, openExpense, openComposer, openGarage, readOnly, canAddExpense, isArchived,
    sheets, forms, openServiceBook, openEstimate, openBank, isOnline, car, maintenance, expenses, openSetting, selectedCar,
    billingEnabled, showInstall, canChooseGoal, goalActivation } = useMobile();
  const compact = platform === "mobile";
  const support = useSupportUrl("profile");
  const { currency, userId, carId } = useCarScope();
  const recentKey = `checkin.search.actions.${userId}.${carId}`;
  const [recentActionIds] = useState(() => {
    try { return sessionStorage.getItem(recentKey)?.split(",", 3) ?? []; }
    catch { return []; }
  });
  const [query, setQuery] = useState("");
  const [allActions, setAllActions] = useState(false);
  const [inbox, setInbox] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const choices: ActionSearchItem[] = [
    { id: "cars", name: t("WorkspaceChrome.switchVehicle"), keywords: t("WorkspaceChrome.myCars"), icon: "repeat", run: openGarage },
    ...sections.map(item => ({
      id: "section:" + item.id,
      name: item.page === "garage" ? t("WorkspaceChrome.openGarage") : item.name,
      icon: item.icon,
      keywords: item.page === "garage" ? item.page + " " + item.name : item.page,
      run: () => navigate(item.page),
    })),
    ...(!readOnly ? [
      { id: "new-record", name: t("WorkspaceChrome.newRecord"), icon: "compose", run: () => openComposer() },
    ] : []),
    ...(canAddExpense ? [
      { id: "new-expense", name: t("WorkspaceChrome.newExpense"), icon: "plus", run: () => openExpense() },
    ] : []),
    { id: "journal", name: t("WorkspaceChrome.operationsJournal"), icon: "receipt", run: () => openJournal() },
    { id: "inbox", name: t("Documents.inbox"), icon: "doc", run: () => setInbox(true) },
    { id: "road", name: t("WorkspaceChrome.onTheRoad"), icon: "map", run: () => navigate("road") },
    ...(!isArchived ? [{ id: "parking", name: t("WorkspaceChrome.parking"), icon: "parking", run: openParking }] : []),
    { id: "market", name: t("More.marketplace"), keywords: t("WorkspaceChrome.marketplace"), icon: "box", run: () => navigate("market") },
    { id: "family", name: t("More.family"), keywords: t("More.familyAccess"), icon: "users", run: () => openSetting("family") },
    ...(canChooseGoal ? [{ id: "goal", name: t("onboarding.goalResume"), icon: "checklist", run: () => {
      goalActivation.onResumeGoal();
      openSetting("goal");
    } }] : []),
    { id: "profile", name: t("WorkspaceChrome.profileAndSettings"), icon: "person", run: () => navigate("profile") },
    { id: "calendar", name: t("More.calendar"), icon: "calendar", run: () => openSetting("calendar") },
    { id: "reminders", name: t("More.reminders"), icon: "bell", keywords: t("NotificationChannelsSection.title"), run: () => openSetting("reminders") },
    { id: "language", name: t("More.language"), icon: "globe", run: () => openSetting("language") },
    { id: "region", name: t("RegionalSettings.regionAndUnits"), icon: "ruler", run: () => openSetting("region") },
    { id: "security", name: t("More.signInAndSessions"), icon: "lock", run: () => openSetting("security") },
    ...(billingEnabled ? [{ id: "setting-subscription", name: t("More.subscription"), icon: "shield",
      keywords: "Pro DADG Pay", run: () => openSetting("subscription") }] : []),
    ...(support ? [{ id: "support", name: t("TelegramLink.contactSupport") + " · Telegram", icon: "send",
      keywords: t("WorkspaceChrome.supportKeywords"), run: () => openExternalUrl(support) }] : []),
    { id: "export", name: t("More.export"), keywords: "CSV Excel", icon: "export", run: () => openSetting("export") },
    { id: "backup", name: t("More.backup"), icon: "shield", run: () => openSetting("backup") },
    { id: "telegram", name: t("More.telegramBot"), icon: "send", run: () => openSetting("telegram") },
    ...(showInstall ? [{ id: "install", name: t("More.installationAndOfflineMode"), icon: "download", run: () => openSetting("install") }] : []),
    { id: "mcp", name: t("More.mcpAndAPI"), icon: "link", keywords: "MCP", run: () => openSetting("mcp") },
    ...(!isArchived && selectedCar.accessRole === "owner" ? [
      { id: "mail", name: t("More.receiptEmail"), icon: "mail", run: () => openSetting("mail") },
      { id: "shortcuts", name: t("More.shortcutsWatchAndSmartHome"), icon: "sliders", run: () => openSetting("shortcuts") },
    ] : []),
    { id: "passport", name: t("CarPassportSection.vehiclePassport"), icon: "doc", run: () => sheets.handleOpenCarSheet("passport") },
    { id: "cheat-sheet", name: t("More.oilsBulbsAndTires"), icon: "checklist", keywords: t("More.cheatSheet"), run: sheets.handleOpenCheatSheet },
    { id: "service-book", name: t("App.serviceBook"), icon: "journal", run: openServiceBook },
    ...(openEstimate ? [{ id: "estimate", name: t("Service.checkEstimate"), icon: "wrench", run: openEstimate }] : []),
    { id: "forecast", name: t("Service.serviceForecast"), icon: "chart", run: () => forms.openMaintenanceSheet({ kind: "ownership", section: "forecast" }) },
    ...(openBank ? [{ id: "bank", name: t("Expenses.bankStatement"), icon: "receipt", run: openBank }] : []),
  ];
  const maintenanceItems = maintenance.maintenanceQuery.data?.items ?? [];
  const compactList = !query.trim() && !allActions;
  const shortQuery = query.trim() !== "" && !shouldLoadSearchCollections(query);
  const { sections: groups, flat, searching, incomplete, retry } = useUnifiedSearch({
    query,
    actions: compactList ? choices.filter(({ id }) =>
      recentActionIds.includes(id) || ["cars", "new-expense", "journal", "inbox"].includes(id)) : choices,
    recentActionIds,
    isOnline,
    maintenance: maintenanceItems,
  });
  const today = todayIso();
  const freshMileage = hasFreshMileage(car.odometerUpdatedAt);
  useEffect(() => { input.current?.focus({ preventScroll: true }); }, []);

  function runResult(result: UnifiedSearchResult) {
    if (result.kind !== "action" || result.action.id !== "inbox") close();
    if (result.kind === "action") {
      const id = result.action.id;
      const recent = [id, ...recentActionIds.filter(previous => previous !== id)].slice(0, 3);
      try { sessionStorage.setItem(recentKey, recent.join(",")); } catch { /* Storage may be disabled. */ }
      result.action.run();
    }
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

  if (inbox) return <DocumentInboxSheet key={carId} open close={close} />;

  return <MobileSheet title={t("WorkspaceChrome.searchTheApp")} onClose={close}
    className={"workspace-search [&>.panel-body]:flex [&>.panel-body]:flex-col [&>.panel-body]:gap-2 [&>.panel-body]:overflow-hidden!" + (compact ? " h-full" : "")}>
    <Command className="command-palette flex min-h-0 flex-col gap-2" label={t("WorkspaceChrome.searchRecordsAndActions")} shouldFilter={false} loop>
      <Command.Input inputMode="search" ref={input} className="input flex-none min-h-tap text-[length:max(16px,var(--text-body))]! leading-[1.35] py-2" autoComplete="off"
        placeholder={t("WorkspaceChrome.searchPlaceholder")}
        value={query} onValueChange={setQuery} />
      {searching && <p role="status" className="command-search-status m-0 px-3 text-muted text-caption">{t("WorkspaceChrome.searching")}</p>}
      {!searching && incomplete && <div className="flex flex-wrap items-center gap-2 px-3 text-caption text-secondary" role="status">
        <span>{incomplete === "offline" ? t("WorkspaceChrome.searchOffline") : t("WorkspaceChrome.searchFailed")}</span>
        {incomplete === "error" && <button className="link min-h-tap" type="button" onClick={() => {
          input.current?.focus({ preventScroll: true });
          retry();
        }}>{t("App.retry")}</button>}
      </div>}
      <Command.List className="min-h-0 overflow-y-auto overscroll-contain" label={t("WorkspaceChrome.searchTheApp")}>
        {groups.map(section => <Command.Group key={section.id} value={section.id} className="command-section [&_[cmdk-group-items]]:grid [&_[cmdk-group-items]]:gap-0.5 [.command-section+&_[cmdk-group-items]]:mt-2.5"
          heading={<h3 className="command-section-title m-0 px-3 pt-1.5 pb-0.5 text-muted text-[length:var(--fs-11)] [font-weight:var(--weight-semibold)] tracking-[.04em] uppercase">{searchSectionLabels[section.id]}</h3>}>
          {section.items.map(item => {
            const right = resultRight(item);
            return <Command.Item key={item.id} value={item.id} className="auto-row cursor-pointer aria-selected:bg-(--selection-track)!" onSelect={() => runResult(item)}>
              <Glyph name={resultGlyph(item)} />
              <span className="command-result-main grid min-w-0 flex-1 gap-0.5 wrap-anywhere">
                <b className="text-label-copy [font-weight:var(--weight-medium)]!">{resultTitle(item)}</b>
                {resultMeta(item) && <small className="text-caption text-secondary">{resultMeta(item)}</small>}
              </span>
              {right && <strong>{right}</strong>}
            </Command.Item>;
          })}
        </Command.Group>)}
        {compactList && <Command.Item value="show-all-actions" className="auto-row cursor-pointer text-action aria-selected:bg-(--selection-track)!"
          onSelect={() => {
            input.current?.focus({ preventScroll: true });
            setAllActions(true);
          }}>
          <Glyph name="more" /><span className="flex-1 text-start">{t("WorkspaceChrome.allActions")}</span>
        </Command.Item>}
        {shortQuery && <p role="status" className="mobile-empty">{t("WorkspaceChrome.recordSearchMinimum")}</p>}
        {!shortQuery && !flat.length && !searching && !incomplete && <p role="status" className="mobile-empty">{t("WorkspaceChrome.nothingFound")}</p>}
      </Command.List>
    </Command>
  </MobileSheet>;
}
