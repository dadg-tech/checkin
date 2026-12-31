import { displayCarName } from "../../lib/car-name.ts";
import { locale, t } from "../../lib/i18n.ts";
import { useModuleFeatures } from "../../lib/module-features.ts";
import { PartsAppLink } from "../ShopLinks.tsx";
import {
  Component, lazy, Suspense, useEffect, useLayoutEffect, useMemo, useRef, useState, useTransition,
  type CSSProperties, type Dispatch, type ReactNode, type SetStateAction,
} from "react";
import type { UseQueryResult } from "@tanstack/react-query";
import type { CarIssue, CarResponse, IssueListResponse, MaintenanceItem, MaintenanceOverviewResponse, ServiceLog, ServiceZone, StoredTelemetryEvent } from "@shared/types";
import { getErrorMessage } from "../../lib/api.ts";
import { useCarScope } from "../../lib/car-scope.ts";
import { formatDateRu } from "../../lib/date.ts";
import { generateIdempotencyKey } from "../../lib/draft.ts";
import { useGarageAccess } from "../../lib/garage-access.tsx";
import { formatMaintenanceRemaining } from "../../lib/maintenance-format.ts";
import { formatKopecks, formatOdometerKm } from "../../lib/money.ts";
import { useLatestTelemetryQuery, useServiceMapQuery, useSetZonesMutation, useSymptomsQuery, useWarrantiesQuery } from "../../lib/queries.ts";
import {
  buildServiceMap, distanceSince, recordCount, zoneIds, zoneNames, zoneStatus, zoneSummary, zoneTotal,
  type FollowUp, type ZoneEntry, type ZoneSheetState, type ZoneViewProps,
} from "../../lib/service-map.ts";
import { Icon } from "../../ui/Icon.tsx";
import { Recording } from "../SymptomsSheet.tsx";
import {
  isBmwXrayReady, loadBmwXray, prewarmBmwXray,
} from "./loaders.ts";
import { resolveAxis, type MapView, type StageEntrySource } from "../../lib/garage-motion.ts";
import { prefersReducedMotion } from "../../lib/motion.ts";
import { GarageMapLoading } from "./GarageMapLoading.tsx";
import { ZoneSymbol } from "./ZoneSymbol.tsx";
import { BmwDiagram } from "./BmwDiagram.tsx";
import "./ServiceMap.css";

const Xray = lazy(loadBmwXray);
const views = { diagram: t("ServiceMap.map"), xray: t("ServiceMap.3dXRay"), list: t("ServiceMap.list") } as const;
const telemetryNumber = new Intl.NumberFormat(locale, { maximumFractionDigits: 2 });
const telemetryTime = new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeStyle: "short" });
type LocalMotion = { view: MapView; from: StageEntrySource; seq: number };

function ServiceTelemetryStrip({ reading, cached = false }: { reading: StoredTelemetryEvent; cached?: boolean }) {
  const hasValue = reading.batteryV != null || reading.fuelPct != null || !!reading.dtcCodes?.length;
  if (!hasValue) return null;
  const observed = new Date(reading.observedAt);
  const time = Number.isFinite(observed.getTime()) ? telemetryTime.format(observed) : null;
  return (
    <div className="map-telemetry" role="status">
      <strong>{cached ? t("ServiceMap.cachedReading") : t("ServiceMap.liveTelemetry")}</strong>
      <div className="map-telemetry-values flex flex-wrap">
        {reading.batteryV != null && <span>{t("Service.battery")} <b className="tnum">{telemetryNumber.format(reading.batteryV)} {t("Service.v")}</b></span>}
        {reading.fuelPct != null && <span>{t("Service.fuel")} <b className="tnum">{telemetryNumber.format(reading.fuelPct)}%</b></span>}
        {!!reading.dtcCodes?.length && <span className="map-telemetry-dtc inline-flex items-center gap-1"><Icon name="alert" size={14} />{t("Service.faultCodes")} <b className="tnum">{reading.dtcCodes.join(", ")}</b></span>}
      </div>
      {time && <small>{t("Service.readingAtValue", { value: time })}</small>}
    </div>
  );
}

function TelemetryState({ message }: { message: string }) {
  return <div className="map-telemetry map-telemetry-state" role="status">{message}</div>;
}

