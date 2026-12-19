import type { ReactElement } from "react";
import type { ExpenseCategory } from "@shared/types";

interface IconProps {
  size?: number;
}

export function PlusIcon({ size = 16 }: IconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
      <path d="M8 2.5v11M2.5 8h11" />
    </svg>
  );
}

export function ChevronRightIcon({ size = 12 }: IconProps) {
  return (
    <svg width={Math.round(size * 0.6)} height={size} viewBox="0 0 7 12" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M1 1l5 5-5 5" />
    </svg>
  );
}

export function PaperclipIcon({ size = 14 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth={1.7} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M14.5 9.2 8.7 15a3.2 3.2 0 0 1-4.5-4.5l6.8-6.8a2.2 2.2 0 0 1 3.1 3.1l-6.4 6.4a1.1 1.1 0 0 1-1.6-1.6l5.7-5.7" />
    </svg>
  );
}

export function SearchIcon({ size = 15 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth={1.7} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <circle cx="9" cy="9" r="5.5" />
      <path d="m13.5 13.5 3.5 3.5" />
    </svg>
  );
}

export function MicIcon({ size = 18 }: IconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth={1.7} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <rect x="7" y="2.5" width="6" height="10" rx="3" />
      <path d="M4.5 9.5a5.5 5.5 0 0 0 11 0M10 15v2.5m-2.5 0h5" />
    </svg>
  );
}

export function StopIcon({ size = 18 }: IconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 20 20" fill="none" aria-hidden="true">
      <rect x="5" y="5" width="10" height="10" rx="2.2" fill="currentColor" />
    </svg>
  );
}

export function DownloadIcon({ size = 15 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth={1.7} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M10 3.5v9m0 0-3.2-3.2M10 12.5l3.2-3.2M4 15.5h12" />
    </svg>
  );
}

export function UploadIcon({ size = 15 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth={1.7} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M10 12.5v-9m0 0L6.8 6.7M10 3.5l3.2 3.2M4 15.5h12" />
    </svg>
  );
}

const accent = "var(--icon-accent, currentColor)";

// A single 24-point grid keeps the compact expense rows and the toolbar in sync.
const categories = {
  fuel: (
    <>
      <path d="M4 20.5V6a3 3 0 0 1 3-3h4.5a3 3 0 0 1 3 3v14.5Z" fill="currentColor" fillOpacity=".08" />
      <path d="M2.5 20.5H16m-1.5-9h1a2 2 0 0 1 2 2v3a1.8 1.8 0 0 0 3.6 0V8.2l-3.3-3.3" />
      <rect x="6.6" y="6" width="5.3" height="4.3" rx="1" fill={accent} stroke="none" />
      <path d="M18.5 5.6v2.1a1 1 0 0 0 1 1h1.4" stroke={accent} strokeWidth="1.4" />
    </>
  ),
  service: (
    <>
      <path d="M16.8 3.1a6 6 0 0 0-7.6 7.6l-5.8 5.8a2.9 2.9 0 0 0 4.1 4.1l5.8-5.8a6 6 0 0 0 7.6-7.6l-4.1 4.1-4.1-4.1 4.1-4.1Z"
        fill={accent} fillOpacity=".14" />
      <path d="m6 18 4-4" stroke={accent} strokeWidth="1.8" />
    </>
  ),
  wash: (
    <>
      <path d="M10 3C8.6 5 3.3 10.6 3.3 14.5a6.7 6.7 0 0 0 13.4 0C16.7 10.6 11.4 5 10 3Z"
        fill={accent} fillOpacity=".16" />
      <path d="M6.7 14.7A3.5 3.5 0 0 0 10 18" />
      <path d="M18.7 2c.4 3 .9 3.7 3.8 4.3-2.9.5-3.4 1.2-3.8 4.3-.5-3.1-1-3.8-3.9-4.3 2.9-.6 3.4-1.3 3.9-4.3Z"
        fill={accent} stroke={accent} strokeWidth=".8" />
    </>
  ),
  parking: (
    <>
      <rect x="3" y="3" width="18" height="18" rx="5.5" fill={accent} fillOpacity=".12" />
      <path d="M9.6 17V7.2h3a3 3 0 0 1 0 6h-3" stroke={accent} strokeWidth="2" />
    </>
  ),
  insurance: (
    <>
      <path d="M12 2.3a22 22 0 0 0 8 3v5.5c0 5-3.2 8.6-8 10.9-4.8-2.3-8-5.9-8-10.9V5.3a22 22 0 0 0 8-3Z"
        fill={accent} fillOpacity=".12" />
      <path d="m8.6 11.6 2.3 2.3 4.7-5" stroke={accent} strokeWidth="2" />
    </>
  ),
  tires: (
    <>
      <circle cx="12" cy="12" r="8.7" fill={accent} fillOpacity=".1" />
      <circle cx="12" cy="12" r="4" />
      <path d="M12 3.3v4.7m0 8v4.7M3.3 12h4.7m8 0h4.7M5.8 5.8l3.3 3.3m5.8 5.8 3.3 3.3m0-12.4-3.3 3.3m-5.8 5.8-3.3 3.3" stroke={accent} strokeWidth="1.4" />
    </>
  ),
  other: (
    <>
      <circle cx="12" cy="12" r="9" fill={accent} fillOpacity=".12" />
      <path d="M7.8 12h.01M12 12h.01m4.2 0h.01" stroke={accent} strokeWidth="2.4" />
    </>
  ),
} satisfies Record<ExpenseCategory, ReactElement>;

