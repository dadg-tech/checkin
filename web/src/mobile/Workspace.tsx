import "./mobile.css";
import "./wide.css";
import { lazy, Suspense, useEffect, useRef, useState, type KeyboardEvent, type ReactNode, type RefObject } from "react";
import type { CarOption } from "@shared/types";
import { RecordButton } from "../app/RecordButton.tsx";
import { sections as tabs, sectionFor, WorkspaceSidebar, WorkspaceToolbar, type PrimaryTabId } from "../app/WorkspaceChrome.tsx";
import { loadingShell } from "../app/GarageEmptyState.tsx";
import type { ProfileSection } from "../components/UserProfile.tsx";
import { t } from "../lib/i18n.ts";
import { useTripsQuery } from "../lib/queries.ts";
import { telegramHaptic } from "../lib/telegram.ts";
import { type ComposeSource, useMobile } from "./context.ts";
import { Glyph, MobileHead } from "./ui.tsx";
import Home from "./Home.tsx";
import Composer from "./Composer.tsx";
import Expenses from "./Expenses.tsx";
import Journal from "./Journal.tsx";

const Service = lazy(() => import("./Service.tsx"));
const ServiceMenu = lazy(() => import("./Service.tsx").then(m => ({ default: m.ServiceMenu })));
const Assistant = lazy(() => import("./Assistant.tsx"));
const Road = lazy(() => import("./Road.tsx"));
const TripStart = lazy(() => import("./Road.tsx").then(m => ({ default: m.TripStart })));
const More = lazy(() => import("./More.tsx"));
const CarPicker = lazy(() => import("./More.tsx").then(m => ({ default: m.CarPicker })));

type TabRefs = RefObject<Partial<Record<PrimaryTabId, HTMLButtonElement | null>>>;

function Pencil({ disabled }: { disabled: boolean }) {
  const { page, user, expenses, isOnline, openComposer, openExpense } = useMobile();
  const [menu, setMenu] = useState<"service" | "start" | null>(null);
  const trips = useTripsQuery(false, page === "road");
  const trip = trips.data?.items.find(item => !item.endDate);
  const label = page === "service" ? t("Workspace.logWorkOrAddATask")
    : page === "garage" ? t("Workspace.newRecord")
    : page === "road" ? trip ? t("Workspace.tripExpense") : t("Workspace.startATrip")
    : t("Workspace.newExpense");
  function add() {
    telegramHaptic("light");
    if (page === "garage") openComposer();
    else if (page === "service") setMenu("service");
    else if (page === "road" && !trip) setMenu("start");
    else openExpense(page === "road" ? trip?.id : undefined);
  }
  return <>
    <RecordButton label={label} service={page === "service"} userId={user.id}
      disabled={disabled || (page === "road" && trips.isLoading)} allowSources={isOnline}
      freshId={expenses.freshId} feedbackVisible={!!expenses.toast} onAdd={add} onSource={openComposer} />
    <Suspense fallback={null}>
      {menu === "service" && <ServiceMenu onClose={() => setMenu(null)} />}
      {menu === "start" && <TripStart onClose={() => setMenu(null)} />}
    </Suspense>
  </>;
}

function Tabs({ tabRefs }: { tabRefs: TabRefs }) {
  const { page, navigate, platform, maintenance } = useMobile();
  const wide = platform !== "mobile";
  const refs = useRef<(HTMLButtonElement | null)[]>([]);
  const current = sectionFor(page);
  function select(index: number) {
    const tab = tabs[index];
    if (!tab) return;
    if (tab.page !== page) telegramHaptic("selection");
    navigate(tab.page);
  }
  function onKey(event: KeyboardEvent<HTMLButtonElement>, index: number) {
    let next: number;
    switch (event.key) {
      case "ArrowRight": case "ArrowDown": next = (index + 1) % tabs.length; break;
      case "ArrowLeft": case "ArrowUp": next = (index + tabs.length - 1) % tabs.length; break;
      case "Home": next = 0; break;
      case "End": next = tabs.length - 1; break;
      default: return;
    }
    event.preventDefault();
    select(next);
    refs.current[next]?.focus({ preventScroll: true });
  }
  return <div className={wide ? "rail-tabs" : "tabs"} role="tablist" aria-label={t("App.garageSections")}
      aria-orientation={wide ? "vertical" : "horizontal"}>
      {tabs.map(({ id, page: destination, name, icon }, index) => {
        const selected = current === destination;
        return <button key={id} id={"tab-" + id} ref={el => {
          refs.current[index] = el;
          if (id !== "more" && id !== "assistant") tabRefs.current[id] = el;
        }} className={"tab-item" + (id === "assistant" ? " tab-helper" : "") + (selected ? " on" : "")}
          type="button" role="tab" title={name} aria-label={name} aria-selected={selected}
          aria-controls={selected ? "mobile-view" : undefined} aria-current={selected ? "page" : undefined}
          aria-describedby={id === "maintenance" && maintenance.maintenanceUrgency ? "tab-maintenance-urgency" : undefined}
          data-route={destination === "more" ? "trips" : destination} tabIndex={selected ? 0 : -1}
          onClick={() => select(index)} onKeyDown={event => onKey(event, index)}>
          <Glyph name={icon} />
          {wide && <span>{name}</span>}
        </button>;
      })}
    </div>;
}

