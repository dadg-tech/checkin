import { Command } from "cmdk";
import { useEffect, useRef, useState } from "react";
import { sections } from "../app/WorkspaceChrome.tsx";
import { t } from "../lib/i18n.ts";
import { useMobile } from "../mobile/context.ts";
import { Glyph, MobileSheet } from "../mobile/ui.tsx";
import { moneyCategories, moneyDay, signedMoneyAmount } from "../mobile/MoneyData.ts";
import { useCarScope } from "../lib/car-scope.ts";
import { todayIso } from "../lib/date.ts";
import { LOG_LABELS } from "../lib/maintenance-format.ts";
import { formatKopecks } from "../lib/money.ts";
import { hasFreshMileage, serviceDay, taskLabels } from "../mobile/ServiceData.ts";
import { type ActionSearchItem, type SearchSectionId, type UnifiedSearchResult } from "../app/command-search-model.ts";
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
  const { navigate, openJournal, openParking, openExpense, openComposer, openGarage, readOnly, isArchived,
    sheets, forms, openServiceBook, openEstimate, openBank, isOnline, car, maintenance, expenses } = useMobile();
  const { currency, userId, carId } = useCarScope();
  const recentKey = `checkin.search.actions.${userId}.${carId}`;
  const [recentActionIds] = useState(() => {
    try { return sessionStorage.getItem(recentKey)?.split(",", 3) ?? []; }
    catch { return []; }
  });
  const [query, setQuery] = useState("");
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
      { id: "new-expense", name: t("WorkspaceChrome.newExpense"), icon: "plus", run: () => openExpense() },
    ] : []),
    { id: "journal", name: t("WorkspaceChrome.operationsJournal"), icon: "receipt", run: () => openJournal() },
    { id: "road", name: t("WorkspaceChrome.onTheRoad"), icon: "map", run: () => navigate("road") },
    ...(!isArchived ? [{ id: "parking", name: t("WorkspaceChrome.parking"), icon: "parking", run: openParking }] : []),
    { id: "market", name: t("WorkspaceChrome.marketplace"), icon: "box", run: () => navigate("market") },
    { id: "profile", name: t("WorkspaceChrome.profileAndSettings"), icon: "person", run: () => navigate("profile") },
    { id: "passport", name: t("CarPassportSection.vehiclePassport"), icon: "doc", run: () => sheets.handleOpenCarSheet("passport") },
    { id: "cheat-sheet", name: t("More.oilsBulbsAndTires"), icon: "checklist", keywords: t("More.cheatSheet"), run: sheets.handleOpenCheatSheet },
    { id: "service-book", name: t("App.serviceBook"), icon: "journal", run: openServiceBook },
    ...(openEstimate ? [{ id: "estimate", name: t("Service.checkEstimate"), icon: "wrench", run: openEstimate }] : []),
    { id: "forecast", name: t("Service.serviceForecast"), icon: "chart", run: () => forms.openMaintenanceSheet({ kind: "ownership", section: "forecast" }) },
    ...(openBank ? [{ id: "bank", name: t("Expenses.bankStatement"), icon: "receipt", run: openBank }] : []),
  ];
  const maintenanceItems = maintenance.maintenanceQuery.data?.items ?? [];
  const { sections: groups, flat, searching } = useUnifiedSearch({
    query,
    actions: choices,
    recentActionIds,
    isOnline,
    maintenance: maintenanceItems,
  });
  const today = todayIso();
  const freshMileage = hasFreshMileage(car.odometerUpdatedAt);
  useEffect(() => { input.current?.focus({ preventScroll: true }); }, []);

  function runResult(result: UnifiedSearchResult) {
    close();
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

  return <MobileSheet title={t("WorkspaceChrome.searchTheApp")} className="workspace-search" onClose={close}>
    <Command className="command-palette" label={t("WorkspaceChrome.searchRecordsAndActions")} shouldFilter={false} loop>
      <Command.Input inputMode="search" ref={input} className="input" autoComplete="off"
        placeholder={t("WorkspaceChrome.searchRecordsAndActions")}
        value={query} onValueChange={setQuery} />
      {searching && <p role="status" className="command-search-status">{t("WorkspaceChrome.searching")}</p>}
      <Command.List label={t("WorkspaceChrome.searchTheApp")}>
        {groups.map(section => <Command.Group key={section.id} value={section.id} className="command-section"
          heading={<h3 className="command-section-title">{searchSectionLabels[section.id]}</h3>}>
          {section.items.map(item => {
            const right = resultRight(item);
            return <Command.Item key={item.id} value={item.id} className="auto-row" onSelect={() => runResult(item)}>
              <Glyph name={resultGlyph(item)} />
              <span className="command-result-main">
                <b>{resultTitle(item)}</b>
                {resultMeta(item) && <small>{resultMeta(item)}</small>}
              </span>
              {right && <strong>{right}</strong>}
            </Command.Item>;
          })}
        </Command.Group>)}
        {!flat.length && !searching && <p role="status" className="mobile-empty">{t("WorkspaceChrome.nothingFound")}</p>}
      </Command.List>
    </Command>
  </MobileSheet>;
}
