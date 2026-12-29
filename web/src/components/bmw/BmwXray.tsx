import { t } from "../../lib/i18n.ts";
import { useEffect, useEffectEvent, useLayoutEffect, useRef, useState } from "react";
import type { ServiceZone } from "@shared/types";
import { zoneIds, zoneNames, type ZoneViewProps } from "../../lib/service-map.ts";
import { Icon } from "../Icons.tsx";
import { usePinchZoom } from "./usePinchZoom.ts";
import { useHorizontalSwipe } from "../../mobile/useHorizontalSwipe.ts";
import { ZoneSymbol } from "./ZoneSymbol.tsx";
import type { StageEntrySource } from "../../lib/garage-motion.ts";
import { acquireStage, releaseStage, type StageController } from "./stage.ts";
import "./BmwXray.css";

export { prewarmStage } from "./stage.ts";

type Drag = { id: number; x: number; y: number; width: number; height: number; moved: boolean };

const statusText = { none: "", soon: t("BmwXray.serviceDueSoon"), urgent: t("BmwXray.needsAttention") };
const defaultXray = 76;

export type BmwXrayProps = ZoneViewProps & {
  onUnavailable: () => void;
  active?: boolean;
  fromView?: StageEntrySource;
  enterSeq?: number;
};

export function BmwXray({
  selected,
  onSelect,
  stats,
  onUnavailable,
  active = true,
  fromView = null,
  enterSeq = 0,
}: BmwXrayProps) {
  const host = useRef<HTMLDivElement>(null);
  const { resetZoom } = usePinchZoom(host);
  const stageEntry = useRef<{ canvas: HTMLCanvasElement; stage: StageController } | null>(null);
  const drag = useRef<Drag | null>(null);
  const immediateTransparency = useRef(false);
  const lastEnteredSeq = useRef(-1);
  const [amount, setAmount] = useState(selected === "body" ? 0 : defaultXray);
  const unavailable = useEffectEvent(onUnavailable);
  function selectZone(zone: ServiceZone) {
    immediateTransparency.current = false;
    if (zone === "body") setAmount(0);
    else if (amount < 45) setAmount(defaultXray);
    onSelect(zone);
  }

  const handlePointerDown = useEffectEvent((event: PointerEvent) => {
    if (!event.isPrimary) { drag.current = null; return; }
    if (event.button !== 0) return;
    const canvas = event.currentTarget as HTMLCanvasElement;
    canvas.setPointerCapture(event.pointerId);
    drag.current = {
      id: event.pointerId,
      x: event.clientX,
      y: event.clientY,
      width: canvas.clientWidth,
      height: canvas.clientHeight,
      moved: false,
    };
  });

  const handlePointerMove = useEffectEvent((event: PointerEvent) => {
    const pointer = drag.current;
    if (!pointer || event.pointerId !== pointer.id) return;
    const dx = event.clientX - pointer.x;
    const dy = event.clientY - pointer.y;
    if (!pointer.moved && Math.hypot(dx, dy) < 5) return;
    pointer.moved = true;
    pointer.x = event.clientX;
    pointer.y = event.clientY;
    if (!pointer.width || !pointer.height) return;
    stageEntry.current?.stage.rotate(dx * Math.PI * 1.6 / pointer.width, dy * 2 / pointer.height);
  });

  const handlePointerEnd = useEffectEvent((event: PointerEvent) => {
    const pointer = drag.current;
    if (!pointer || pointer.id !== event.pointerId) return;
    drag.current = null;
    if (!pointer.moved && event.type === "pointerup") {
      const zone = stageEntry.current?.stage.pick(event.clientX, event.clientY);
      if (zone) selectZone(zone);
    }
  });

  const handleKeyDown = useEffectEvent((event: KeyboardEvent) => {
    switch (event.key) {
      case "ArrowLeft": stageEntry.current?.stage.rotate(-0.25, 0); break;
      case "ArrowRight": stageEntry.current?.stage.rotate(0.25, 0); break;
      case "ArrowUp": stageEntry.current?.stage.rotate(0, 0.15); break;
      case "ArrowDown": stageEntry.current?.stage.rotate(0, -0.15); break;
      case "Home": resetZoom(); stageEntry.current?.stage.reset(); break;
      default: return;
    }
    event.preventDefault();
    event.stopPropagation();
  });

  const enterStage = useEffectEvent((stage: StageController, source: StageEntrySource) => {
    let nextAmount = amount;
    if (selected === "body" && amount !== 0) {
      nextAmount = 0;
      setAmount(0);
    } else if (selected !== "body" && amount < 45) {
      nextAmount = defaultXray;
      setAmount(defaultXray);
    }
    stage.resume();
    stage.enter(source, selected, nextAmount);
    stage.renderNow();
  });

  useLayoutEffect(() => {
    const container = host.current;
    if (!container) return;
    let entry: { canvas: HTMLCanvasElement; stage: StageController };
    try {
      entry = acquireStage(unavailable);
    } catch {
      unavailable();
      return;
    }
    stageEntry.current = entry;
    container.appendChild(entry.canvas);

    const onDown = (event: PointerEvent) => handlePointerDown(event);
    const onMove = (event: PointerEvent) => handlePointerMove(event);
    const onEnd = (event: PointerEvent) => handlePointerEnd(event);
    const onKey = (event: KeyboardEvent) => handleKeyDown(event);

    entry.canvas.addEventListener("pointerdown", onDown);
    entry.canvas.addEventListener("pointermove", onMove);
    entry.canvas.addEventListener("pointerup", onEnd);
    entry.canvas.addEventListener("pointercancel", onEnd);
    entry.canvas.addEventListener("lostpointercapture", onEnd);
    entry.canvas.addEventListener("keydown", onKey);

    if (active) {
      lastEnteredSeq.current = enterSeq;
      enterStage(entry.stage, fromView);
    } else {
      entry.stage.pause();
    }

    return () => {
      drag.current = null;
      entry.canvas.removeEventListener("pointerdown", onDown);
      entry.canvas.removeEventListener("pointermove", onMove);
      entry.canvas.removeEventListener("pointerup", onEnd);
      entry.canvas.removeEventListener("pointercancel", onEnd);
      entry.canvas.removeEventListener("lostpointercapture", onEnd);
      entry.canvas.removeEventListener("keydown", onKey);
      stageEntry.current = null;
      releaseStage(entry);
    };
  }, []);

  useLayoutEffect(() => {
    const entry = stageEntry.current;
    if (!entry) return;
    if (!active) {
      drag.current = null;
      entry.stage.pause();
      return;
    }
    if (lastEnteredSeq.current !== enterSeq) {
      lastEnteredSeq.current = enterSeq;
      enterStage(entry.stage, fromView);
    } else {
      entry.stage.resume();
    }
  }, [active, enterSeq, fromView]);

  useEffect(() => {
    const entry = stageEntry.current;
    if (!entry || !active) return;
    const immediate = immediateTransparency.current;
    immediateTransparency.current = false;
    entry.stage.update(selected, amount, immediate);
  }, [selected, amount, active]);

  function stepZone(step: number) {
    const next = zoneIds[(zoneIds.indexOf(selected) + step + zoneIds.length) % zoneIds.length];
    if (next) selectZone(next);
  }
  const swipe = useHorizontalSwipe(active, stepZone, true);

  return (
    <div className="bmw-xray">
      <div className="bmw-xray-view">
        <div className="bmw-xray-caption">{t("BmwXray.bmwG30Diagram360")}</div>
        <button type="button" className="bmw-xray-reset" aria-label={t("BmwXray.resetRotation")}
          onClick={() => { resetZoom(); stageEntry.current?.stage.reset(); }}>
          <svg aria-hidden="true" width="20" height="20" viewBox="0 0 24 24" stroke="currentColor"
            strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" fill="none">
            <path d="M4 5v6h6M4.5 10a8 8 0 1 1 1 6" />
          </svg>
        </button>
        <div ref={host} className="bmw-xray-canvas-host" />
      </div>
      <label className="bmw-xray-slider">
        {t("BmwXray.chassis")}
        <input
          type="range"
          aria-label={t("BmwXray.bodyOpacity")}
          min={0}
          max={100}
          value={amount}
          aria-valuetext={`${amount}%`}
          onChange={(e) => {
            immediateTransparency.current = true;
            setAmount(e.currentTarget.valueAsNumber);
          }}
        />
        {t("BmwXray.xRay")}
      </label>
      <div className="bmw-xray-controls" {...swipe}>
        <button type="button" aria-label={t("BmwXray.previousSystem")} onClick={() => stepZone(-1)}>
          <Icon name="previous" size={20} />
        </button>
        <label className="bmw-xray-picker">
          <ZoneSymbol zone={selected} />
          <span aria-hidden="true" data-status={stats[selected].status}>{zoneNames[selected]}</span>
          <Icon name="chevron-down" size={14} />
          <select data-swipeable="" value={selected} aria-label={t("BmwXray.vehicleSystems")}
            onChange={event => selectZone(event.target.value as ServiceZone)}>
            {zoneIds.map(zone => {
              const { count, status } = stats[zone];
              return <option key={zone} value={zone}>
                {t("BmwXray.zoneRecordsCountStatus", { zone: zoneNames[zone], count, status: statusText[status] })}
              </option>;
            })}
          </select>
        </label>
        <button type="button" aria-label={t("BmwXray.nextSystem")} onClick={() => stepZone(1)}>
          <Icon name="next" size={20} />
        </button>
      </div>
    </div>
  );
}
