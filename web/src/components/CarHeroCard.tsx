import { displayCarName } from "../lib/car-name.ts";
import { volumeFactor } from "../lib/regional.ts";
import { volumeUnit } from "../lib/money.ts";
import { t } from "../lib/i18n.ts";
import { useModuleFeatures } from "../lib/module-features.ts";
import { lazy, Suspense, useEffect, useId, useLayoutEffect, useRef, useState, type CSSProperties, type MouseEvent, type PointerEvent, type ReactNode, type RefObject } from "react";
import { flushSync } from "react-dom";
import type {
  CarIssue, CarResponse, MaintenanceItem, MaintenanceOverviewResponse, ServiceZone, StudioLight,
} from "@shared/types";
import studioCar from "/bmw-g30-studio.webp?url";
import type { SummarySnapshot } from "../lib/queries.ts";
import { sampleStudioDrive, studioDrive, type GarageView, type MapView, type StageEntrySource } from "../lib/garage-motion.ts";
import { useGarageAccess } from "../lib/garage-access.tsx";
import { defaultCarName } from "../lib/car-scope.ts";
import { daysSinceIsoDate, formatDateRu, formatMonthRu, todayIso } from "../lib/date.ts";
import { formatMaintenanceRemaining } from "../lib/maintenance-format.ts";
import { formatConsumption, formatWrappableKopecks, formatOdometerKm } from "../lib/money.ts";
import { monthlyPace } from "../lib/monthly-norm.ts";
import { useTabFilter } from "../lib/tab-memory.ts";
import {
  buildVehicleHeroReadModel, healthToneLabels, subsystemStatusLabels,
  type VehicleHeroEvent,
} from "../lib/vehicle-hub.ts";
import { loadServiceMap, prewarmGarageMode } from "./bmw/loaders.ts";
import { transitionGarage } from "./bmw/garage-transition.ts";
import { prefersReducedMotion } from "../lib/motion.ts";
import type { ServiceMapProps } from "./bmw/ServiceMap.tsx";
import { GarageMapLoading } from "./bmw/GarageMapLoading.tsx";
import { ZoneSymbol } from "./bmw/ZoneSymbol.tsx";
import { CarCover } from "./CarCover.tsx";
import { CameraIcon, CarIcon, ChevronRightIcon, Icon } from "./Icons.tsx";

const ServiceMap = lazy(loadServiceMap);

type DisplayMode = { id: "overview" | "diagram" | "xray" | "list"; label: string };
const bmwModes: DisplayMode[] = [
  { id: "overview", label: t("CarHeroCard.overview") },
  { id: "diagram", label: t("CarHeroCard.map") },
  { id: "xray", label: t("CarHeroCard.xRay") },
];
const standardModes: DisplayMode[] = [
  { id: "overview", label: t("CarHeroCard.overview") },
  { id: "list", label: t("CarHeroCard.parts") },
];
const factorSeverityLabels: Record<CarIssue["severity"], string> = {
  low: t("CarHeroCard.low"),
  medium: t("CarHeroCard.medium"),
  high: t("CarHeroCard.high"),
};

function operationCountLabel(count: number): string {
  const mod10 = count % 10;
  const mod100 = count % 100;
  if (mod10 === 1 && mod100 !== 11) return `${count} ${t("CarHeroCard.transactionOne")}`;
  if (mod10 >= 2 && mod10 <= 4 && (mod100 < 12 || mod100 > 14)) return `${count} ${t("CarHeroCard.transactionFew")}`;
  return `${count} ${t("CarHeroCard.transactionMany")}`;
}

