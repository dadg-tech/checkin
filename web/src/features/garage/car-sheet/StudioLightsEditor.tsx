import { locale, t } from "../../../lib/i18n.ts";
import { useEffect, useId, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type PointerEvent as ReactPointerEvent } from "react";
import type { StudioLight } from "@shared/types";
import {
  clampStudioPoint,
  STARTER_STUDIO_LIGHTS,
  STUDIO_STAGE_HEIGHT,
  STUDIO_STAGE_WIDTH,
  studioPointFromClient,
} from "../../../lib/studio-lights.ts";
import { StudioFloor, StudioLights } from "../CarHeroCard.tsx";

const percent = new Intl.NumberFormat(locale, { style: "percent", maximumFractionDigits: 1 });

interface StudioLightsEditorProps {
  src: string;
  alt: string;
  lights: StudioLight[];
  onChange: (lights: StudioLight[]) => void;
}

export function StudioLightsEditor({ src, alt, lights, onChange }: StudioLightsEditorProps) {
  const [lit, setLit] = useState(true);
  const [active, setActive] = useState<number>();
  const selected = active === undefined ? undefined : lights[active];
  const hintId = useId();
  const tap = useRef<{ id: number; x: number; y: number } | null>(null);
  const stageRef = useRef<HTMLDivElement>(null);
  const dragRef = useRef<{ pointerId: number; index: number; offsetX: number; offsetY: number; rect: DOMRect } | null>(null);
  const lightsRef = useRef(lights);
  lightsRef.current = lights;
  const onChangeRef = useRef(onChange);
  onChangeRef.current = onChange;
  const rafRef = useRef(0);
  const pendingMoveRef = useRef<{ index: number; point: Pick<StudioLight, "x" | "y"> } | null>(null);

  useEffect(() => () => {
    if (rafRef.current) cancelAnimationFrame(rafRef.current);
  }, []);

  function moveLight(index: number, point: Pick<StudioLight, "x" | "y">) {
    const next = lightsRef.current.map((light, i) => (i === index ? { ...light, ...point } : light));
    lightsRef.current = next;
    onChangeRef.current(next);
  }

  function flushPendingMove() {
    if (rafRef.current) {
      cancelAnimationFrame(rafRef.current);
      rafRef.current = 0;
    }
    const pending = pendingMoveRef.current;
    if (!pending) return;
    pendingMoveRef.current = null;
    moveLight(pending.index, pending.point);
  }

  function handlePointerDown(event: ReactPointerEvent<HTMLButtonElement>, index: number) {
    if (event.pointerType === "mouse" && event.button !== 0) return;
    const light = lights[index];
    const rect = stageRef.current?.getBoundingClientRect();
    if (!light || !rect || rect.width <= 0 || rect.height <= 0) return;
    event.preventDefault();
    event.stopPropagation();
    setActive(index);
    event.currentTarget.setPointerCapture(event.pointerId);
    const pointerPoint = studioPointFromClient(event.clientX, event.clientY, rect);
    dragRef.current = {
      pointerId: event.pointerId,
      index,
      offsetX: light.x - pointerPoint.x,
      offsetY: light.y - pointerPoint.y,
      rect,
    };
  }

  function handlePointerMove(event: ReactPointerEvent<HTMLButtonElement>) {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    event.preventDefault();
    event.stopPropagation();
    const pointerPoint = studioPointFromClient(event.clientX, event.clientY, drag.rect);
    pendingMoveRef.current = {
      index: drag.index,
      point: clampStudioPoint(pointerPoint.x + drag.offsetX, pointerPoint.y + drag.offsetY),
    };
    if (!rafRef.current) {
      rafRef.current = requestAnimationFrame(() => {
        rafRef.current = 0;
        flushPendingMove();
      });
    }
  }

  function handlePointerEnd(event: ReactPointerEvent<HTMLButtonElement>) {
    if (dragRef.current?.pointerId !== event.pointerId) return;
    event.stopPropagation();
    flushPendingMove();
    dragRef.current = null;
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
  }

  function handleKeyDown(event: ReactKeyboardEvent<HTMLButtonElement>, index: number) {
    const step = event.shiftKey ? 16 : 4;
    const deltas: Record<string, { dx: number; dy: number }> = {
      ArrowLeft: { dx: -step, dy: 0 },
      ArrowRight: { dx: step, dy: 0 },
      ArrowUp: { dx: 0, dy: -step },
      ArrowDown: { dx: 0, dy: step },
    };
    const delta = deltas[event.key];
    if (!delta) return;
    event.preventDefault();
    const light = lights[index];
    if (!light) return;
    setActive(index);
    moveLight(index, clampStudioPoint(light.x + delta.dx, light.y + delta.dy));
  }

  function placeSelected(event: ReactPointerEvent<HTMLDivElement>) {
    const start = tap.current;
    tap.current = null;
    if (active === undefined || !start || event.pointerId !== start.id ||
        Math.hypot(event.clientX - start.x, event.clientY - start.y) > 6) return;
    moveLight(active, studioPointFromClient(event.clientX, event.clientY, event.currentTarget.getBoundingClientRect()));
  }

  function toggleStarterLights() {
    setActive(undefined);
    if (lights.length > 0) {
      onChange([]);
      return;
    }
    onChange(STARTER_STUDIO_LIGHTS.map((light) => ({ ...light })));
    setLit(true);
  }

  return (
    <div className="studio-lights-editor grid gap-2 min-w-0">
      <div className="hero-studio studio-lights-preview" data-lit={lit}>
        <div ref={stageRef} className="hero-stage studio-lights-stage" data-placing={!!selected || undefined}
          onPointerDown={event => {
            tap.current = selected && event.isPrimary && event.button === 0
              ? { id: event.pointerId, x: event.clientX, y: event.clientY } : null;
          }}
          onPointerCancel={() => { tap.current = null; }} onPointerUp={placeSelected}>
          <span className="studio-frame">
            <StudioFloor />
            <img
              className="car-hero-img"
              width={STUDIO_STAGE_WIDTH}
              height={STUDIO_STAGE_HEIGHT}
              draggable={false}
              alt={alt}
              src={src}
              style={{ objectFit: "contain" }}
            />
            {lit && lights.length > 0 && <StudioLights lights={lights} />}
          </span>
          {lights.length > 0 && (
            <div className="studio-lights-handles absolute pointer-events-none">
              {lights.map((light, index) => (
                <button
                  key={index}
                  type="button"
                  className="studio-light-handle absolute grid place-items-center"
                  style={{
                    left: `${(light.x / STUDIO_STAGE_WIDTH) * 100}%`,
                    top: `${(light.y / STUDIO_STAGE_HEIGHT) * 100}%`,
                  }}
                  aria-label={t("StudioLightsEditor.headlightValue", { value: index + 1 })}
                  aria-pressed={index === active}
                  aria-describedby={hintId}
                  onClick={() => setActive(index)}
                  onPointerDown={(event) => handlePointerDown(event, index)}
                  onPointerMove={handlePointerMove}
                  onPointerUp={handlePointerEnd}
                  onPointerCancel={handlePointerEnd}
                  onLostPointerCapture={handlePointerEnd}
                  onKeyDown={(event) => handleKeyDown(event, index)}
                />
              ))}
            </div>
          )}
        </div>
      </div>
      <div className="studio-lights-toolbar flex items-center flex-wrap gap-2 min-w-0">
        {lights.length > 0 && <div className="studio-lights-hint grid gap-1 min-w-0 wrap-anywhere">
          <span id={hintId}>{t("StudioLightsEditor.dragTheDotsOntoTheHeadlights")}</span>
          <output>{selected && active !== undefined && t("StudioLightsEditor.position", {
            number: active + 1, x: percent.format(selected.x / STUDIO_STAGE_WIDTH), y: percent.format(selected.y / STUDIO_STAGE_HEIGHT),
          })}</output>
        </div>}
        <div className="studio-lights-actions flex flex-wrap gap-2">
          <button
            type="button"
            className="studio-lights-toggle"
            aria-pressed={lit}
            disabled={lights.length === 0}
            onClick={() => setLit((value) => !value)}
          >
            {lit ? t("StudioLightsEditor.lightsOn") : t("StudioLightsEditor.lightsOff")}
          </button>
          <button type="button" className="studio-lights-preset" onClick={toggleStarterLights}>
            {lights.length > 0 ? t("StudioLightsEditor.removeHeadlights") : t("StudioLightsEditor.addHeadlights")}
          </button>
        </div>
      </div>
    </div>
  );
}