const glyphs = {
  ...categories,
  camera: (
    <>
      <path d="M3 9a2.5 2.5 0 0 1 2.5-2.5H8L9.5 4h5L16 6.5h2.5A2.5 2.5 0 0 1 21 9v8a2.5 2.5 0 0 1-2.5 2.5h-13A2.5 2.5 0 0 1 3 17Z" />
      <circle cx="12" cy="13" r="3.6" stroke={accent} fill={accent} fillOpacity=".2" />
    </>
  ),
  sliders: (
    <>
      <path d="M3 7.5h3m5.5 0H21m-18 9h9.5m5.5 0h3" />
      <circle cx="8.75" cy="7.5" r="2.75" fill={accent} fillOpacity=".17" stroke={accent} />
      <circle cx="15.25" cy="16.5" r="2.75" fill={accent} fillOpacity=".17" stroke={accent} />
    </>
  ),
  car: (
    <>
      <path d="m4.2 9.5 1.6-4A2.7 2.7 0 0 1 8.3 4h7.4a2.7 2.7 0 0 1 2.5 1.5l1.6 4" />
      <path d="M2 8.6l2.2.9h15.6l2.2-.9" />
      <path d="M4.2 9.5 3 11.3a3 3 0 0 0-.5 1.7v5.8q0 1 1 1h2q1 0 1-1v-1.3h11v1.3q0 1 1 1h2q1 0 1-1V13a3 3 0 0 0-.5-1.7l-1.2-1.8"
        fill={accent} fillOpacity=".15" />
      <path d="m5.3 12.6.9 1h1.9m10.6-1-.9 1h-1.9" stroke={accent} strokeWidth="1.9" />
      <path d="M10.9 12.4v2m2.2-2v2" strokeWidth="1.3" />
    </>
  ),
  journal: (
    <>
      <path d="M12 6.2Q8.5 3.7 2.5 4.8V19q6-1.2 9.5 1.2Z" fill={accent} fillOpacity=".17" />
      <path d="M12 6.2Q15.5 3.7 21.5 4.8V19q-6-1.2-9.5 1.2" />
      <path d="M15.5 4.8v7.4l1.7-1.5 1.7 1.5V4.6" fill={accent} stroke="none" />
    </>
  ),
  chart: (
    <>
      <rect x="3" y="12" width="4" height="8" rx="1.5" fill="currentColor" fillOpacity=".1" />
      <rect x="10" y="8" width="4" height="12" rx="1.5" fill="currentColor" fillOpacity=".25" />
      <rect x="17" y="4" width="4" height="16" rx="1.5" fill={accent} stroke={accent} />
    </>
  ),
  document: (
    <>
      <path d="M5 5a2 2 0 0 1 2-2h6.5L19 8.5V19a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2ZM13.5 3v5.5H19"
        fill={accent} fillOpacity=".1" />
      <path d="M8.8 12.5h6.4m-6.4 3.8H13" stroke={accent} />
    </>
  ),
  bell: (
    <>
      <path d="M18 9a6 6 0 0 0-12 0c0 5-2 5.5-2 7.5q0 1 1 1h14q1 0 1-1C20 14.5 18 14 18 9Z" fill={accent} fillOpacity=".12" />
      <path d="M10 20.3a2.5 2.5 0 0 0 4 0" stroke={accent} />
    </>
  ),
  receipt: (
    <>
      <path d="M4.5 5.5A2.5 2.5 0 0 1 7 3h10a2.5 2.5 0 0 1 2.5 2.5V21l-3.75-2.2L12 21l-3.75-2.2L4.5 21Z"
        fill="currentColor" fillOpacity=".08" />
      <path d="M8.5 7.5h7m-7 3.6h4" />
      <path d="m13.3 14.1 1.3 1.3 2.6-3" stroke={accent} strokeWidth="1.8" />
    </>
  ),
  bookmark: (
    <>
      <path d="M4 7.5V6a3 3 0 0 1 3-3h7" stroke={accent} />
      <path d="M7.5 8.5A2 2 0 0 1 9.5 6.5h8a2 2 0 0 1 2 2V21l-6-3.7-6 3.7Z" fill={accent} fillOpacity=".17" />
      <path d="M11 10.7h5" stroke={accent} />
    </>
  ),
  route: (
    <>
      <circle cx="5" cy="18.5" r="2.5" fill={accent} fillOpacity=".15" />
      <path d="M7.5 18.5H18a3 3 0 0 0 0-6H6a3 3 0 0 1 0-6h4" />
      <path d="M20.5 5.7c0 2.4-3.5 5.3-3.5 5.3s-3.5-2.9-3.5-5.3a3.5 3.5 0 0 1 7 0Z" fill={accent} fillOpacity=".15" />
      <circle cx="17" cy="5.7" r="1.1" fill={accent} stroke="none" />
    </>
  ),
  gauge: (
    <>
      <path d="M3.3 18.5a9.9 9.9 0 1 1 17.4 0Z" fill={accent} fillOpacity=".1" />
      <path d="M6.8 9.6l.8.8M12 7.5v1.1M5.5 14h1M17.5 14h1" />
      <path d="m12 14.6 4.7-5.3" stroke={accent} />
      <circle cx="12" cy="14.6" r="1.6" fill={accent} stroke="none" />
    </>
  ),
  calendar: (
    <>
      <rect x="3" y="5" width="18" height="16" rx="3" />
      <path d="M7.5 3v4m9-4v4M3 10h18" />
      <path d="M7.5 14h.1m4.4 0h.1m4.4 0h.1m-9.1 3.5h.1m4.4 0h.1" stroke={accent} strokeWidth="2.2" />
    </>
  ),
  check: "M4 12.5l5 5L20 6",
  repeat: "M4 10V8a3 3 0 0 1 3-3h13m-4-4 4 4-4 4M20 14v2a3 3 0 0 1-3 3H4m4 4-4-4 4-4",
  checklist: "M3 6l2 2 4-5m3 3h9M3 14l2 2 4-5m3 3h9M3 21h18",
  conversation: "M5 18c-1.6-1.6-2.5-3.5-2.5-6C2.5 7 6.7 3.5 12 3.5S21.5 7 21.5 12s-4.2 8.5-9.5 8.5c-1.2 0-2.5-.2-3.6-.6L3 21l2-3Zm2.5-6h.25m4.1 0h.3m4.1 0h.25",
  people: "M15 20v-1a6 6 0 0 0-12 0v1M9 10a3.5 3.5 0 1 1 0-7 3.5 3.5 0 0 1 0 7Zm7-6a3.5 3.5 0 0 1 0 7m2 3a5 5 0 0 1 3 5v1",
  waveform: "M3 10v4m4-8v12m5-15v18m5-13v8m4-6v4",
  history: "M3 11a9 9 0 1 1 2 7M3 5v6h6m3-4v6l3 2",
  alert: "M10.3 4a2 2 0 0 1 3.4 0l8.1 14a2 2 0 0 1-1.7 3H3.9a2 2 0 0 1-1.7-3ZM12 9v4m0 4h.01",
  sun: "M16.5 12a4.5 4.5 0 1 1-9 0 4.5 4.5 0 0 1 9 0ZM12 2v2m0 16v2M2 12h2m16 0h2M5 5l1.5 1.5m11 11L19 19M5 19l1.5-1.5m11-11L19 5",
  snow: "M12 2v20M3.34 7l17.32 10M3.34 17 20.66 7M9 4l3 2 3-2M9 20l3-2 3 2M3.5 10.5 7 9l-.5-3.5m11 13L17 15l3.5-1.5M6.5 18.5 7 15l-3.5-1.5m17-3L17 9l.5-3.5",
  moon: "M20.8 13.9A9 9 0 0 1 10.1 3.2 9 9 0 1 0 20.8 13.9Z",
  system: "M4 4h16q2 0 2 2v10q0 2-2 2H4q-2 0-2-2V6q0-2 2-2ZM12 18v3m-4 0h8",
  edit: "m4 15 12-12q1-1 2 0l3 3q1 1 0 2L9 20l-6 1 1-6Zm10-10 5 5",
  qr: "M3 3h7v7H3zM14 3h7v7h-7zM3 14h7v7H3zM14 14h3v3h4m-7 0v4m4 0h3m0-7h.01",
  layers: "m12 3 10 5-10 5L2 8zM2 12l10 5 10-5M2 16l10 5 10-5",
  forward: "M5 12h14m-6-6 6 6-6 6",
  previous: "m15 6-6 6 6 6",
  next: "m9 6 6 6-6 6",
  close: "M6 6l12 12M6 18 18 6",
} as const;

