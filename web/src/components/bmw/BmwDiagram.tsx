import { t } from "../../lib/i18n.ts";
import { usePinchZoom } from "./usePinchZoom.ts";
import { useId, useRef, type CSSProperties } from "react";
import type { ServiceZone } from "@shared/types";
import partsImage from "../../assets/bmw-g30-parts.webp";
import carImage from "../../assets/bmw-g30-top.webp";
import { recordCount, zoneNames, zoneStatus, type ZoneViewProps } from "../../lib/service-map.ts";
import { ZoneSymbol } from "./ZoneSymbol.tsx";
import "./BmwDiagram.css";

type Callout = { zone: ServiceZone; x: number; y: number; line: string; hit: string };

const callouts: readonly Callout[] = [
  { zone: "engine", x: 158, y: 65, line: "M103 51H134Q138 51 141 54L150 62Q153 65 158 65", hit: "M142 23H218V68H142Z" },
  { zone: "front", x: 217, y: 85, line: "M257 51H247Q243 51 240 55L222 81Q220 85 217 85", hit: "M140 68H220V102H140Z" },
  { zone: "brakes", x: 134, y: 91, line: "M103 124H107Q112 124 116 118L127 97Q130 91 134 91", hit: "M131 57H140V102H131ZM131 251H143V292H131ZM217 251H229V292H217ZM220 57H229V102H220Z" },
  { zone: "transmission", x: 190, y: 130, line: "M257 124H222C207 124 205 130 190 130", hit: "M145 102H215V173H145Z" },
  { zone: "body", x: 136, y: 214, line: "M103 223H115C125 223 126 214 136 214", hit: "M117 102H145V173H215V102H243V244H117Z" },
  { zone: "wheels", x: 232, y: 274, line: "M257 223H253Q247 223 245 230L239 268Q238 274 232 274", hit: "M112 54H131V103H112ZM229 54H248V103H229ZM112 246H131V301H112ZM229 246H248V301H229Z" },
  { zone: "rear", x: 143, y: 271, line: "M103 309H115Q120 309 123 304L138 275Q140 271 143 271", hit: "M143 244H217V292H143Z" },
  { zone: "electrical", x: 219, y: 307, line: "M257 309H241C229 309 230 307 219 307", hit: "M135 292H225V338H135Z" },
];

const genericBody = "M180 34C150 34 134 46 128 68L120 112L120 248L128 292C134 314 150 326 180 326C210 326 226 314 232 292L240 248L240 112L232 68C226 46 210 34 180 34Z";

const genericBodyHoles = [
  "M138 66H222L230 104H130Z",
  "M137 112H223V128H137Z",
  "M121 126a8 8 0 1 0 16 0a8 8 0 1 0-16 0",
  "M223 126a8 8 0 1 0 16 0a8 8 0 1 0-16 0",
  "M121 252a8 8 0 1 0 16 0a8 8 0 1 0-16 0",
  "M223 252a8 8 0 1 0 16 0a8 8 0 1 0-16 0",
  "M162 128H198V196H162Z",
  "M146 198H214V242H146Z",
  "M137 250H223V266H137Z",
].join(" ");

const genericCallouts: readonly Callout[] = [
  {
    zone: "engine", x: 150, y: 82,
    line: "M103 58H118Q124 58 128 66L142 80Q145 82 150 82",
    hit: "M138 66H222L230 104H130Z",
  },
  {
    zone: "front", x: 210, y: 120,
    line: "M257 108H246Q240 108 235 112L214 118Q210 120 210 120",
    hit: "M137 112H223V128H137Z",
  },
  {
    zone: "brakes", x: 126, y: 124,
    line: "M103 146H113Q120 146 122 138L126 124",
    hit: "M121 126a8 8 0 1 0 16 0a8 8 0 1 0-16 0M223 126a8 8 0 1 0 16 0a8 8 0 1 0-16 0M121 252a8 8 0 1 0 16 0a8 8 0 1 0-16 0M223 252a8 8 0 1 0 16 0a8 8 0 1 0-16 0",
  },
  {
    zone: "transmission", x: 186, y: 162,
    line: "M257 150H224Q210 150 200 158L186 162",
    hit: "M162 128H198V196H162Z",
  },
  {
    zone: "body", x: 126, y: 218,
    line: "M103 218H112Q120 218 126 218",
    hit: `${genericBody} ${genericBodyHoles}`,
  },
  {
    zone: "wheels", x: 248, y: 256,
    line: "M257 238H252Q248 238 248 244V256",
    hit: "M104 102H120V148H104ZM240 102H256V148H240ZM104 230H120V276H104ZM240 230H256V276H240Z",
  },
  {
    zone: "rear", x: 150, y: 258,
    line: "M103 282H116Q126 282 132 272L148 260Q150 258 150 258",
    hit: "M137 250H223V266H137Z",
  },
  {
    zone: "electrical", x: 200, y: 226,
    line: "M257 244H230Q220 244 214 236L203 228Q200 226 200 226",
    hit: "M146 198H214V242H146Z",
  },
];

const cutaways = {
  engine:       { left: 0,   top: 0,   height: 95,  y: 18 },
  transmission: { left: 0,   top: 96,  height: 74,  y: 100 },
  front:        { left: 0,   top: 171, height: 52,  y: 56 },
  rear:         { left: 0,   top: 224, height: 52,  y: 249 },
  brakes:       { left: 138, top: 0,   height: 324, y: 18 },
  wheels:       { left: 276, top: 0,   height: 324, y: 18 },
  electrical:   { left: 0,   top: 278, height: 44,  y: 286 },
} satisfies Record<Exclude<ServiceZone, "body">, { left: number; top: number; height: number; y: number }>;