interface WorkspaceProps {
  sheetOpen: boolean;
  tabRefs: TabRefs;
  renderProfile: (onClose: () => void, section?: ProfileSection) => ReactNode;
  cars: CarOption[];
  onSelectCar: (id: number) => void;
  focusAfterSelection: "tab" | "switcher" | null;
  onOpenPortfolio?: () => void;
  botUsername?: string;
  canInvite: boolean;
  onImportCsv: () => void;
  garageOpen: boolean;
  closeGarage: () => void;
  source: ComposeSource | null;
  closeComposer: () => void;
  showLinkError: boolean;
  tools?: ReactNode;
  showHistory: boolean;
}

function Page({ renderProfile, botUsername, canInvite, onImportCsv }: WorkspaceProps) {
  const { page } = useMobile();
  switch (page) {
    case "garage": return <Home />;
    case "service": return <Service />;
    case "assistant": return <Assistant />;
    case "expenses": return <Expenses />;
    case "journal": return <Journal />;
    case "road": return <Road />;
    default: return <More renderProfile={renderProfile} botUsername={botUsername} canInvite={canInvite} onImportCsv={onImportCsv} />;
  }
}

export default function Workspace(props: WorkspaceProps) {
  const { page, scrollRef, back, navigate, maintenance, platform, readOnly, journalRevision } = useMobile();
  const { tabRefs, sheetOpen, showHistory, source, tools, showLinkError } = props;
  const tab = tabs.find(item => item.page === sectionFor(page));
  const wide = platform !== "mobile";
  const focused = useRef(false);
  useEffect(() => {
    if (!props.focusAfterSelection || focused.current) return;
    const target = props.focusAfterSelection === "switcher" && wide
      ? document.querySelector<HTMLButtonElement>(".rail-vehicle")
      : document.querySelector<HTMLButtonElement>('[role="tablist"] .tab-item[aria-selected="true"]');
    if (target) { target.focus({ preventScroll: true }); focused.current = true; }
  }, [props.focusAfterSelection, wide]);
  const pencil = !readOnly && (page === "garage" || page === "service" || page === "expenses" || page === "journal" || page === "road")
    ? <Pencil key={page} disabled={sheetOpen} /> : null;
  const title = tools ? t("Workspace.tools") : page === "profile" ? t("Workspace.settings")
    : page === "road" ? t("Workspace.onTheRoad") : page === "market" ? t("Workspace.marketplace")
    : page === "journal" ? t("Workspace.journal") : tab?.name;
  useEffect(() => {
    const oldTitle = document.title;
    document.title = title + t("Workspace.checkIn");
    return () => { document.title = oldTitle; };
  }, [title]);
  return <div className={wide ? "screen app wide-app" : "screen"}>
    {maintenance.maintenanceUrgency && <span id="tab-maintenance-urgency" className="sr-only">
      {maintenance.overdueCount > 0 ? t("App.overdueMaintenanceBadgeCount", { maintenanceBadgeCount: maintenance.maintenanceBadgeCount })
        : t("App.dueSoonOrUnresolvedMaintenanceBadgeCount", { maintenanceBadgeCount: maintenance.maintenanceBadgeCount })}
    </span>}
    <a className="skip-content" href="#garage-content" onClick={e => { e.preventDefault(); scrollRef.current?.focus({ preventScroll: true }); }}>{t("App.skipToContent")}</a>
    {wide && <WorkspaceSidebar onOpenPortfolio={props.onOpenPortfolio}><Tabs tabRefs={tabRefs} /></WorkspaceSidebar>}
    <div className="work">
      {wide && <WorkspaceToolbar disabled={sheetOpen || Boolean(source)}>{pencil}</WorkspaceToolbar>}
      <main className={(wide ? "view-scroll" : "mobile-scroll") + (tools ? " mobile-tools" : "")}
        id="garage-content" tabIndex={-1} ref={scrollRef}>
        <div className={tools ? "mobile-tool-content" : wide ? "m-view view" : "m-view"} id="mobile-view"
          key={tools ? "tools" : page === "journal" ? page + journalRevision : page}
          role={tab && (wide || page !== "profile") ? "tabpanel" : undefined}
          aria-labelledby={tab && (wide || page !== "profile") ? "tab-" + tab.id : undefined}>
          {showLinkError && <p className="garage-notice" role="status">{t("App.thisCarIsUnavailableInYourGarage")}</p>}
          {tools ? <>{!showHistory && <MobileHead title={title ?? ""} onBack={back} />}{tools}</> : (
            <Suspense fallback={loadingShell}><Page {...props} /></Suspense>
          )}
        </div>
      </main>
      {!wide && page !== "profile" && <nav className="tabbar" aria-label={t("Workspace.mainNavigation")}>
        {pencil}<Tabs tabRefs={tabRefs} />
      </nav>}
    </div>
    {source && <Composer source={source} onClose={props.closeComposer} />}
    {props.garageOpen && <Suspense fallback={null}><CarPicker cars={props.cars} onClose={props.closeGarage} renderProfile={props.renderProfile}
      onSelect={id => { props.closeGarage(); navigate("garage"); props.onSelectCar(id); }} /></Suspense>}
  </div>;
}
