import type { ReactElement } from "react";
import type { ServiceZone } from "@shared/types";

const symbols = {
  engine: (
    <path d="M2 10.5v5m0-2.5h3m4-9h6m-3 0v3M5 10a1 1 0 0 1 1-1h1l2-2h7a1 1 0 0 1 1 1v2.5h2V9h2a1 1 0 0 1 1 1v7a1 1 0 0 1-1 1h-2v-1.5h-2V18a1 1 0 0 1-1 1h-6l-3-3H6a1 1 0 0 1-1-1Z" />
  ),
  transmission: (
    <>
      <path d="M5 7.5V19m7-14v14m7-14v14M5 12h14" />
      <circle cx="5" cy="5" r="2.3" />
      <g fill="currentColor" stroke="none">
        <circle cx="12" cy="5" r="1.75" />
        <circle cx="19" cy="5" r="1.75" />
        <circle cx="5" cy="19" r="1.75" />
        <circle cx="12" cy="19" r="1.75" />
        <circle cx="19" cy="19" r="1.75" />
      </g>
    </>
  ),
  front: (
    <g transform="rotate(32 12 12)">
      <circle cx="12" cy="2.7" r="1.7" />
      <circle cx="12" cy="21.3" r="1.7" />
      <path d="M12 4.4V6m-4 0h8M8 10l8-1.5M8 13.5l8-1.5M8 17l8-1.5M12 16.25v3.35" />
    </g>
  ),
  rear: (
    <>
      <path d="M5 4.5h8M6 8.5 12 7M6 12l6-1.5M5 15.5l8-2M5.5 18.5h8" />
      <circle cx="4" cy="18" r="1.5" />
      <circle cx="17.5" cy="15.5" r="4.5" />
      <circle cx="17.5" cy="15.5" r="1.2" fill="currentColor" stroke="none" />
    </>
  ),
  brakes: (
    <>
      <path d="M11.5 3.5a9 9 0 1 0 9 9M12 2a10 10 0 0 1 10 10h-4.5A5.5 5.5 0 0 0 12 6.5Z" />
      <circle cx="11.5" cy="12.5" r="3" />
      <path d="M6.5 9.5h.01M8 17h.01m7 .5h.01" strokeWidth="2" />
    </>
  ),
  wheels: (
    <>
      <circle cx="12" cy="12" r="9.6" />
      <circle cx="12" cy="12" r="6.2" />
      <path d="M12 5.8V12l-5.9-1.9m2.25 6.95L12 12l3.65 5.05M12 12l5.9-1.9" />
    </>
  ),
  body: (
    <>
      <path d="M4.5 10 6 6a2.5 2.5 0 0 1 2.35-1.6h7.3A2.5 2.5 0 0 1 18 6l1.5 4M2 9l2.5 1h15L22 9M4.5 10 3 12v4a1.5 1.5 0 0 0 1.5 1.5h15A1.5 1.5 0 0 0 21 16v-4l-1.5-2M6 13.3l1.6.4m8.8 0 1.6-.4" />
      <path d="M4 17h3v2a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1Zm13 0h3v2a1 1 0 0 1-1 1h-1a1 1 0 0 1-1-1Z" fill="currentColor" stroke="none" />
      <path d="M10.8 13v1.5m2.4-1.5v1.5" strokeWidth="1.45" />
    </>
  ),
  electrical: (
    <>
      <rect x="2.5" y="6.5" width="19" height="13" rx="2" />
      <path d="M6 4h2.5m7 0H18M6 13h4m-2-2v4m6-2h4" />
    </>
  ),
} satisfies Record<ServiceZone, ReactElement>;

export function ZoneSymbol({ zone }: { zone: ServiceZone }) {
  return (
    <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor"
      strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      {symbols[zone]}
    </svg>
  );
}
