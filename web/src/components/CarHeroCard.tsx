import { displayCarName } from "../lib/car-name.ts";
import { t } from "../lib/i18n.ts";
import { useModuleFeatures } from "../lib/module-features.ts";
import { lazy, Suspense, useLayoutEffect, useRef, useState, type CSSProperties, type PointerEvent, type ReactNode } from "react";
import { flushSync } from "react-dom";
import type {
  CarIssue, CarResponse, MaintenanceItem, MaintenanceOverviewResponse, ServiceZone,
} from "@shared/types";
import type { SummarySnapshot } from "../lib/queries.ts";
import { studioDrive, type GarageView, type MapView, type StageEntrySource } from "../lib/garage-motion.ts";
import { useGarageAccess } from "../lib/garage-access.tsx";
import { defaultCarName } from "../lib/car-scope.ts";
import { daysSinceIsoDate, formatDateRu, todayIso } from "../lib/date.ts";
import { formatMaintenanceRemaining } from "../lib/maintenance-format.ts";
import { formatOdometerKm } from "../lib/money.ts";
import { useTabFilter } from "../lib/tab-memory.ts";
import { buildVehicleHeroReadModel, type VehicleHeroEvent } from "../lib/vehicle-hub.ts";
import { loadServiceMap, prewarmGarageMode } from "./bmw/loaders.ts";
import { transitionGarage } from "./bmw/garage-transition.ts";
import type { ServiceMapProps } from "./bmw/ServiceMap.tsx";
import { GarageMapLoading } from "./bmw/GarageMapLoading.tsx";
import { CarCover } from "./CarCover.tsx";
import { Icon } from "../ui/Icon.tsx";
import { StudioCar, type DriveProgress } from "../features/garage/hero/StudioStage.tsx";
import { HeroMetricsBar } from "../features/garage/hero/HeroMetricsBar.tsx";
import { HeroHub, factorSeverityLabels } from "../features/garage/hero/HeroHub.tsx";

export { StudioFloor, StudioLights } from "../features/garage/hero/StudioStage.tsx";

const ServiceMap = lazy(loadServiceMap);

type DisplayMode = { id: "overview" | "diagram" | "xray" | "list"; label: string };
const bmwModes: DisplayMode[] = [
  { id: "overview", label: t("CarHeroCard.overview") },
  { id: "diagram", label: t("CarHeroCard.map") },
  { id: "xray", label: t("CarHeroCard.xRay") },
];
const standardModes: DisplayMode[] = [
  { id: "overview", label: t("CarHeroCard.overview") },
  { id: "diagram", label: t("CarHeroCard.map") },
];

interface CarHeroCardProps {
  car: CarResponse;
  onBack?: () => void;
  summary: SummarySnapshot | undefined;
  summaryError: unknown;
  month: string;
  maintenance?: MaintenanceOverviewResponse;
  issues?: CarIssue[];
  isBmw?: boolean;
  showBmwVisuals?: boolean;
  onOpenMaintenanceItem?: (item: MaintenanceItem) => void;
  onOpenIssue?: (issue: CarIssue) => void;
  onOpenOdometer?: () => void;
  onOpenServiceBook?: (opener?: HTMLElement) => void;
  onOpenCheatSheet?: () => void;
  onOpenCarSheet: (focus: "garage" | "odometer" | "photo" | "cover") => void;
  onOpenExpenses: () => void;
  onSetup?: () => void;
  service?: Omit<ServiceMapProps, "car" | "garage">;
  studioPending: boolean;
  /** Legacy compact home mode; the unified Car tab uses the full interactive hero. */
  homeMode?: boolean;
  onOpenCarTab?: () => void;
  children?: ReactNode;
}