function GenericHighlight({ zone }: { zone: ServiceZone }) {
  const fill = { fill: "var(--ink-1)", fillOpacity: ".16", stroke: "var(--ink-1)", strokeWidth: "1.8" } as const;
  switch (zone) {
    case "body":
      return <path {...fill} d={genericBody} />;
    case "engine":
      return <path {...fill} d="M138 66H222L230 104H130Z" />;
    case "transmission":
      return <rect {...fill} x="162" y="128" width="36" height="68" rx="10" />;
    case "front":
      return <path d="M137 120H223" fill="none" stroke="var(--ink-1)" strokeWidth="5" strokeLinecap="round" />;
    case "rear":
      return <path d="M137 258H223" fill="none" stroke="var(--ink-1)" strokeWidth="5" strokeLinecap="round" />;
    case "brakes":
      return (
        <g {...fill}>
          <circle cx="129" cy="126" r="8" />
          <circle cx="231" cy="126" r="8" />
          <circle cx="129" cy="252" r="8" />
          <circle cx="231" cy="252" r="8" />
        </g>
      );
    case "wheels":
      return (
        <g {...fill}>
          <rect x="104" y="102" width="16" height="46" rx="6" />
          <rect x="240" y="102" width="16" height="46" rx="6" />
          <rect x="104" y="230" width="16" height="46" rx="6" />
          <rect x="240" y="230" width="16" height="46" rx="6" />
        </g>
      );
    case "electrical":
      return <rect {...fill} x="146" y="198" width="68" height="44" rx="8" />;
  }
}

function Highlight({ zone, generic = false }: { zone: ServiceZone; generic?: boolean }) {
  if (generic) return <GenericHighlight zone={zone} />;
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

function GenericCar() {
  const stroke = "var(--line-strong)";
  const detail = "var(--ink-3)";
  return (
    <svg className="bmw-car generic-car" viewBox="0 0 360 360" aria-hidden="true">
      <path d={genericBody} fill="var(--surface-2)" stroke={stroke} strokeWidth="2" />
      <path d="M136 108Q180 92 224 108L218 130H142Z" fill="none" stroke={detail} strokeWidth="1.5" />
      <path d="M142 226H218L224 248Q180 262 136 248Z" fill="none" stroke={detail} strokeWidth="1.5" />
      <rect x="140" y="104" width="80" height="132" rx="18" fill="none" stroke={detail} strokeWidth="1.3" />
      <path d="M150 66H210" stroke={detail} strokeWidth="1.4" strokeLinecap="round" />
      <g fill={detail} opacity=".45">
        <rect x="104" y="102" width="16" height="46" rx="6" />
        <rect x="240" y="102" width="16" height="46" rx="6" />
        <rect x="104" y="230" width="16" height="46" rx="6" />
        <rect x="240" y="230" width="16" height="46" rx="6" />
      </g>
    </svg>
  );
}

export type BmwDiagramProps = ZoneViewProps & { variant?: "bmw" | "generic" };

export function BmwDiagram({ selected, onSelect, stats, variant = "bmw" }: BmwDiagramProps) {
  const id = useId();
  const stage = useRef<HTMLDivElement>(null);
  const { zoomed, resetZoom } = usePinchZoom(stage);
  const generic = variant === "generic";
  const activeCallouts = generic ? genericCallouts : callouts;
  return (
    <div className="bmw-diagram" data-variant={variant} role="group"
      aria-label={generic ? t("BmwDiagram.vehicleSystemsMap") : t("BmwDiagram.bmwSystemsMap")}>
      <div className="bmw-diagram-stage" ref={stage}>
        {generic ? <GenericCar /> : <img className="bmw-car" src={carImage} alt="" draggable={false} />}
        <svg className="bmw-overhead" viewBox="0 0 360 360" fill="none" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          {activeCallouts.map(({ zone, x, y, line, hit }) => (
            <g key={zone} className="bmw-target" onClick={() => onSelect(zone)}>
              {zone === selected && (
                <g className="bmw-active" pointerEvents="none">
                  <Highlight zone={zone} generic={generic} />
                  <path d={line} className="bmw-leader" />
                  <circle cx={x} cy={y} r="11" fill="currentColor" opacity=".24" />
                  <circle cx={x} cy={y} r="5" fill="currentColor" stroke="var(--on-accent)" strokeWidth="2.2" />
                </g>
              )}
              <path d={hit} fill="transparent" fillRule="evenodd" />
            </g>
          ))}
        </svg>
        {activeCallouts.map(({ zone }, index) => {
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
              <span className="bmw-symbol relative flex">
                <ZoneSymbol zone={zone} />
                {status !== "none" && (
                  <svg viewBox="0 0 16 16" width="16" height="16" data-status={status} aria-hidden="true">
                    <circle cx="8" cy="8" r={status === "issue" ? 4 : 8} fill="currentColor" />
                    {status !== "issue" && <path d={status === "urgent" ? "M8 4.4V8.6M8 11.4V11.5" : "M8 4V8L11 10"}
                      stroke="var(--on-accent)" strokeWidth="1.8" strokeLinecap="round" fill="none" />}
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