export function Icon({ name, size = 20 }: IconProps & { name: keyof typeof glyphs }) {
  const shape = glyphs[name];
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor"
      strokeWidth="var(--icon-stroke, 1.75)" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      {typeof shape === "string" ? <path d={shape} /> : shape}
    </svg>
  );
}

export function CategoryIcon({ category, size = 16 }: IconProps & { category: ExpenseCategory }) {
  return <Icon name={category} size={size} />;
}

export function CameraIcon({ size = 15 }: IconProps) {
  return <Icon name="camera" size={size} />;
}

export function SlidersIcon({ size = 15 }: IconProps) {
  return <Icon name="sliders" size={size} />;
}

export function CarIcon({ size = 22 }: IconProps) {
  return <Icon name="car" size={size} />;
}

export function OverviewIcon({ size = 18 }: IconProps) {
  return <Icon name="car" size={size} />;
}

export function WrenchIcon({ size = 18 }: IconProps) {
  return <Icon name="service" size={size} />;
}

export function DocumentIcon({ size = 18 }: IconProps) {
  return <Icon name="document" size={size} />;
}

export function BellIcon({ size = 18 }: IconProps) {
  return <Icon name="bell" size={size} />;
}

export function ChartIcon({ size = 18 }: IconProps) {
  return <Icon name="chart" size={size} />;
}

export function BrandMark() {
  return (
    <svg width="40" height="40" viewBox="0 0 512 512" fill="none" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <image href="/icons/icon-192.png" width="512" height="512" />
      {/* Reinforce the thin roofline and check at toolbar sizes. */}
      <path d="m69 246 44-5c45-19 60-31 114-31 55 0 68 17 106 37 53 2 94 11 112 26" stroke="#e2f2ff" strokeWidth="13" />
      <path d="M155 245c-9-5-7-10 0-13 30-17 84-23 120-10l48 28-168-5Z" stroke="#bcd5eb" strokeWidth="7" />
      <path d="m230 314 18 18 36-36" stroke="#9cd8ff" strokeWidth="18" />
    </svg>
  );
}

export function TelegramIcon() {
  return (
    <svg width="21" height="21" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
      <path d="M2 11.2 20.7 4c1.2-.45 2 .3 1.7 1.8l-3.1 14.4c-.2 1.1-1 1.4-2 .7l-5.1-3.8-2.5 2.4c-.3.3-.6.5-1.1.5l.4-5.2 9.6-8.5c.4-.4-.1-.6-.6-.3L6.3 13.5l-4.4-1.3c-.9-.3-.9-.7.1-1Z" />
    </svg>
  );
}