export function CarHeroCard({
  car, onBack, summary, summaryError, month, maintenance, issues, isBmw = false, showBmwVisuals = false,
  onOpenMaintenanceItem, onOpenIssue, onOpenOdometer, onOpenServiceBook, onOpenCheatSheet,
  onOpenCarSheet, onOpenExpenses, onSetup, service, studioPending, homeMode = false, onOpenCarTab, children,
}: CarHeroCardProps) {
  const home = homeMode;
  const Heading = onBack ? "h1" : "h2";
  const [mode, setMode] = useTabFilter("garageView", "overview");
  const [selected, onSelect] = useTabFilter("garageZone", null);
  const [pendingMode, setPendingMode] = useState<GarageView | null>(null);
  const [healthExpanded, setHealthExpanded] = useState(false);
  const [transitionMeta, setTransitionMeta] = useState<{ from: StageEntrySource; seq: number }>({ from: null, seq: 0 });
  const cardRef = useRef<HTMLElement>(null);
  const driveProgress = useRef<DriveProgress | null>(null);
  const switchToken = useRef(0);
  const cancelMotion = useRef<(() => void) | null>(null);
  const { bmw } = useModuleFeatures();
  const bmwVisuals = bmw && Boolean(isBmw || showBmwVisuals);
  const hasService = Boolean(service) && !home;
  const view: GarageView = hasService
    ? bmwVisuals ? mode : mode === "overview" ? "overview" : mode === "xray" ? "list" : mode
    : "overview";
  const activeMode = hasService ? (pendingMode ?? view) : "overview";
  const displayModes = bmwVisuals ? bmwModes : standardModes;
  const activePillIndex = Math.max(0, displayModes.findIndex((entry) =>
    entry.id === activeMode || (activeMode === "list" && entry.id === "diagram")));
  const heroModel = buildVehicleHeroReadModel({ maintenance, issues, today: todayIso() });
  const health = heroModel.health;
  const nextEvent = heroModel.nextEvent;
  const openOdometer = onOpenOdometer ?? (() => onOpenCarSheet("odometer"));
  const committedViewRef = useRef<GarageView>(view);
  const targetViewRef = useRef<GarageView>(view);
  const subsystemOpener = useRef<HTMLButtonElement>(null);
  const [onSystemReady, setOnSystemReady] = useState<(target: HTMLElement) => boolean>();

  useLayoutEffect(() => {
    if (view === "overview" && committedViewRef.current !== view) {
      const opener = subsystemOpener.current;
      if (opener?.isConnected && document.activeElement?.matches(".garage-modes button:focus-visible")) {
        opener.focus({ preventScroll: true });
        opener.scrollIntoView({ block: "center", behavior: "instant" });
      }
      subsystemOpener.current = null;
    }
    committedViewRef.current = view;
  }, [view]);

  useLayoutEffect(() => {
    targetViewRef.current = committedViewRef.current;
    setPendingMode(null);
    setOnSystemReady(undefined);
    subsystemOpener.current = null;
    driveProgress.current = null;
    return () => {
      switchToken.current += 1;
      cancelMotion.current?.();
      cancelMotion.current = null;
    };
  }, [car.id, hasService]);
  const odometer = formatOdometerKm(car.odometerKm);
  const days = daysSinceIsoDate(car.odometerUpdatedAt);
  const stale = days !== null && days >= 30;
  const measured = car.odometerUpdatedAt ? formatDateRu(car.odometerUpdatedAt) : null;
  const details = [car.spec.trim(), car.plate.trim()].filter(Boolean).join(" · ") ||
    (bmwVisuals && car.name === defaultCarName ? t("CarHeroCard.bmw5SeriesG30Diagram") : "");
  const carAction = () => home ? onOpenCarTab?.() : onOpenCarSheet("garage");
  const mapButton = useRef<HTMLButtonElement>(null);
  const customCover = car.coverSource === "custom";
  const customStudio = car.studioCover && car.photoStyle === "studio" ? car.photoPreviewUrl ?? car.photoUrl : null;
  const studio = !!customStudio || (bmwVisuals && car.coverSource === "default" && !car.photoUrl);
  const { manageCar: canManage, canWriteNonFuel } = useGarageAccess();
  const odometerAction = canWriteNonFuel ? t("CarHeroCard.updateMileage") : t("CarHeroCard.mileageHistory");
  const hasReading = Boolean(car.odometerUpdatedAt || car.odometerKm);
  const odometerLabel = hasReading
    ? odometer
    : canWriteNonFuel ? t("CarHeroCard.setMileage") : t("CarHeroCard.mileageUnknown");
  const canChooseBody = bmw && canManage && car.coverSource === "default";
  const coverLabel = home ? t("CarHeroCard.openCarTab")
    : bmwVisuals ? t("CarHeroCard.openBMWPartsMap") : service ? t("CarHeroCard.openCarParts") : t("CarHeroCard.openCarSettings");
  const photoAction = customCover ? t("CarHeroCard.changePhoto") : t("CarHeroCard.addPhoto");
  const swipeStart = useRef<{ id: number; x: number; y: number } | null>(null);
  const swipeCompleted = useRef(false);
  const grade = health.kind === "score"
    ? health.score >= 90 ? "S" : health.score >= 80 ? "A" : health.score >= 60 ? "B" : "C"
    : undefined;

  function startSwipe(event: PointerEvent<HTMLElement>) {
    swipeStart.current = null;
    if (!event.isPrimary || event.button !== 0 || event.clientX <= 42 && event.currentTarget.closest("[data-back-gesture]")) return;
    swipeCompleted.current = false;
    if (home || !service || !(event.target instanceof Element) || !event.target.closest(".garage-stage") ||
      event.target.closest(".studio-hotspot, .studio-popover, .hero-camera, .hero-light, .car-cover-chip, canvas, input, select, [data-swipe]")) return;
    swipeStart.current = { id: event.pointerId, x: event.clientX, y: event.clientY };
  }

  function finishSwipe(event: PointerEvent<HTMLElement>) {
    const start = swipeStart.current;
    if (start?.id !== event.pointerId) return;
    swipeStart.current = null;
    const dx = event.clientX - start.x;
    const dy = event.clientY - start.y;
    if (Math.abs(dx) <= 48 || Math.abs(dx) <= Math.abs(dy) * 1.4) return;
    swipeCompleted.current = true;
    const step = dx < 0 ? 1 : -1;
    const next = displayModes[(activePillIndex + step + displayModes.length) % displayModes.length];
    if (next) void switchMode(next.id);
  }

  function commitModeSwitch(from: GarageView, next: GarageView, token: number) {
    const card = cardRef.current;
    if (!card || token !== switchToken.current) return;
    if (from === next) {
      setPendingMode(null);
      return;
    }
    const custom = customCover && (from === "overview" || next === "overview");
    cancelMotion.current = transitionGarage(card, from, next, custom, () => {
      if (token !== switchToken.current) return false;
      if (next === "overview" && (!driveProgress.current || driveProgress.current.elapsed >= studioDrive.duration)) {
        const lift = from === "xray" ? -Number.parseFloat(getComputedStyle(card).getPropertyValue("--garage-xray-controls-h")) / 2 : 0;
        driveProgress.current = { elapsed: 0, lift: lift || 0 };
      }
      flushSync(() => {
        setTransitionMeta(previous => ({ from: custom ? "custom" : from, seq: previous.seq + 1 }));
        setMode(next);
        setPendingMode(null);
      });
      return true;
    }, () => { cancelMotion.current = null; });
  }

  async function switchMode(next: GarageView) {
    if (home || !service || (!bmwVisuals && next === "xray") || next === targetViewRef.current) return;
    if (next !== "diagram") setOnSystemReady(undefined);
    targetViewRef.current = next;
    const token = ++switchToken.current;
    // A queued update may still run after skipTransition().
    cancelMotion.current?.();
    cancelMotion.current = null;

    setPendingMode(next === committedViewRef.current ? null : next);
    if (next !== committedViewRef.current) await prewarmGarageMode(next);
    commitModeSwitch(committedViewRef.current, next, token);
  }

  function openCover() {
    if (home) {
      onOpenCarTab?.();
      return;
    }
    if (service) {
      switchMode("diagram");
      mapButton.current?.focus({ preventScroll: true });
    } else {
      carAction();
    }
  }

  function openSubsystem(zone: ServiceZone, opener: HTMLButtonElement, keyboard: boolean) {
    if (home) {
      onOpenCarTab?.();
      return;
    }
    if (!service) return;
    subsystemOpener.current = keyboard ? opener : null;
    // The map chunk and its records may arrive after the view transition.
    setOnSystemReady(() => (target: HTMLElement) => {
      setOnSystemReady(undefined);
      if (keyboard && document.activeElement !== opener) return false;
      if (keyboard) target.focus({ preventScroll: true });
      return true;
    });
    onSelect(zone);
    void switchMode("diagram");
  }

  function nextEventMeta(event: NonNullable<VehicleHeroEvent>) {
    if (event.kind === "issue") return t("CarHeroCard.issueValuePriority", { value: factorSeverityLabels[event.issue.severity] });
    if (event.item.status === "overdue") return `${t("CarHeroCard.serviceOverdue")} · ${formatMaintenanceRemaining(event.item)}`;
    if (event.item.status === "due_soon") return `${t("CarHeroCard.serviceDueSoon")} · ${formatMaintenanceRemaining(event.item)}`;
    return `${t("CarHeroCard.upNext")} · ${formatMaintenanceRemaining(event.item)}`;
  }

  function openNextEvent(event: NonNullable<VehicleHeroEvent>) {
    if (event.kind === "issue") onOpenIssue?.(event.issue);
    else onOpenMaintenanceItem?.(event.item);
  }

  return (
    <section
      ref={cardRef}
      className="car-hero grid grid-cols-1 items-center text-content"
      aria-label={t("CarHeroCard.carCard")}
      data-garage-mode={view}
      data-cover-transition={customCover ? "crossfade" : "morph"}
      data-garage-shell={hasService || (!home && studioPending) || undefined}
      data-home={home || undefined}
      onPointerDownCapture={startSwipe}
      onPointerUpCapture={finishSwipe}
      onPointerCancelCapture={event => {
        if (swipeStart.current?.id === event.pointerId) swipeStart.current = null;
      }}
      onClickCapture={event => {
        if (swipeCompleted.current && event.detail > 0) {
          event.preventDefault();
          event.stopPropagation();
        }
      }}
    >
      <div className="hero-top flex min-w-0 flex-wrap items-start justify-between gap-x-2 gap-y-1" data-vehicle-header={onBack ? "" : undefined}>
        {onBack && <button type="button" className="hero-back" aria-label={t("ui.back")} onClick={onBack}>
          <Icon name="previous" size={22} />
        </button>}
        <div className="hero-identity min-w-0 max-w-full flex-auto wrap-anywhere">
          <Heading className="car-name">
            <button className="flex min-h-tap max-w-full items-center gap-3 text-left wrap-anywhere" type="button" onClick={carAction} aria-haspopup={home ? undefined : "dialog"}>
              <span>{displayCarName(car.name)}</span><Icon name="next" size={14} weight="bold" />
            </button>
          </Heading>
          {car.accessRole === "editor" ? (
            <div className="car-sub-line wrap-anywhere text-secondary leading-[1.35]">{t("CarHeroCard.family")}{car.ownerDisplayName ? ` · ${car.ownerDisplayName}` : ""}</div>
          ) : null}
          {(details || studioPending) && <div className="car-sub-line wrap-anywhere text-secondary leading-[1.35]">{details}</div>}
        </div>
        <button type="button" className="hero-odometer tnum ml-auto flex min-h-tap max-w-full flex-none flex-col justify-center whitespace-nowrap" onClick={openOdometer}
          aria-label={`${hasReading ? t("CarHeroCard.mileage") + " " + odometer : odometerLabel}${measured ? t("CarHeroCard.measured") + " " + measured : ""}${stale ? " " + t("CarHeroCard.outdated") : ""}. ${odometerAction}`}>
          <span className="flex items-center gap-[7px]"><Icon name="gauge" size={18} />{odometerLabel}</span>
          {stale && <small className="tnum block text-right">{days} {t("CarHeroCard.daysAgo")}</small>}
        </button>
        {onSetup && <button type="button" className="hero-setup ml-auto flex min-h-tap max-w-full items-center gap-[5px] wrap-anywhere" onClick={onSetup}>{t("CarHeroCard.setUpCar")} <Icon name="next" size={14} /></button>}
      </div>
      {studioPending && !home && <div className="garage-modes" aria-hidden="true" />}
      {service && !home && (
        <div className="garage-modes" role="group" aria-label={t("CarHeroCard.carView")} data-mode={activeMode}
          data-pending={pendingMode !== null || undefined}>
          <div
            className="garage-modes-inner relative grid rounded-[inherit]"
            style={{ "--mode-index": activePillIndex, "--mode-count": displayModes.length } as CSSProperties}
          >
            <span className="garage-mode-pill pointer-events-none absolute inset-y-0 left-0 z-0 rounded-[inherit]" aria-hidden="true" />
            {displayModes.map((entry) => {
              const active = entry.id === activeMode || (activeMode === "list" && entry.id === "diagram");
              const mapEntry = entry.id === "diagram";
              return (
                <button
                  key={entry.id}
                  className="relative z-1 min-h-tap"
                  type="button"
                  ref={mapEntry ? mapButton : undefined}
                  aria-pressed={active}
                  onPointerEnter={() => prewarmGarageMode(entry.id)}
                  onFocus={() => prewarmGarageMode(entry.id)}
                  onTouchStart={() => prewarmGarageMode(entry.id)}
                  onClick={() => switchMode(entry.id)}
                >
                  <span className="garage-mode-label relative z-1 inline-block">{entry.label}</span>
                </button>
              );
            })}
          </div>
        </div>
      )}
      {service && view !== "overview" ? (
        <Suspense fallback={<GarageMapLoading>{t("CarHeroCard.loadingParts")}</GarageMapLoading>}>
          <ServiceMap
            {...service}
            car={car}
            isBmw={bmwVisuals}
            garage={{
              view,
              onView: (next: MapView) => switchMode(next),
              selected,
              onSelect,
              onSystemReady,
              fromView: transitionMeta.from,
              transitionSeq: transitionMeta.seq,
            }}
          />
        </Suspense>
      ) : (
        <>
          <div className="hero-cover garage-stage relative isolate min-w-0">
            {studioPending ? (
              <div className="hero-studio" aria-hidden="true"><div className="hero-stage" /></div>
            ) : studio ? (
              <StudioCar key={car.id} label={coverLabel} onOpen={openCover} custom={customStudio ?? undefined}
                lights={car.studioLights} driveProgress={driveProgress} swipeCompleted={swipeCompleted}
                hotspots={bmwVisuals && !customStudio ? {
                  service: nextEvent ? (
                    <p><b>{nextEvent.kind === "issue" ? nextEvent.issue.title : nextEvent.item.title}</b>
                      <small>{nextEventMeta(nextEvent)}</small>
                    </p>
                  ) : <p>{maintenance ? t("CarHeroCard.noUpcomingServicePlanned") : t("CarHeroCard.servicePlanUnavailable")}</p>,
                  odometer: (
                    <p><b className="tnum">{hasReading ? odometer : t("CarHeroCard.mileageUnknown")}</b>
                      {measured && <small>{t("CarHeroCard.reading")} {measured}</small>}
                    </p>
                  ),
                } : undefined} />
            ) : (
              <CarCover
                key={car.id}
                photo={customCover ? car : undefined}
                src={customCover ? (car.photoPreviewUrl ?? car.coverUrl) : car.coverUrl}
                alt={displayCarName(car.name)}
                eager
                label={coverLabel}
                onOpen={openCover}
              />
            )}
            {customCover && !studio ? (
              <span className="car-cover-chip">{t("CarHeroCard.myPhoto")}</span>
            ) : canChooseBody ? (
              <button type="button" className="car-cover-chip" aria-label={t("CarHeroCard.chooseBody")}
                aria-haspopup="dialog" title={t("CarHeroCard.chooseBody")} onClick={() => onOpenCarSheet("cover")}>
                <Icon name="car" size={20} />
              </button>
            ) : null}
            {canManage && (
              <button type="button" className="hero-camera" aria-haspopup="dialog" aria-label={photoAction}
                title={photoAction} onClick={() => onOpenCarSheet("photo")}>
                <Icon name="camera" size={20} />
              </button>
            )}
          </div>
          <HeroMetricsBar car={car} summary={summary} summaryError={summaryError} month={month}
            home={home} onOpenExpenses={onOpenExpenses}>
            {children}
          </HeroMetricsBar>
        </>
      )}
      {!home && (
      <HeroHub
        health={health}
        heroModel={heroModel}
        nextEvent={nextEvent}
        healthExpanded={healthExpanded}
        onToggleHealth={() => setHealthExpanded((expanded) => !expanded)}
        grade={grade}
        onOpenOdometer={openOdometer}
        onOpenIssue={onOpenIssue}
        onOpenMaintenanceItem={onOpenMaintenanceItem}
        onOpenSubsystem={openSubsystem}
        nextEventMeta={nextEventMeta}
        onOpenNextEvent={openNextEvent}
        onOpenServiceBook={onOpenServiceBook}
        onOpenCheatSheet={onOpenCheatSheet}
      />
      )}
    </section>
  );
}
