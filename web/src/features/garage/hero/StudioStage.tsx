import { useEffect, useId, useLayoutEffect, useRef, useState, type MouseEvent, type ReactNode, type RefObject } from "react";
import type { StudioLight } from "@shared/types";
import studioCar from "/bmw-g30-studio.webp?url";
import { sampleStudioDrive, studioDrive } from "../../../lib/garage-motion.ts";
import { t } from "../../../lib/i18n.ts";
import { prefersReducedMotion } from "../../../lib/motion.ts";
import { useTabFilter } from "../../../lib/tab-memory.ts";
import { Icon } from "../../../components/Icons.tsx";

// Both lighting layers share the supplied shot's coordinates and move with it.
export function StudioFloor() {
  const floor = useId();
  return (
    <svg aria-hidden="true" className="studio-floor" viewBox="0 0 1220 555">
      <defs>
        <radialGradient id={floor}>
          <stop stopColor="var(--ink-3)" stopOpacity=".4" />
          <stop offset=".6" stopColor="var(--ink-3)" stopOpacity=".19" />
          <stop offset="1" stopColor="var(--ink-3)" stopOpacity="0" />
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
          <stop stopColor="var(--n-0)" stopOpacity=".95" />
          <stop offset=".3" stopColor="var(--n-0)" stopOpacity=".62" />
          <stop offset=".62" stopColor="var(--n-0)" stopOpacity=".22" />
          <stop offset="1" stopColor="var(--n-0)" stopOpacity="0" />
        </radialGradient>
        {customLights && (
          <>
            <radialGradient id={halo}>
              <stop stopColor="var(--n-0)" stopOpacity=".92" />
              <stop offset=".42" stopColor="var(--n-0)" stopOpacity=".66" />
              <stop offset="1" stopColor="var(--n-0)" stopOpacity="0" />
            </radialGradient>
            <radialGradient id={flare}>
              <stop stopColor="var(--n-0)" stopOpacity=".68" />
              <stop offset=".5" stopColor="var(--n-0)" stopOpacity=".24" />
              <stop offset="1" stopColor="var(--n-0)" stopOpacity="0" />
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
          <g fill="var(--n-0)">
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
          <g stroke="var(--n-0)" strokeWidth="7">
            <path d="M66 268 91 279M65 293Q65 309 89 309M336 285 524 266" />
            <path d="M352 308Q358 321 392 314L409 310 419 292M431 305Q438 317 478 308L490 302 502 283" />
          </g>
          <g fill="var(--n-0)">
            <ellipse cx="76" cy="291" rx="8" ry="9" />
            <ellipse cx="391" cy="294" rx="12" ry="9" />
            <ellipse cx="469" cy="288" rx="14" ry="10" />
          </g>
        </>
      )}
    </svg>
  );
}

export type DriveProgress = { elapsed: number; lift: number };

export const studioPins = [
  { id: "service", label: t("CarHeroCard.serviceAndIssues") },
  { id: "odometer", label: t("CarHeroCard.carMileage") },
] as const;
export type StudioPin = (typeof studioPins)[number]["id"];

export function StudioCar({ onOpen, label, custom, lights, driveProgress, hotspots, swipeCompleted }: {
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