interface CarHeroCardProps {
  car: CarResponse;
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

// Both lighting layers share the supplied shot's coordinates and move with it.
export function StudioFloor() {
  const floor = useId();
  return (
    <svg aria-hidden="true" className="studio-floor" viewBox="0 0 1220 555">
      <defs>
        <radialGradient id={floor}>
          <stop stopColor="#92bbef" stopOpacity=".4" />
          <stop offset=".6" stopColor="#81b1eb" stopOpacity=".19" />
          <stop offset="1" stopColor="#709ed7" stopOpacity="0" />
        </radialGradient>
      </defs>
      <g fill={`url(#${floor})`} transform="rotate(-3 610 468)">
        <ellipse cx="610" cy="468" rx="618" ry="101" />
        <ellipse cx="710" cy="512" rx="485" ry="54" opacity=".56" />
      </g>
    </svg>
  );
}

export function StudioLights({ lights }: { lights?: StudioLight[] }) {
  const beam = useId();
  const halo = useId();
  const flare = useId();
  const customLights = lights && lights.length > 0 ? lights : null;
  return (
    <svg aria-hidden="true" className={customLights ? "studio-lights studio-lights--custom" : "studio-lights"}
      viewBox="0 0 1220 555" fill="none" strokeLinecap="round">
      <defs>
        <radialGradient id={beam}>
          <stop stopColor="#d8f6ff" stopOpacity=".95" />
          <stop offset=".3" stopColor="#83d1ff" stopOpacity=".62" />
          <stop offset=".62" stopColor="#56b5ff" stopOpacity=".22" />
          <stop offset="1" stopColor="#56b5ff" stopOpacity="0" />
        </radialGradient>
        {customLights && (
          <>
            <radialGradient id={halo}>
              <stop stopColor="#ffffff" stopOpacity=".92" />
              <stop offset=".42" stopColor="#d8f4ff" stopOpacity=".66" />
              <stop offset="1" stopColor="#9fe2ff" stopOpacity="0" />
            </radialGradient>
            <radialGradient id={flare}>
              <stop stopColor="#eefbff" stopOpacity=".68" />
              <stop offset=".5" stopColor="#a4ddff" stopOpacity=".24" />
              <stop offset="1" stopColor="#a4ddff" stopOpacity="0" />
            </radialGradient>
          </>
        )}
      </defs>
      {customLights ? (
        <>
          <g fill={`url(#${beam})`}>
            {customLights.map((l, idx) => (
              <ellipse key={`glow-${idx}`} cx={l.x} cy={l.y} rx={l.rx} ry={l.ry} />
            ))}
          </g>
          <g fill={`url(#${flare})`}>
            {customLights.map((l, idx) => (
              <ellipse key={`flare-${idx}`} cx={l.x} cy={l.y} rx={l.rx * 1.45} ry={Math.max(11, l.ry * 0.22)} />
            ))}
          </g>
          <g fill={`url(#${halo})`}>
            {customLights.map((l, idx) => (
              <ellipse key={`halo-${idx}`} cx={l.x} cy={l.y} rx={l.rx * 0.46} ry={l.ry * 0.46} />
            ))}
          </g>
          <g fill="#f6fdff">
            {customLights.map((l, idx) => (
              <ellipse
                key={`core-${idx}`}
                cx={l.x}
                cy={l.y}
                rx={Math.max(6, Math.round(l.rx * 0.13))}
                ry={Math.max(5, Math.round(l.ry * 0.13))}
              />
            ))}
          </g>
        </>
      ) : (
        <>
          <g fill={`url(#${beam})`}>
            <ellipse cx="76" cy="291" rx="62" ry="66" />
            <ellipse cx="391" cy="294" rx="84" ry="62" />
            <ellipse cx="469" cy="288" rx="90" ry="64" />
          </g>
          <g stroke="#c3eaff" strokeWidth="7">
            <path d="M66 268 91 279M65 293Q65 309 89 309M336 285 524 266" />
            <path d="M352 308Q358 321 392 314L409 310 419 292M431 305Q438 317 478 308L490 302 502 283" />
          </g>
          <g fill="#f3fdff">
            <ellipse cx="76" cy="291" rx="8" ry="9" />
            <ellipse cx="391" cy="294" rx="12" ry="9" />
            <ellipse cx="469" cy="288" rx="14" ry="10" />
          </g>
        </>
      )}
    </svg>
  );
}

type DriveProgress = { elapsed: number; lift: number };

const studioPins = [
  { id: "service", label: t("CarHeroCard.serviceAndIssues") },
  { id: "odometer", label: t("CarHeroCard.carMileage") },
] as const;
type StudioPin = (typeof studioPins)[number]["id"];

function StudioCar({ onOpen, label, custom, lights, driveProgress, hotspots, swipeCompleted }: {
  onOpen: () => void;
  label: string;
  custom?: string;
  lights?: StudioLight[];
  driveProgress: RefObject<DriveProgress | null>;
  hotspots?: Record<StudioPin, ReactNode>;
  swipeCompleted: RefObject<boolean>;
}) {
  const [lit, setLit] = useTabFilter("studioLights", true);
  const [zoomed, setZoomed] = useState(false);
  const stagePointer = useRef("");
  const tapTimer = useRef<number | undefined>(undefined);
  const shot = useRef<HTMLSpanElement>(null);
  const drive = useRef<HTMLSpanElement>(null);
  const scene = useRef<HTMLDivElement>(null);
  const activePinButton = useRef<HTMLButtonElement>(null);
  const [activePin, setActivePin] = useState<(typeof studioPins)[number] | null>(null);
  const popoverId = useId();
  const hasLights = !custom || Boolean(lights && lights.length > 0);

  useLayoutEffect(() => () => window.clearTimeout(tapTimer.current), []);

  useEffect(() => {
    if (!activePin) return;
    function dismissOutside(event: globalThis.PointerEvent) {
      if (!(event.target instanceof Element) || !scene.current?.contains(event.target) ||
        !event.target.closest(".studio-hotspot, .studio-popover")) setActivePin(null);
    }
    document.addEventListener("pointerdown", dismissOutside, true);
    return () => document.removeEventListener("pointerdown", dismissOutside, true);
  }, [activePin]);

  function closePopover() {
    setActivePin(null);
    activePinButton.current?.focus({ preventScroll: true });
  }

  function cancelStageTap() {
    window.clearTimeout(tapTimer.current);
    tapTimer.current = undefined;
  }

  function handleStageClick(event: MouseEvent<HTMLButtonElement>) {
    const touch = event.detail > 0 && stagePointer.current === "touch";
    stagePointer.current = "";
    if (!touch) {
      cancelStageTap();
      onOpen();
      return;
    }
    if (tapTimer.current !== undefined) {
      cancelStageTap();
      setZoomed(value => !value);
      return;
    }
    tapTimer.current = window.setTimeout(() => {
      tapTimer.current = undefined;
      if (!swipeCompleted.current) onOpen();
    }, 280);
  }

  useLayoutEffect(() => {
    const progress = driveProgress.current;
    const frame = drive.current;
    if (!progress || progress.elapsed >= studioDrive.duration || !frame || prefersReducedMotion()) return;
    const keyframes = Array.from({ length: 41 }, (_, i) => {
      const t = i / 40 * studioDrive.duration;
      const { remaining, velocity } = sampleStudioDrive(t);
      return { transform: `translate3d(${16 * remaining}%, ${progress.lift * remaining}px, 0) rotate(${velocity * .11}deg)` };
    });
    const motion = frame.animate(keyframes, { duration: studioDrive.duration });
    motion.currentTime = progress.elapsed;
    const lights = lit ? frame.querySelector(".studio-lights") : null;
    const anticipation = lights?.animate([
      { offset: 0, opacity: .55 }, { offset: .12, opacity: 1 }, { offset: 1, opacity: 1 },
    ], { duration: studioDrive.duration });
    if (anticipation) anticipation.currentTime = progress.elapsed;
    const preference = matchMedia("(prefers-reduced-motion: reduce)");
    const stop = () => {
      if (!preference.matches) return;
      motion.finish();
      anticipation?.finish();
    };
    preference.addEventListener("change", stop);
    return () => {
      preference.removeEventListener("change", stop);
      driveProgress.current = { ...progress, elapsed: Number(motion.currentTime ?? studioDrive.duration) };
      motion.cancel();
      anticipation?.cancel();
    };
  }, [custom, driveProgress, lit]);

  useLayoutEffect(() => {
    const element = shot.current!;
    const scroll = element.closest<HTMLElement>(".app-scroll");
    if (!scroll || (CSS.supports("animation-timeline: scroll()") &&
      CSS.supports("animation-range: 0px 280px"))) return;

    // WebViews without scroll timelines need only a scroll sample, never a layout read.
    const motion = matchMedia("(prefers-reduced-motion: no-preference)");
    let previous = -1;
    const sync = () => {
      const t = Math.min(1, Math.max(0, scroll.scrollTop / 280));
      if (previous === t) return;
      previous = t;
      element.style.transform = `translate3d(${-9 * t}%, ${5 * t}%, 0) scale(${1 - .22 * t})`;
    };
    const update = () => {
      scroll.removeEventListener("scroll", sync);
      if (motion.matches) {
        scroll.addEventListener("scroll", sync, { passive: true });
        sync();
      } else {
        previous = -1;
        element.style.removeProperty("transform");
      }
    };
    update();
    motion.addEventListener("change", update);
    return () => {
      motion.removeEventListener("change", update);
      scroll.removeEventListener("scroll", sync);
      element.style.removeProperty("transform");
    };
  }, []);

  return (
    <div className="hero-studio" data-lit={lit} data-zoom={zoomed}>
      <div className="hero-studio-scene" ref={scene} onKeyDown={event => {
        if (event.key === "Escape" && activePin) {
          event.stopPropagation();
          closePopover();
        }
      }}>
        <button className="hero-stage" type="button" aria-label={label}
          onPointerDown={event => { stagePointer.current = event.pointerType; }}
          onPointerCancel={() => { stagePointer.current = ""; }}
          onClick={handleStageClick} />
        <span className="studio-camera-rig">
          <span className="hero-motion" ref={shot}>
            <span className="studio-frame" ref={drive}>
              <StudioFloor />
              <img className="car-hero-img" width="1220" height="555" fetchPriority="high" draggable={false} alt=""
                src={custom || studioCar} style={custom ? { objectFit: "contain" } : undefined} />
              {custom ? (lights && lights.length > 0 ? <StudioLights lights={lights} /> : null) : <StudioLights />}
              {hotspots && studioPins.map(pin => (
                <button key={pin.id} type="button" className="studio-hotspot" data-pin={pin.id}
                  aria-label={pin.label} aria-expanded={activePin === pin}
                  aria-controls={activePin === pin ? popoverId : undefined}
                  onClick={event => {
                    event.stopPropagation();
                    cancelStageTap();
                    activePinButton.current = event.currentTarget;
                    setActivePin(current => current === pin ? null : pin);
                  }}
                />
              ))}
            </span>
          </span>
        </span>
        {hotspots && activePin && (
          <div className="studio-popover" id={popoverId} role="region"
            aria-label={activePin.label}
            onClick={event => event.stopPropagation()}>
            <div className="studio-popover-heading">
              <strong>{activePin.label}</strong>
              <button type="button" aria-label={t("CarHeroCard.dismissTip")} onClick={closePopover}>
                <Icon name="close" size={16} />
              </button>
            </div>
            {hotspots[activePin.id]}
          </div>
        )}
      </div>
      {hasLights && (
        <button type="button" className="hero-light" aria-pressed={lit} aria-label={t("CarHeroCard.headlightOverlay")}
          title={t("CarHeroCard.headlightOverlay")} onClick={() => {
            cancelStageTap();
            setLit(value => !value);
          }}>
          <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor"
            strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <path d="M12 5c-1.6 1-1.6 13 0 14 5.3.2 9.5-2.6 9.5-7S17.3 4.8 12 5Z" />
            <path d="m7.5 6-5 2m4.7 2-5 2m5.3 2-5 2m5.5 2-5 2" />
          </svg>
        </button>
      )}
    </div>
  );
}

export function CarHeroCard({
  car, summary, summaryError, month, maintenance, issues, isBmw = false, showBmwVisuals = false,
  onOpenMaintenanceItem, onOpenIssue, onOpenOdometer, onOpenServiceBook, onOpenCheatSheet,
  onOpenCarSheet, onOpenExpenses, onSetup, service, studioPending, homeMode = false, onOpenCarTab, children,
}: CarHeroCardProps) {
  const home = homeMode;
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
    ? bmwVisuals ? mode : mode === "overview" ? "overview" : "list"
    : "overview";
  const activeMode = hasService ? (pendingMode ?? view) : "overview";
  const displayModes = bmwVisuals ? bmwModes : standardModes;
  const activePillIndex = Math.max(0, displayModes.findIndex((entry) =>
    entry.id === activeMode || (bmwVisuals && activeMode === "list" && entry.id === "diagram")));
  const heroModel = buildVehicleHeroReadModel({ maintenance, issues, today: todayIso() });
  const health = heroModel.health;
  const nextEvent = heroModel.nextEvent;
  const openOdometer = onOpenOdometer ?? (() => onOpenCarSheet("odometer"));
  const committedViewRef = useRef<GarageView>(view);
  const targetViewRef = useRef<GarageView>(view);

  useLayoutEffect(() => {
    committedViewRef.current = view;
  }, [view]);

  useLayoutEffect(() => {
    targetViewRef.current = committedViewRef.current;
    setPendingMode(null);
    driveProgress.current = null;
    return () => {
      switchToken.current += 1;
      cancelMotion.current?.();
      cancelMotion.current = null;
    };
  }, [car.id, hasService]);
  const monthLabel = formatMonthRu(month);
  const spend = summary ? formatWrappableKopecks(summary.overviewTotalKopecks ?? summary.totalKopecks) : summaryError ? "—" : "…";
  const pace = monthlyPace(summary);
  const paceLabel = pace
    ? t(` Норма около ${pace.norm}${pace.over ? " превышена" : ""}: регулярные ${pace.regular}, резерв ${pace.reserve}, разовые ${pace.oneOff}. Сегодня прошло ${Math.round(pace.todayPercent)}% месяца.`, ` Typical spending: ${pace.norm}${pace.over ? " (exceeded)" : ""}. Recurring: ${pace.regular}, reserve: ${pace.reserve}, one-off: ${pace.oneOff}. ${Math.round(pace.todayPercent)}% of the month has passed.`)
    : "";
  const odometer = formatOdometerKm(car.odometerKm);
  const days = daysSinceIsoDate(car.odometerUpdatedAt);
  const stale = days !== null && days >= 30;
  const measured = car.odometerUpdatedAt ? formatDateRu(car.odometerUpdatedAt) : null;
  const {
    avgLitersPer100Km,
    lastPricePerLiterKopecks,
    estimatedRangeKm,
    consumptionAnomalyPercent,
  } = car.fuelStats;
  const [consumption, unit] = avgLitersPer100Km === null
    ? [] : formatConsumption(avgLitersPer100Km).split(/(\s.*)/u);
  const price = lastPricePerLiterKopecks === null ? null : formatWrappableKopecks(Math.round(lastPricePerLiterKopecks * volumeFactor), { alwaysShowKopecks: true });
  const details = [car.spec.trim(), car.plate.trim()].filter(Boolean).join(" · ") ||
    (bmwVisuals && car.name === defaultCarName ? t("CarHeroCard.bmw5SeriesG30Diagram") : "");
  const carAction = () => home ? onOpenCarTab?.() : onOpenCarSheet("garage");
  const mapButton = useRef<HTMLButtonElement>(null);
  const customCover = car.coverSource === "custom";
  const customStudio = car.studioCover && car.photoStyle === "studio" ? car.photoPreviewUrl ?? car.photoUrl : null;
  const studio = !!customStudio || (bmwVisuals && car.coverSource === "default" && !car.photoUrl);
  const { manageCar: canManage, readOnly } = useGarageAccess();
  const odometerAction = readOnly ? t("CarHeroCard.mileageHistory") : t("CarHeroCard.updateMileage");
  const hasReading = Boolean(car.odometerUpdatedAt || car.odometerKm);
  const odometerLabel = hasReading
    ? odometer
    : readOnly ? t("CarHeroCard.mileageUnknown") : t("CarHeroCard.setMileage");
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
    if (!event.isPrimary || event.button !== 0) return;
    swipeCompleted.current = false;
    swipeStart.current = null;
    if (home || !service || !(event.target instanceof Element) || !event.target.closest(".garage-stage") ||
      event.target.closest(".studio-hotspot, .studio-popover, .hero-camera, .hero-light, .car-cover-chip, canvas, input, select")) return;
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
    if (home || !service || (!bmwVisuals && (next === "xray" || next === "diagram")) || next === targetViewRef.current) return;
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
      switchMode(bmwVisuals ? "diagram" : "list");
      mapButton.current?.focus({ preventScroll: true });
    } else {
      carAction();
    }
  }

  function openSubsystem(zone: ServiceZone) {
    if (home) {
      onOpenCarTab?.();
      return;
    }
    if (!service) return;
    onSelect(zone);
    void switchMode(bmwVisuals ? "diagram" : "list");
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
      className="car-hero"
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
      <div className="hero-top">
        <div className="hero-identity">
          <h2 className="car-name">
            <button type="button" onClick={carAction} aria-haspopup={home ? undefined : "dialog"}>
              {displayCarName(car.name)}<ChevronRightIcon size={14} />
            </button>
          </h2>
          {car.accessRole === "editor" ? (
            <div className="car-sub-line">{t("CarHeroCard.family")}{car.ownerDisplayName ? ` · ${car.ownerDisplayName}` : ""}</div>
          ) : null}
          {(details || studioPending) && <div className="car-sub-line">{details}</div>}
        </div>
        <button type="button" className="hero-odometer tnum" onClick={openOdometer}
          aria-label={`${hasReading ? t("CarHeroCard.mileage") + " " + odometer : odometerLabel}${measured ? t("CarHeroCard.measured") + " " + measured : ""}${stale ? " " + t("CarHeroCard.outdated") : ""}. ${odometerAction}`}>
          <span><Icon name="gauge" size={18} />{odometerLabel}</span>
          {stale && <small>{days} {t("CarHeroCard.daysAgo")}</small>}
        </button>
        {onSetup && <button type="button" className="hero-setup" onClick={onSetup}>{t("CarHeroCard.setUpCar")} <Icon name="next" size={14} /></button>}
      </div>
      {studioPending && !home && <div className="garage-modes" aria-hidden="true" />}
      {service && !home && (
        <div className="garage-modes" role="group" aria-label={t("CarHeroCard.carView")} data-mode={activeMode}
          data-pending={pendingMode !== null || undefined}>
          <div
            className="garage-modes-inner"
            style={{ "--mode-index": activePillIndex, "--mode-count": displayModes.length } as CSSProperties}
          >
            <span className="garage-mode-pill" aria-hidden="true" />
            {displayModes.map((entry) => {
              const active = entry.id === activeMode || (bmwVisuals && activeMode === "list" && entry.id === "diagram");
              const mapEntry = entry.id === (bmwVisuals ? "diagram" : "list");
              return (
                <button
                  key={entry.id}
                  type="button"
                  ref={mapEntry ? mapButton : undefined}
                  aria-pressed={active}
                  onPointerEnter={() => prewarmGarageMode(entry.id)}
                  onFocus={() => prewarmGarageMode(entry.id)}
                  onTouchStart={() => prewarmGarageMode(entry.id)}
                  onClick={() => switchMode(entry.id)}
                >
                  <span className="garage-mode-label">{entry.label}</span>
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
              fromView: transitionMeta.from,
              transitionSeq: transitionMeta.seq,
            }}
          />
        </Suspense>
      ) : (
        <>
          <div className="hero-cover garage-stage">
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
                <CarIcon size={20} />
              </button>
            ) : null}
            {canManage && (
              <button type="button" className="hero-camera" aria-haspopup="dialog" aria-label={photoAction}
                title={photoAction} onClick={() => onOpenCarSheet("photo")}>
                <CameraIcon size={20} />
              </button>
            )}
          </div>
          <div className="hero-summary garage-panel">
            {home ? (
              <div className="hero-stats hero-stats--home">
                <button
                  type="button"
                  className="hero-home-stat"
                  onClick={onOpenExpenses}
                  aria-label={`${t("CarHeroCard.expenses")} ${monthLabel} ${spend}${summary ? ` · ${operationCountLabel(summary.entryCount)}` : ""}. ${t("CarHeroCard.monthlyExpenses")}. ${t("CarHeroCard.openAnalytics")}`}
                >
                  <span className="hero-home-stat-label">{t("CarHeroCard.expenses")} {monthLabel}</span>
                  <span className="hero-home-stat-line tnum">
                    <strong className={spend.length > 12 ? "compact-value" : undefined}>{spend}</strong>
                    {summary && (
                      <>
                        <span aria-hidden="true">·</span>
                        <span>{operationCountLabel(summary.entryCount)}</span>
                      </>
                    )}
                  </span>
                  <ChevronRightIcon size={14} />
                </button>
              </div>
            ) : (
            <div className="hero-stats tnum">
              <button type="button" onClick={onOpenExpenses}
                aria-label={`${t("CarHeroCard.expenses")} ${monthLabel} ${spend}. ${t("CarHeroCard.monthlyExpenses")}.${paceLabel} ${t("CarHeroCard.openAnalytics")}`}>
                <span>{t("CarHeroCard.expenses")} {monthLabel} <Icon name="next" size={14} /></span>
                <strong className={spend.length > 12 ? "compact-value" : undefined}>{spend}</strong>
                {pace && (
                  <small className="hero-pace" data-over={pace.over} aria-hidden="true">
                    <span className="hero-pace-track">
                      <span style={{ width: `${pace.spentPercent}%` }} />
                      <span className="hero-pace-marker" style={{ left: `${pace.todayPercent}%` }} />
                    </span>
                    <span>{t("CarHeroCard.typical")}{pace.norm}</span>
                    <span className="hero-pace-key">{t("CarHeroCard.today")}</span>
                    <span className="hero-norm-breakdown">
                      <span>{t("CarHeroCard.recurring")} {pace.regular}</span>
                      <span>{t("CarHeroCard.reserve")} {pace.reserve}</span>
                      <span>{t("CarHeroCard.oneOff")} {pace.oneOff}</span>
                    </span>
                  </small>
                )}
              </button>
              <button type="button" onClick={onOpenExpenses}>
                {avgLitersPer100Km !== null ? (
                  <>
                    <span>{t("CarHeroCard.fuelConsumption")}</span>
                    <strong>{consumption}<small>{unit}</small></strong>
                    {price && <span>{price}/{volumeUnit()}</span>}
                    {consumptionAnomalyPercent != null ? (
                      <span className="hero-fuel-note" data-anomaly="true">
                        +{Math.round(consumptionAnomalyPercent)}{t("CarHeroCard.vsTypical")}
                      </span>
                    ) : estimatedRangeKm != null ? (
                      <span className="hero-fuel-note">
                        {t("CarHeroCard.range")} {formatOdometerKm(estimatedRangeKm)}
                      </span>
                    ) : null}
                  </>
                ) : price ? (
                  <><span>{volumeFactor === 1 ? t("CarHeroCard.pricePerLiter") : t("CarHeroCard.pricePerGallon")}</span><strong>{price}<small>/{volumeUnit()}</small></strong></>
                ) : (
                  <><span>{t("CarHeroCard.transactions")}</span><strong>{summary?.entryCount ?? (summaryError ? "—" : "…")}</strong></>
                )}
              </button>
            </div>
            )}
            {children}
          </div>
        </>
      )}
      {!home && (
      <div className="hero-hub">
            <div className="hero-health" data-kind={health.kind} data-tone={health.kind === "score" ? health.tone : undefined}>
              {health.kind === "score" && (
                <>
                  <button type="button" className="hero-health-row" aria-expanded={healthExpanded}
                    onClick={() => setHealthExpanded((expanded) => !expanded)}>
                    <span className="hero-health-kicker">
                      {t("CarHeroCard.healthScore")}
                      <span className="hero-health-pill">{healthToneLabels[health.tone]}</span>
                    </span>
                    <span className="hero-readiness-grade" data-grade={grade} role="img" aria-label={t("CarHeroCard.gradeGrade", { grade: grade })}>{grade}</span>
                    <strong className="hero-health-score tnum">{health.score}<span>/100</span></strong>
                    <ChevronRightIcon size={14} />
                  </button>
                  {healthExpanded && (
                    <div className="hero-health-factors">
                      <p className="hero-health-meta tnum">{t("CarHeroCard.serviceTasks")} {health.planned} {t("CarHeroCard.openIssues")} {health.open}</p>
                      {health.factors.length === 0 ? (
                        <p className="hero-health-meta">{t("CarHeroCard.noIssuesInYourRecords")}</p>
                      ) : health.factors.map((factor) => {
                        const isIssue = factor.kind === "issue";
                        const record = isIssue ? factor.issue : factor.item;
                        return (
                          <button
                            key={factor.kind + record.id}
                            type="button"
                            className="hero-health-factor"
                            onClick={() => {
                              if (factor.kind === "issue") onOpenIssue?.(factor.issue);
                              else onOpenMaintenanceItem?.(factor.item);
                            }}
                          >
                            <span>
                              {record.title}
                              <small>{factor.kind === "issue"
                                ? t("CarHeroCard.issueValuePriority", { value: factorSeverityLabels[factor.issue.severity] })
                                : factor.item.status === "overdue" ? t("CarHeroCard.serviceOverdue") : t("CarHeroCard.serviceSoon")}</small>
                            </span>
                            <strong className="tnum">−{factor.points}</strong>
                            <ChevronRightIcon size={12} />
                          </button>
                        );
                      })}
                    </div>
                  )}
                </>
              )}
              {health.kind === "stale_odometer" && (
                <div className="hero-health-prompt">
                  <span>
                    <strong>{t("CarHeroCard.healthScoreUnavailable")}</strong>
                    <small>
                      {t("CarHeroCard.updateTheOdometerTheLastReadingIsOver")}
                      {health.odometerKm !== null ? ` · ${formatOdometerKm(health.odometerKm)}` : ""}
                      {health.ageDays !== null ? t("CarHeroCard.agedaysDAgo", { ageDays: health.ageDays }) : ""}.
                    </small>
                  </span>
                  <button type="button" className="hero-health-action" onClick={openOdometer}>{t("CarHeroCard.updateMileage")}</button>
                </div>
              )}
              {health.kind === "missing_schedule" && (
                <div className="hero-health-prompt">
                  <span>
                    <strong>{t("CarHeroCard.healthScoreUnavailable")}</strong>
                    <small>{t("CarHeroCard.startYourServicePlanByAddingATask")}{health.open > 0 ? t("CarHeroCard.openIssuesOpen", { open: health.open }) : ""}.</small>
                  </span>
                </div>
              )}
              {health.kind === "no_data" && (
                <div className="hero-health-prompt">
                  <span>
                    <strong>{t("CarHeroCard.healthScore")}</strong>
                    <small>{t("CarHeroCard.noServicePlanOrIssueDataYet")}</small>
                  </span>
                </div>
              )}
            </div>
            {nextEvent && (
              <button
                type="button"
                className="hero-next"
                data-event={nextEvent.kind}
                data-status={nextEvent.kind === "maintenance" ? nextEvent.item.status : nextEvent.issue.severity}
                onClick={() => openNextEvent(nextEvent)}
              >
                <span>
                  <small>{nextEventMeta(nextEvent)}</small>
                  <strong>{nextEvent.kind === "issue" ? nextEvent.issue.title : nextEvent.item.title}</strong>
                </span>
                <ChevronRightIcon size={14} />
              </button>
            )}
            <div className="hero-subsystems" role="group" aria-label={t("CarHeroCard.carParts")}>
              {heroModel.subsystems.items.map((item) => (
                <button
                  key={item.zone}
                  type="button"
                  className="hero-subsystem"
                  data-status={item.status}
                  aria-label={`${item.label}: ${subsystemStatusLabels[item.status]}`}
                  onClick={() => openSubsystem(item.zone)}
                >
                  <span className="hero-subsystem-icon"><ZoneSymbol zone={item.zone} /></span>
                  <span className="hero-subsystem-label">{item.label}</span>
                  <span className="hero-subsystem-dot" data-status={item.status} aria-hidden="true" />
                </button>
              ))}
            </div>
            <div className="hero-hub-foot">
              <p className="hero-disclaimer">{heroModel.disclaimer}</p>
              {(onOpenServiceBook || onOpenCheatSheet) && (
                <div className="hero-hub-links">
                  {onOpenServiceBook && (
                    <button type="button" className="hero-passport-link"
                      aria-label={t("CarHeroCard.openVehicleDetails")}
                      onClick={(event) => onOpenServiceBook(event.currentTarget)}>
                      <Icon name="document" size={16} />
                      <span>{t("CarHeroCard.vehicleDetails")}</span>
                      <ChevronRightIcon size={12} />
                    </button>
                  )}
                  {onOpenCheatSheet && (
                    <button type="button" className="hero-passport-link hero-cheat-link"
                      aria-haspopup="dialog" onClick={onOpenCheatSheet}>
                      <Icon name="bookmark" size={16} />
                      <span>{t("CarHeroCard.quickFacts")}</span>
                      <ChevronRightIcon size={12} />
                    </button>
                  )}
                </div>
              )}
            </div>
          </div>
      )}
    </section>
  );
}