export interface ServiceMapProps {
  maintenance: UseQueryResult<MaintenanceOverviewResponse>;
  issues: UseQueryResult<IssueListResponse>;
  onOpenServiceLog: (log: ServiceLog) => void;
  onZoneSheet: (sheet: ZoneSheetState) => void;
  onParts: (zone: ServiceZone) => void;
  onGuide: (section?: "engine" | "transmission") => void;
  onOpenReceipt: (id: number) => void;
  onOpenIssue: (issue: CarIssue) => void;
  onOpenItem: (item: MaintenanceItem) => void;
  onOpenSymptoms: (zone?: ServiceZone, startAdding?: boolean) => void;
  isOffline: boolean;
  car: CarResponse;
  /** BMW identity unlocks the diagram and 3D X-ray; other cars get adaptive List-Detail. */
  isBmw?: boolean;
  garage?: {
    view: MapView;
    onView: (view: MapView) => void;
    selected: ServiceZone | null;
    onSelect: (zone: ServiceZone) => void;
    onSystemReady?: (target: HTMLElement) => boolean;
    fromView?: StageEntrySource;
    transitionSeq?: number;
  };
}
type MapData = ReturnType<typeof buildServiceMap>;
type Selection = ServiceZone | "unassigned" | "visit";
function reveal(element: HTMLElement | null | undefined, block: ScrollLogicalPosition) {
  element?.scrollIntoView({
    block,
    behavior: prefersReducedMotion() ? "instant" : "smooth",
  });
}

function revealSystem(control: HTMLElement | null | undefined) {
  if (!control) return;
  const pane = control.closest<HTMLElement>('[data-layout="compact"] .mobile-scroll');
  const header = pane?.querySelector<HTMLElement>(".m-head, [data-vehicle-header]");
  if (!pane || !header || getComputedStyle(header).position !== "sticky") {
    control.scrollIntoView({ block: "nearest", behavior: "instant" });
    return;
  }
  const inset = Math.max(
    pane.getBoundingClientRect().top + (parseFloat(getComputedStyle(pane).scrollPaddingTop) || 0),
    header.getBoundingClientRect().bottom + (parseFloat(getComputedStyle(header).paddingTop) || 0),
  );
  pane.scrollBy({ top: control.getBoundingClientRect().top - inset, behavior: "instant" });
}

function followUpStatus(entry: ZoneEntry & FollowUp) {
  if (entry.target === "issue") {
    const severity = entry.issue.severity === "high" ? t("ServiceMap.high") : entry.issue.severity === "medium" ? t("ServiceMap.medium") : t("ServiceMap.low");
    return t("ServiceMap.openIssueSeveritySeverity", { severity: severity });
  }
  if (entry.target === "maintenance") {
    const timing = formatMaintenanceRemaining(entry.item);
    return entry.item.status === "overdue" ? t("ServiceMap.overdueTiming", { timing: timing }) :
      entry.item.status === "due_soon" ? t("ServiceMap.serviceDueSoonTiming", { timing: timing }) : t("ServiceMap.scheduledTiming", { timing: timing });
  }
  return t("ServiceMap.symptomFormatDateRu", { formatDateRu: formatDateRu(entry.symptom.date, 0) });
}

export default function ServiceMap(props: ServiceMapProps) {
  const map = useServiceMapQuery();
  const symptoms = useSymptomsQuery();
  const warranties = useWarrantiesQuery();
  const { maintenance, issues } = props;
  const bmw = useModuleFeatures().bmw && (props.isBmw ?? true);
  const [localMotion, setLocalMotion] = useState<LocalMotion>({ view: "diagram", from: null, seq: 0 });
  const requested = props.garage?.view ?? localMotion.view;
  const view: MapView = !bmw && requested === "xray" ? "diagram" : requested;
  const data = useMemo(() => map.data && buildServiceMap(
    map.data, maintenance.data?.items ?? [], issues.data?.items ?? [], symptoms.data?.items ?? [], warranties.data?.items ?? [],
  ), [map.data, maintenance.data, issues.data, symptoms.data, warranties.data]);

  const unavailable = [map, maintenance, issues, symptoms, warranties].filter((query) => query.isError);
  return (
    <section
      aria-label={t("ServiceMap.historyBySystem")}
      className="service-map"
      data-garage-view={props.garage?.view}
      data-subsystem-mode={view === "list" && !bmw ? "list" : undefined}
    >
      {unavailable.length > 0 && (
        <div className="maintenance-query-state" role="alert">
          <span>{data && t("ServiceMap.someDataIsUnavailable")}{getErrorMessage(unavailable[0]?.error)}</span>
          <button className="section-action" type="button"
            onClick={() => unavailable.forEach((query) => void query.refetch())}>{t("ServiceMap.retry")}</button>
        </div>
      )}
      {data ? <MapContent data={data} controls={props} bmw={bmw} localMotion={localMotion} setLocalMotion={setLocalMotion} /> :
        props.garage ? <GarageMapLoading>{!map.isError && (props.isOffline
          ? t("ServiceMap.systemHistoryIsUnavailableOffline") : t("ServiceMap.loadingHistory"))}</GarageMapLoading> :
        !map.isError && <p role="status" className="map-loading">
          {props.isOffline ? t("ServiceMap.systemHistoryIsUnavailableOffline") : t("ServiceMap.loadingHistory")}
        </p>}
    </section>
  );
}

