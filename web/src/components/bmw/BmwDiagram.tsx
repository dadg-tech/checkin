import { t } from "../../lib/i18n.ts";
import { usePinchZoom } from "./usePinchZoom.ts";
import { useId, useRef, type CSSProperties } from "react";
import type { ServiceZone } from "@shared/types";
import partsImage from "../../assets/bmw-g30-parts.webp";
import carImage from "../../assets/bmw-g30-top.webp";
import { recordCount, zoneNames, zoneStatus, type ZoneViewProps } from "../../lib/service-map.ts";
import { ZoneSymbol } from "./ZoneSymbol.tsx";
import "./BmwDiagram.css";

const callouts = [
  { zone: "engine", x: 158, y: 65, line: "M103 51H134Q138 51 141 54L150 62Q153 65 158 65", hit: "M142 23H218V68H142Z" },
  { zone: "front", x: 217, y: 85, line: "M257 51H247Q243 51 240 55L222 81Q220 85 217 85", hit: "M140 68H220V102H140Z" },
  { zone: "brakes", x: 134, y: 91, line: "M103 124H107Q112 124 116 118L127 97Q130 91 134 91", hit: "M131 57H140V102H131ZM131 251H143V292H131ZM217 251H229V292H217ZM220 57H229V102H220Z" },
  { zone: "transmission", x: 190, y: 130, line: "M257 124H222C207 124 205 130 190 130", hit: "M145 102H215V173H145Z" },
  { zone: "body", x: 136, y: 214, line: "M103 223H115C125 223 126 214 136 214", hit: "M117 102H145V173H215V102H243V244H117Z" },
  { zone: "wheels", x: 232, y: 274, line: "M257 223H253Q247 223 245 230L239 268Q238 274 232 274", hit: "M112 54H131V103H112ZM229 54H248V103H229ZM112 246H131V301H112ZM229 246H248V301H229Z" },
  { zone: "rear", x: 143, y: 271, line: "M103 309H115Q120 309 123 304L138 275Q140 271 143 271", hit: "M143 244H217V292H143Z" },
  { zone: "electrical", x: 219, y: 307, line: "M257 309H241C229 309 230 307 219 307", hit: "M135 292H225V338H135Z" },
] as const;

const cutaways = {
  engine:       { left: 0,   top: 0,   height: 95,  y: 18 },
  transmission: { left: 0,   top: 96,  height: 74,  y: 100 },
  front:        { left: 0,   top: 171, height: 52,  y: 56 },
  rear:         { left: 0,   top: 224, height: 52,  y: 249 },
  brakes:       { left: 138, top: 0,   height: 324, y: 18 },
  wheels:       { left: 276, top: 0,   height: 324, y: 18 },
  electrical:   { left: 0,   top: 278, height: 44,  y: 286 },
} satisfies Record<Exclude<ServiceZone, "body">, { left: number; top: number; height: number; y: number }>;

function Highlight({ zone }: { zone: ServiceZone }) {
  if (zone === "body") {
    return (
      <path stroke="var(--ink-1)" strokeWidth="1.8" fill="var(--ink-1)" fillOpacity=".1"
        d="M180 20Q153 20 135 35Q117 46 119 82L120 178L118 261Q118 298 128 326Q133 341 180 341Q227 341 232 326Q242 298 242 261L240 178L241 82Q243 46 225 35Q207 20 180 20Z" />
    );
  }
  const { left, top, height, y } = cutaways[zone];
  return (
    <svg x="111" y={y} width="138" height={height} viewBox={`${left} ${top} 138 ${height}`} overflow="hidden">
      <image href={partsImage} width="414" height="324" />
    </svg>
  );
}

export function BmwDiagram({ selected, onSelect, stats }: ZoneViewProps) {
  const id = useId();
  const stage = useRef<HTMLDivElement>(null);
  const { zoomed, resetZoom } = usePinchZoom(stage);
  return (
    <div className="bmw-diagram" role="group" aria-label={t("BmwDiagram.bmwSystemsMap")}>
      <div className="bmw-diagram-stage" ref={stage}>
        <img className="bmw-car" src={carImage} alt="" draggable={false} />
        <svg className="bmw-overhead" viewBox="0 0 360 360" fill="none" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          {callouts.map(({ zone, x, y, line, hit }) => (
            <g key={zone} className="bmw-target" onClick={() => onSelect(zone)}>
              {zone === selected && (
                <g className="bmw-active" pointerEvents="none">
                  <Highlight zone={zone} />
                  <path d={line} className="bmw-leader" />
                  <circle cx={x} cy={y} r="11" fill="currentColor" opacity=".24" />
                  <circle cx={x} cy={y} r="5" fill="currentColor" stroke="var(--on-accent)" strokeWidth="2.2" />
                </g>
              )}
              <path d={hit} fill="transparent" />
            </g>
          ))}
        </svg>
        {callouts.map(({ zone }, index) => {
          const { status, count } = stats[zone];
          return (
            <button
              type="button"
              key={zone}
              className="bmw-callout"
              data-status={status}
              data-side={index % 2 === 0 ? "left" : "right"}
              style={{ "--callout-row": Math.floor(index / 2) } as CSSProperties}
              aria-pressed={zone === selected}
              aria-label={zoneNames[zone]}
              aria-describedby={`${id}-${zone}`}
              onClick={() => onSelect(zone)}
            >
              <span className="bmw-symbol">
                <ZoneSymbol zone={zone} />
                {status !== "none" && (
                  <svg viewBox="0 0 16 16" width="16" height="16" data-status={status} aria-hidden="true">
                    <circle cx="8" cy="8" r="8" fill="currentColor" />
                    <path d={status === "urgent" ? "M8 4.4V8.6M8 11.4V11.5" : "M8 4V8L11 10"}
                      stroke="var(--on-accent)" strokeWidth="1.8" strokeLinecap="round" fill="none" />
                  </svg>
                )}
              </span>
              <span className="bmw-label">{zoneNames[zone]}</span>
              <span id={`${id}-${zone}`} className={count ? "bmw-count" : "sr-only"}>
                {recordCount(count)}
                {status !== "none" && <span className="sr-only">, {zoneStatus[status]}</span>}
              </span>
            </button>
          );
        })}
      </div>
      {zoomed && <button className="bmw-zoom-reset" type="button" aria-label={t("BmwDiagram.resetZoom")} onClick={resetZoom}>1×</button>}
    </div>
  );
}