function MapContent({ data, controls, bmw, localMotion, setLocalMotion }: {
  data: MapData;
  controls: ServiceMapProps;
  bmw: boolean;
  localMotion: LocalMotion;
  setLocalMotion: Dispatch<SetStateAction<LocalMotion>>;
}) {
  const { car, isOffline, onZoneSheet, garage } = controls;
  const { canWriteNonFuel, manageCar } = useGarageAccess();
  const setZones = useSetZonesMutation();
  const telemetry = useLatestTelemetryQuery();
  const [localZone, setLocalZone] = useState<ServiceZone | null>(null);
  const [, startLocalTransition] = useTransition();
  const localSwitchToken = useRef(0);
  const requested = garage?.view ?? localMotion.view;
  const view: MapView = !bmw && requested === "xray" ? "diagram" : requested;
  const fromView = garage ? garage.fromView ?? null : localMotion.from;
  const seq = garage ? garage.transitionSeq ?? 0 : localMotion.seq;
  const direction = resolveAxis(fromView, view);
  const chosen = garage?.selected ?? localZone;
  const setChosen = garage?.onSelect ?? setLocalZone;
  const [filter, setFilter] = useState<"visit" | "unassigned" | null>(null);
  const lastZone = chosen ?? zoneIds.find((zone) => data.stats[zone].status === "urgent") ??
    zoneIds.find((zone) => data.stats[zone].status === "issue") ??
    zoneIds.find((zone) => data.stats[zone].status === "soon") ??
    zoneIds.find((zone) => data.byZone[zone].length) ?? "engine";
  const summary = useRef<HTMLDivElement>(null);
  const detail = useRef<HTMLDivElement>(null);
  const controlsRef = useRef<HTMLDivElement>(null);
  const [unavailable, setUnavailable] = useState(false);
  const [search, setSearch] = useState("");
  const [limit, setLimit] = useState(12);
  const [xrayMounted, setXrayMounted] = useState(() => bmw && view === "xray");
  const focusZoneOnView = useRef<MapView | null>(null);

  useLayoutEffect(() => {
    if (bmw && view === "xray") setXrayMounted(true);
    const onSystemReady = view === "diagram" ? garage?.onSystemReady : undefined;
    if (!onSystemReady && view !== focusZoneOnView.current) return;
    focusZoneOnView.current = null;
    const current = controlsRef.current?.querySelector<HTMLElement>(
      '[data-layer-state="active"] :is(.map-list button, .bmw-callout)[aria-pressed="true"]',
    );
    if (onSystemReady && current) {
      setFilter(null);
      setSearch("");
      setLimit(12);
      if (onSystemReady(current)) revealSystem(current);
      return;
    }
    current?.focus({ preventScroll: true });
    // On narrow screens the switch and the selected zone may be far apart.
    if (!matchMedia("(min-width: 768px)").matches) revealSystem(current);
  }, [bmw, view, garage?.onSystemReady]);

  useEffect(() => () => { localSwitchToken.current += 1; }, []);

  function toggleList() {
    if (!garage) return;
    const next = view === "list" ? "diagram" : "list";
    focusZoneOnView.current = next;
    garage.onView(next);
  }

  function switchLocalView(next: MapView) {
    if (next === "xray" && !bmw) return;
    const token = ++localSwitchToken.current;
    if (next === view) return;
    const apply = () => {
      if (token !== localSwitchToken.current) return;
      startLocalTransition(() => setLocalMotion(previous => ({ view: next, from: previous.view, seq: previous.seq + 1 })));
    };
    if (next === "xray") {
      setUnavailable(false);
      if (!isBmwXrayReady()) {
        prewarmBmwXray();
        void loadBmwXray().catch(() => {}).finally(apply);
        return;
      }
    }
    apply();
  }

  const readOnly = isOffline || car.archivedAt !== null || !canWriteNonFuel;
  const zone = filter ? null : lastZone;
  const rows = filter ? data[filter] : data.byZone[lastZone];
  const title = filter === "visit" ? t("ServiceMap.beforeAShopVisit") : filter === "unassigned" ? t("ServiceMap.unassigned") : zoneNames[lastZone];
  const total = zone ? zoneTotal(rows) : null;
  const zoneSummaryInfo = zone ? zoneSummary(rows, data.stats[lastZone].status) : null;
  const lastWorkElapsed = zoneSummaryInfo?.lastWork
    ? distanceSince(car.odometerKm, zoneSummaryInfo.lastWork.odometerKm)
    : null;
  const results = rows.filter((item) => item.title.toLowerCase().includes(search.trim().toLowerCase()));
  const reading = telemetry.data;
  const hasTelemetry = !!reading && (reading.batteryV != null || reading.fuelPct != null || !!reading.dtcCodes?.length);
  const showDtcTelemetry = zone === "engine" && hasTelemetry && !!reading?.dtcCodes?.length;

  function select(next: Selection) {
    const special = next === "visit" || next === "unassigned";
    const focused = document.activeElement;
    const keyboardZone = !special && focused instanceof HTMLElement && controlsRef.current?.contains(focused)
      && focused.matches("button[aria-pressed]:focus-visible") ? focused : null;
    setFilter(special ? next : null);
    if (!special) setChosen(next);
    setLimit(12);
    setSearch("");
    requestAnimationFrame(() => {
      // Keyboard users can tab through the systems. Keep the selected one above its details.
      if (keyboardZone?.getAttribute("aria-pressed") === "true" && document.activeElement === keyboardZone) {
        revealSystem(keyboardZone);
        return;
      }
      const panel = detail.current;
      const scroll = panel?.closest<HTMLElement>('[data-layout="compact"] .mobile-scroll');
      if (!special && garage && panel && scroll) {
        const style = getComputedStyle(scroll);
        const available = scroll.clientHeight - (parseFloat(style.scrollPaddingTop) || 0)
          - (parseFloat(style.scrollPaddingBottom) || 0);
        reveal(panel, panel.offsetHeight > available ? "start" : "nearest");
        if (!prefersReducedMotion()) {
          panel.animate([{ opacity: .45 }, { opacity: 1 }], { duration: 220, easing: "ease-out" });
        }
        return;
      }
      reveal(summary.current, special ? "start" : "nearest");
      if (special) summary.current?.focus({ preventScroll: true });
    });
  }

  function backToZones() {
    setFilter(null);
    setLimit(12);
    setSearch("");
    const target = controlsRef.current?.querySelector<HTMLElement>('[data-layer-state="active"] button[aria-pressed="true"]')
      ?? controlsRef.current?.querySelector<HTMLElement>('.map-views [aria-pressed="true"]');
    target?.focus({ preventScroll: true });
    revealSystem(target ?? controlsRef.current);
  }

  const visual = { selected: lastZone, onSelect: select, stats: data.stats };
  const visit = (
    <button type="button" className="map-shortcut" aria-pressed={filter === "visit"}
      onClick={() => filter === "visit" ? backToZones() : select("visit")}>
      <Icon name="checklist" size={18} />{t("ServiceMap.beforeAShopVisit2")}
    </button>
  );
  const unsorted = (
    <button type="button" className="map-unsorted" aria-pressed={filter === "unassigned"}
      onClick={() => filter === "unassigned" ? backToZones() : select("unassigned")}>
      <Icon name="layers" size={18} />{t("ServiceMap.unassigned2")}<span>{data.unassigned.length}</span><Icon name="next" size={12} weight="bold" />
    </button>
  );
  const listSwitch = garage && (
    <button type="button" className="map-list-switch flex items-center gap-3" onClick={toggleList}>
      <Icon name="layers" size={20} />{view === "list" ? t("ServiceMap.backToSystemsMap") : t("ServiceMap.listAllSystems")}<Icon name="next" size={12} weight="bold" />
    </button>
  );

  function quickAssign(item: ZoneEntry, targetZone: ServiceZone) {
    if (readOnly || setZones.isPending) return;
    setZones.mutate({ target: item.target, id: item.id, zones: [targetZone] });
  }

  return (
    <div className="map-layout" data-bmw={bmw ? "true" : "false"}>
      <div className="map-controls" ref={controlsRef}>
        {!garage && (
          <div className="map-heading">
            <div>
              <h2>{displayCarName(car.name)}</h2>
              <span>{car.odometerUpdatedAt || car.odometerKm ? formatOdometerKm(car.odometerKm) : t("ServiceMap.odometerUnavailable")}</span>
            </div>
            {visit}
          </div>
        )}
        <div className="map-viewer grid grid-cols-1">
          {!garage && (
            <div role="group" className="mini-seg map-views" aria-label={t("ServiceMap.historyView")}>
              {(Object.keys(views) as MapView[]).filter((id) => bmw || id !== "xray").map((id) => (
                <button
                  type="button"
                  key={id}
                  aria-pressed={view === id}
                  onPointerEnter={id === "xray" ? prewarmBmwXray : undefined}
                  onFocus={id === "xray" ? prewarmBmwXray : undefined}
                  onTouchStart={id === "xray" ? prewarmBmwXray : undefined}
                  onClick={() => switchLocalView(id)}
                >
                  {views[id]}
                </button>
              ))}
            </div>
          )}
          {view === "list" && listSwitch}
          <div
            className="map-stage-viewport garage-stage"
            data-active-view={view}
            data-from={fromView ?? undefined}
            data-axis={direction ? "x" : "none"}
            data-dir={direction}
          >
            {view === "diagram" && (
              <div
                key={`diagram-${seq}`}
                className="map-layer map-layer-diagram"
                data-layer-state="active"
              >
                <BmwDiagram {...visual} variant={bmw ? "bmw" : "generic"} />
              </div>
            )}
            {view === "list" && (
              <div
                key={`list-${seq}`}
                className="map-layer map-layer-list"
                data-layer-state="active"
              >
                <ZoneList data={data} {...visual} />
              </div>
            )}
            {bmw && (xrayMounted || view === "xray") && (
              <div
                className="map-layer map-layer-xray"
                data-layer-state={view === "xray" ? "active" : "parked"}
                aria-hidden={view !== "xray" ? true : undefined}
                inert={view !== "xray" ? true : undefined}
              >
                <XrayBoundary fallback={view === "xray" ? <Fallback {...visual} /> : null}>
                  {unavailable ? (
                    view === "xray" ? <Fallback {...visual} /> : null
                  ) : (
                    <Suspense fallback={<div className="map-loading" role="status">{t("ServiceMap.loadingBMWModel")}</div>}>
                      <Xray
                        {...visual}
                        active={view === "xray"}
                        fromView={fromView}
                        enterSeq={seq}
                        onUnavailable={() => setUnavailable(true)}
                      />
                    </Suspense>
                  )}
                </XrayBoundary>
              </div>
            )}
          </div>
          {view !== "list" && listSwitch}
          {!garage && unsorted}
        </div>
      </div>
      <div className="map-detail garage-panel" ref={detail}>
        {garage && zone && <button className="map-grip" type="button" aria-label={t("ServiceMap.systemOverviewZone", { zone: zoneNames[zone] })}
          onClick={() => reveal(detail.current, "start")} />}
        <div className="map-heading" ref={summary} tabIndex={-1}>
          <div aria-live="polite" aria-atomic="true">
            <h3>{title}</h3>
            {garage && zoneSummaryInfo?.nextAction && <span className="map-next-preview">{zoneSummaryInfo.nextAction.title}</span>}
            {rows.length > 0 && <span className="map-heading-total">
              {garage || total === null ? recordCount(rows.length) : null}
              {total !== null && (garage ? " · " + formatKopecks(total) : formatKopecks(total) + t("ServiceMap.bySystem"))}
            </span>}
          </div>
          {filter && <button type="button" className="map-shortcut" onClick={backToZones}>{t("ServiceMap.backToSystems")}</button>}
        </div>
        {zone && !readOnly && (
          <div className="map-zone-actions grid gap-1.5" role="group" aria-label={t("ServiceMap.zoneActions")}>
            <button type="button" className="map-zone-action primary"
              aria-label={t("ServiceMap.logARepair")} title={t("ServiceMap.logARepair")}
              onClick={() => onZoneSheet({
              kind: "repair", zone, odometerKm: car.odometerKm, idempotencyKey: generateIdempotencyKey(),
            })}><Icon name="plus" size={15} /><span>{t("ServiceMap.actionRepair")}</span></button>
            {manageCar && !readOnly && (
              <button type="button" className="map-zone-action"
                aria-label={t("ServiceMap.addSymptom")} title={t("ServiceMap.addSymptom")}
                onClick={() => controls.onOpenSymptoms(zone, true)}>
                <Icon name="alert" size={15} /><span>{t("ServiceMap.actionSymptom")}</span>
              </button>
            )}
            <button type="button" className="map-zone-action"
              aria-label={t("ServiceMap.partsAndPartNumbers")} title={t("ServiceMap.partsAndPartNumbers")}
              onClick={() => controls.onParts(zone)}>
              <Icon name="history" size={15} /><span>{t("ServiceMap.actionParts")}</span>
            </button>
          </div>
        )}
        {zone && zoneSummaryInfo && (
          <section className="map-zone-summary min-w-0 grid gap-2" data-status={zoneSummaryInfo.status}
            aria-label={t("ServiceMap.systemOverviewZone", { zone: zoneNames[zone] })}>
            {zoneSummaryInfo.recordCount === 0 && garage
              ? <p className="map-empty-caption">{t("ServiceMap.noRecordsForThisSystemYet")}</p>
              : <dl className="map-zone-grid min-w-0 grid">
              <div>
                <dt>{t("ServiceMap.lastWork")}</dt>
                <dd>
                  {zoneSummaryInfo.lastWork ? (
                    <>
                      <strong>{zoneSummaryInfo.lastWork.title}</strong>
                      <span>
                        {formatDateRu(zoneSummaryInfo.lastWork.date, 0)}
                        {lastWorkElapsed !== null ? t("ServiceMap.formatodometerkmSince", { formatOdometerKm: formatOdometerKm(lastWorkElapsed) }) : null}
                      </span>
                    </>
                  ) : t("ServiceMap.noWorkRecorded")}
                </dd>
              </div>
              <div>
                <dt>{t("ServiceMap.nextTaskOrOpenIssue")}</dt>
                <dd>
                  {zoneSummaryInfo.nextAction ? (
                    <>
                      <strong className="map-next-title">{zoneSummaryInfo.nextAction.title}</strong>
                      <span>{followUpStatus(zoneSummaryInfo.nextAction)}</span>
                    </>
                  ) : t("ServiceMap.noOpenTasks")}
                </dd>
              </div>
              {(!garage || zoneSummaryInfo.nextAction) && <>
                <div>
                  <dt>{t("ServiceMap.systemExpenses")}</dt>
                  <dd className="tnum">
                    {zoneSummaryInfo.spendKopecks !== null ? formatKopecks(zoneSummaryInfo.spendKopecks) : "—"}
                  </dd>
                </div>
                <div>
                  <dt>{t("ServiceMap.records")}</dt>
                  <dd className="tnum">{zoneSummaryInfo.recordCount}</dd>
                </div>
              </>}
            </dl>}
            {zoneSummaryInfo.recordCount === 0 && !garage && (
              <p className="map-no-data" data-status="no_data">
                {t("ServiceMap.thereAreNoRecordsForThisSystemLog")}
              </p>
            )}
          </section>
        )}
        {zone === "electrical" ? (
          hasTelemetry && reading ? <ServiceTelemetryStrip reading={reading} cached={isOffline} /> :
          isOffline ? <TelemetryState message={t("ServiceMap.offlineReading")} /> :
          telemetry.isPending ? <TelemetryState message={t("ServiceMap.loadingReading")} /> :
          <TelemetryState message={t("ServiceMap.noReading")} />
        ) : showDtcTelemetry && reading && <ServiceTelemetryStrip reading={reading} cached={isOffline} />}
        {zone && <>
          {readOnly && <button type="button" className="map-shortcut" aria-haspopup="dialog" onClick={() => controls.onParts(zone)}>
            <Icon name="history" size={17} />{t("ServiceMap.partsAndPartNumbers")}
          </button>}
          <PartsAppLink carId={car.id} tab="parts" zone={zone}>{t("ServiceMap.openInParts")}</PartsAppLink>
        </>}
        {bmw && (zone === "engine" || zone === "transmission") && (
          <button type="button" className="map-shortcut" onClick={() => controls.onGuide(zone)}>
            <Icon name="layers" size={17} />{zone === "engine" ? t("ServiceMap.engine") : t("ServiceMap.transmission")}{t("ServiceMap.inTheBMWGuide")}
          </button>
        )}
        {garage && <div className="map-tools flex flex-wrap gap-1.5">{visit}{unsorted}</div>}
        {!garage && zone && rows.length > 0 && data.unassigned.length > 0 && (
          <button type="button" className="map-triage flex items-center gap-1.5 min-w-0 min-h-tap" onClick={() => select("unassigned")}>
            <Icon name="layers" size={16} />
            {t("ServiceMap.assignRecords")}{data.unassigned.length}
            <Icon name="next" size={12} weight="bold" />
          </button>
        )}
        {filter === "unassigned" && rows.length > 0 &&
          <p className="map-note">{t("ServiceMap.assignASystemToPastRecordsAndReceipt")}</p>}
        {filter === "visit" && rows.length > 0 &&
          <p className="map-note">{t("ServiceMap.openIssuesUpcomingMaintenanceSymptomNotesAndWork")}</p>}
        {(rows.length > 6 || !!search) && (
          <input className="map-search" type="search" aria-label={t("ServiceMap.searchRecords")} placeholder={t("ServiceMap.findARecord")}
            value={search} onChange={(e) => { setSearch(e.target.value); setLimit(12); }} />
        )}
        {!results.length ? (
          garage && zone && !search ? null : <div className="map-empty">
            {search ? t("ServiceMap.noResults") : filter === "visit" ? t("ServiceMap.noRecordsForAShopVisit") :
              filter === "unassigned" ? t("ServiceMap.noUnassignedRecords") : t("ServiceMap.noRecordsForThisSystemYet")}
            {zone && !search && data.unassigned.length > 0 && (
              <button type="button" className="section-action" onClick={() => select("unassigned")}>
                {t("ServiceMap.chooseFromPastRecords")}
              </button>
            )}
          </div>
        ) : (
          <div className="map-entries">
            {results.slice(0, limit).map((item) =>
              <Entry
                key={item.target + item.id}
                item={item}
                controls={controls}
                readOnly={readOnly}
                quickZone={filter === "unassigned" ? lastZone : null}
                onQuickAssign={quickAssign}
              />)}
            {limit < results.length && <button type="button" className="section-action"
              onClick={() => setLimit(limit + 12)}>{t("ServiceMap.showMore")}</button>}
          </div>
        )}
      </div>
    </div>
  );
}

function Entry({ item, controls, readOnly, quickZone, onQuickAssign }: {
  item: ZoneEntry;
  controls: ServiceMapProps;
  readOnly: boolean;
  quickZone?: ServiceZone | null;
  onQuickAssign?: (item: ZoneEntry, zone: ServiceZone) => void;
}) {
  const { api } = useCarScope();
  const { target, title, zones, id } = item;
  const work = item.target === "log" || item.target === "expense" ? item : null;
  const distance = work && distanceSince(controls.car.odometerKm, work.odometerKm);
  const receipt = item.target === "log" ? item.log.receipt : undefined;
  const shared = zones.length > 1;
  const amount = work?.amountKopecks;
  const expenseId = item.target === "log" ? receipt?.expenseId ?? item.log.expenseId : null;

  function open() {
    switch (item.target) {
      case "log": return controls.onOpenServiceLog(item.log);
      case "expense": return controls.onOpenReceipt(item.id);
      case "issue": return controls.onOpenIssue(item.issue);
      case "maintenance": return controls.onOpenItem(item.item);
      case "symptom": return controls.onOpenSymptoms();
    }
  }

  return (
    <article className="map-entry" aria-label={title}>
      <button type="button" className="map-record flex items-center gap-2.5" onClick={open}>
        <span>
          {item.target === "issue" && <small className="map-problem" data-severity={item.issue.severity}>{t("ServiceMap.openIssue")}{formatDateRu(item.issue.reportedDate, 0)}</small>}
          {item.target === "maintenance" && <small data-due={item.item.status}>{t("ServiceMap.maintenance")}{formatMaintenanceRemaining(item.item)}</small>}
          {item.target === "symptom" && <small>{t("ServiceMap.symptom")}{formatDateRu(item.symptom.date, 0)}</small>}
          {work && <small>{target === "log" ? t("ServiceMap.work") : t("ServiceMap.expense")} · {formatDateRu(work.date, 0)}
            {work.odometerKm !== null && " · " + formatOdometerKm(work.odometerKm)}</small>}
          <strong>{title}</strong>
          {distance !== null && <small>{t("ServiceMap.sinceThen")}{formatOdometerKm(distance)}</small>}
        </span>
        {amount != null && !shared && <strong className="tnum">{formatKopecks(amount)}</strong>}
        <Icon name="next" size={12} weight="bold" />
      </button>
      {item.target === "issue" && item.issue.description && <p>{item.issue.description}</p>}
      {item.target === "symptom" && item.symptom.fileUrl && <Recording entry={item.symptom} />}
      {item.target === "log" && item.log.comment && <p>{item.log.comment}</p>}
      {shared && amount != null && <p>{t("ServiceMap.totalAmount")}{formatKopecks(amount)}{t("ServiceMap.noBreakdownBySystem")}</p>}
      {target === "log" && !expenseId && amount != null && <p>{t("ServiceMap.amountFromARecordWithNoLinkedExpense")}</p>}
      {work?.warranties.map((w) => (
        <p key={w.id} className="map-warranty" data-expired={w.expired}>
          {w.title} · {w.expired ? t("ServiceMap.warrantyExpired") : t("ServiceMap.warrantyUntil") + formatDateRu(w.endDate, 0)}
          {!w.expired && w.endKm !== null && t("ServiceMap.or") + formatOdometerKm(w.endKm)}
        </p>
      ))}
      <div className="map-links">
        {item.target === "log" && <button type="button" onClick={open}>
          <Icon name="receipt" size={15} />{item.log.attachmentCount ? t("ServiceMap.workOrder") + item.log.attachmentCount : t("ServiceMap.workDetails")}
        </button>}
        {item.target === "log" && item.log.sharedAttachmentId != null && (
          <a href={api.attachmentDownloadUrl(item.log.sharedAttachmentId)} download>{t("ServiceMap.downloadCombinedWorkOrder")}</a>
        )}
        {expenseId != null && <button type="button" onClick={() => controls.onOpenReceipt(expenseId)}>
          {receipt?.shared ? t("ServiceMap.combinedReceipt") + formatKopecks(receipt.amountKopecks) : t("ServiceMap.expenseReceipt")}
        </button>}
        {item.target === "expense" && <button type="button" onClick={open}>{t("ServiceMap.openExpense")}</button>}
        {quickZone && !readOnly && onQuickAssign && !zones.includes(quickZone) && (
          <button type="button" className="map-quick-assign"
            aria-label={t("ServiceMap.assignSystemQuickZoneTitle", { quickZone: zoneNames[quickZone], title: title })}
            onClick={() => onQuickAssign(item, quickZone)}>
            {t("ServiceMap.assignToQuickZone", { quickZone: zoneNames[quickZone] })}
          </button>
        )}
        {readOnly ? <span>{zones.map((z) => zoneNames[z]).join(", ")}</span> :
          <button className="map-edit" type="button" aria-label={t("ServiceMap.assignSystems") + title}
            onClick={() => controls.onZoneSheet({ kind: "assign", title, assignment: { target, id, zones } })}>
            <Icon name="edit" size={14} />{zones.length ? zones.map((z) => zoneNames[z]).join(", ") : t("ServiceMap.assignSystem")}
          </button>}
      </div>
    </article>
  );
}

function ZoneList({ data, selected, stats, onSelect }: ZoneViewProps & { data: MapData }) {
  const totals = zoneIds.map((zone) => zoneTotal(data.byZone[zone]));
  const max = Math.max(1, ...totals.map((total) => total ?? 0));
  return (
    <div className="ios-group map-list" role="group" aria-label={t("ServiceMap.systemList")}>
      {zoneIds.map((zone, index) => {
        const total = totals[index];
        const { count, status } = stats[zone];
        return (
          <button
            key={zone}
            type="button"
            style={{ "--row-index": index } as CSSProperties}
            aria-pressed={selected === zone}
            onClick={() => onSelect(zone)}
          >
            <ZoneSymbol zone={zone} />
            <span>{zoneNames[zone]}
              <small data-status={status}>{status === "none" ? recordCount(count) : zoneStatus[status]}</small>
            </span>
            {total != null && <strong>{formatKopecks(total)}</strong>}
            <i style={{ transform: "scaleX(" + (total ?? 0) / max + ")" }} />
          </button>
        );
      })}
    </div>
  );
}

class XrayBoundary extends Component<{children: ReactNode; fallback: ReactNode}> {
  state = { failed: false };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  render() {
    return this.state.failed ? this.props.fallback : this.props.children;
  }
}

function Fallback(props: ZoneViewProps) {
  return (
    <>
      <p role="status" className="map-note">{t("ServiceMap.3dUnavailableChooseASystemOnTheMap")}</p>
      <BmwDiagram {...props} />
    </>
  );
}
