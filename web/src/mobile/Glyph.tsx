import type { ReactNode } from "react";

const paths: Record<string, ReactNode> = {
  "car": <><path d="M4.5 16.5v-3.8l1.8-4A2 2 0 0 1 8.1 7.5h7.8a2 2 0 0 1 1.8 1.2l1.8 4v3.8"/><path d="M4.5 12.7h15"/><circle cx="7.6" cy="16.6" r="1.5"/><circle cx="16.4" cy="16.6" r="1.5"/></>,
  "wrench": <><path d="M14.2 6.8a3.6 3.6 0 0 0-4.6 4.6L4.5 16.5a1.8 1.8 0 0 0 2.6 2.6l5.1-5.1a3.6 3.6 0 0 0 4.6-4.6l-2.2 2.2-2.1-.5-.5-2.1 2.2-2.2Z"/></>,
  "chart": <><path d="M5 19v-5M12 19V5M19 19v-8"/></>,
  "fuel": <><path d="M5 20V6.5A1.5 1.5 0 0 1 6.5 5h5A1.5 1.5 0 0 1 13 6.5V20"/><path d="M4 20h10M6 9.2h6.5"/><path d="M13 10.5h1.6a1.4 1.4 0 0 1 1.4 1.4v4.3a1.6 1.6 0 0 0 3.2 0V8.5L16.5 6"/></>,
  "receipt": <><path d="M7 3.5h10a1 1 0 0 1 1 1v15l-2-1.3-2 1.3-2-1.3-2 1.3-2-1.3-2 1.3v-15a1 1 0 0 1 1-1Z"/><path d="M9 8h6M9 11.5h6M9 15h3.5"/></>,
  "parking": <><rect x="4" y="4" width="16" height="16" rx="4.5"/><path d="M10 16.5v-9h3a2.7 2.7 0 0 1 0 5.4h-3"/></>,
  "drop": <><path d="M12 3.5s5.8 6.1 5.8 10.3a5.8 5.8 0 0 1-11.6 0C5.8 9.6 12 3.5 12 3.5Z"/></>,
  "gauge": <><path d="M4.5 17.5a8.5 8.5 0 1 1 15 0"/><path d="M12 14l3.4-4.8"/><circle cx="12" cy="14.2" r="1.2" fill="currentColor" stroke="none"/></>,
  "plus": <><path d="M12 5v14M5 12h14"/></>,
  "xmark": <><path d="M6.5 6.5l11 11M17.5 6.5l-11 11"/></>,
  "chevron-right": <><path d="M9.5 6l6 6-6 6"/></>,
  "chevron-left": <><path d="M14.5 6l-6 6 6 6"/></>,
  "bell": <><path d="M18 9a6 6 0 0 0-12 0c0 5-2 6.5-2 6.5h16S18 14 18 9Z"/><path d="M10 19a2.2 2.2 0 0 0 4 0"/></>,
  "person": <><circle cx="12" cy="8.5" r="3.5"/><path d="M5 20c.8-3.4 3.5-5.2 7-5.2s6.2 1.8 7 5.2"/></>,
  "search": <><circle cx="11" cy="11" r="6.2"/><path d="m15.6 15.6 4 4"/></>,
  "calendar": <><rect x="4" y="5.5" width="16" height="15" rx="3"/><path d="M8 3.5v3.5M16 3.5v3.5M4 10.5h16"/></>,
  "users": <><circle cx="9" cy="8.5" r="3"/><path d="M3.5 19c.5-3 2.7-4.6 5.5-4.6s5 1.6 5.5 4.6"/><path d="M15.5 6a2.7 2.7 0 0 1 0 5.2M17 19c-.2-1.7-.8-3-1.8-3.9 2.6-.2 4.6 1.3 5.2 3.9"/></>,
  "link": <><path d="M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1.2 1.2"/><path d="M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1.2-1.2"/></>,
  "mail": <><rect x="3.5" y="5.5" width="17" height="13" rx="3"/><path d="m4.5 7.5 7.5 6 7.5-6"/></>,
  "moon": <><path d="M20 14.5A8.5 8.5 0 0 1 9.5 4 8.5 8.5 0 1 0 20 14.5Z"/></>,
  "sun": <><circle cx="12" cy="12" r="4"/><path d="M12 3.5v2M12 18.5v2M3.5 12h2M18.5 12h2M6 6l1.4 1.4M16.6 16.6 18 18M18 6l-1.4 1.4M7.4 16.6 6 18"/></>,
  "globe": <><circle cx="12" cy="12" r="8.5"/><path d="M3.5 12h17M12 3.5c2.4 2.3 3.6 5.1 3.6 8.5s-1.2 6.2-3.6 8.5c-2.4-2.3-3.6-5.1-3.6-8.5S9.6 5.8 12 3.5Z"/></>,
  "export": <><path d="M12 4v11m0 0 4-4m-4 4-4-4M5 19.5h14"/></>,
  "doc": <><path d="M7 3.5h6.5L18.5 8v11a1.5 1.5 0 0 1-1.5 1.5H7A1.5 1.5 0 0 1 5.5 19V5A1.5 1.5 0 0 1 7 3.5Z"/><path d="M13 3.5V8h5M8.5 12.5h7M8.5 16h5"/></>,
  "shield": <><path d="M12 21s7-3.2 7-9.2V5.6L12 3 5 5.6v6.2C5 17.8 12 21 12 21Z"/><path d="m9 11.7 2.1 2.1 3.9-4.1"/></>,
  "sparkles": <><path d="M12 3.5l1.6 4.4 4.4 1.6-4.4 1.6L12 15.5l-1.6-4.4L6 9.5l4.4-1.6L12 3.5Z"/><path d="M18.5 15l.7 1.8 1.8.7-1.8.7-.7 1.8-.7-1.8-1.8-.7 1.8-.7.7-1.8Z"/></>,
  "map": <><path d="M9 4.5 3.5 6.5v13L9 17.5l6 2 5.5-2v-13l-5.5 2-6-2Z"/><path d="M9 4.5v13M15 6.5v13"/></>,
  "compose": <><path d="M12 5H5.5A2.5 2.5 0 0 0 3 7.5v11A2.5 2.5 0 0 0 5.5 21h11a2.5 2.5 0 0 0 2.5-2.5V12"/><path d="m9 12.8 9.3-9.3a1.7 1.7 0 0 1 2.4 0l.4.4a1.7 1.7 0 0 1 0 2.4l-9.3 9.3-3.8 1Z M17 5l2.8 2.8"/></>,
  "camera": <><path d="M4.5 7h3l1.7-2.5h5.6L16.5 7h3A2.5 2.5 0 0 1 22 9.5V17a2.5 2.5 0 0 1-2.5 2.5h-15A2.5 2.5 0 0 1 2 17V9.5A2.5 2.5 0 0 1 4.5 7Z"/><circle cx="12" cy="13" r="4"/></>,
  "clip": <><path d="M20 11 11.5 19.5a5.3 5.3 0 0 1-7.5-7.5l9-9a3.6 3.6 0 0 1 5.1 5.1l-9 9a1.9 1.9 0 0 1-2.7-2.7l8.3-8.3"/></>,
  "mic": <><rect x="9" y="3.5" width="6" height="10.5" rx="3"/><path d="M5.5 11.5a6.5 6.5 0 0 0 13 0M12 18v2.5"/></>,
  "send": <><path d="M12 19V5m0 0-5.5 5.5M12 5l5.5 5.5"/></>,
  "check": <><path d="m5 12.5 4.5 4.5L19 7.5"/></>,
  "alert": <><path d="M12 4.5 3.5 19h17L12 4.5Z"/><path d="M12 10v4M12 16.5v.2"/></>,
  "clock": <><circle cx="12" cy="12" r="8.5"/><path d="M12 7.5V12l3 2"/></>,
  "tag": <><path d="M11 4H5a1 1 0 0 0-1 1v6l9 9 7-7-9-9Z"/><circle cx="7.8" cy="7.8" r="1"/></>,
  "box": <><path d="M12 3.5 4 7.5v9l8 4 8-4v-9l-8-4Z"/><path d="m4 7.5 8 4 8-4M12 11.5v9"/></>,
  "sliders": <><path d="M5 8h9M17 8h2M5 16h2M10 16h9"/><circle cx="15.5" cy="8" r="1.6"/><circle cx="8.5" cy="16" r="1.6"/></>,
  "lock": <><rect x="5.5" y="10.5" width="13" height="9.5" rx="2.5"/><path d="M8.5 10.5V8a3.5 3.5 0 0 1 7 0v2.5"/></>,
  "star": <><path d="m12 3.8 2.5 5.2 5.7.8-4.1 4 1 5.7-5.1-2.7-5.1 2.7 1-5.7-4.1-4 5.7-.8L12 3.8Z"/></>,
  "download": <><path d="M12 4v11m0 0 4-4m-4 4-4-4M5 19.5h14"/></>,
  "more": <><circle cx="6" cy="12" r="1.3" fill="currentColor" stroke="none"/><circle cx="12" cy="12" r="1.3" fill="currentColor" stroke="none"/><circle cx="18" cy="12" r="1.3" fill="currentColor" stroke="none"/></>,
  "command": <><path d="M9 6.5A2.5 2.5 0 1 0 6.5 9H9V6.5ZM15 6.5A2.5 2.5 0 1 1 17.5 9H15V6.5ZM9 17.5A2.5 2.5 0 1 1 6.5 15H9v2.5ZM15 17.5a2.5 2.5 0 1 0 2.5-2.5H15v2.5ZM9 9h6v6H9V9Z"/></>,
  "refresh": <><path d="M19 8.5A7.5 7.5 0 1 0 19.2 15"/><path d="M19.5 4.5v4.2h-4.2"/></>,
  "arrow-up-right": <><path d="M7 17 17 7M9 7h8v8"/></>,
  "info": <><circle cx="12" cy="12" r="8.5"/><path d="M12 11v5M12 7.8v.2"/></>,
  "play": <><path d="M8 5.5v13l10-6.5-10-6.5Z"/></>,
  "wifi": <><path d="M3.5 9.5a12.4 12.4 0 0 1 17 0M6.8 13a7.7 7.7 0 0 1 10.4 0M10 16.3a3.2 3.2 0 0 1 4 0"/><circle cx="12" cy="19.3" r="1" fill="currentColor" stroke="none"/></>,
  "battery": <><rect x="2.5" y="7.5" width="16.5" height="9" rx="2.5"/><rect x="4.5" y="9.5" width="10.5" height="5" rx="1" fill="currentColor" stroke="none"/><path d="M21 10.5v3" strokeWidth="2.2"/></>,
  "control": <><path d="M5 8h14M5 16h14"/><circle cx="9" cy="8" r="2" fill="currentColor" stroke="none"/><circle cx="15" cy="16" r="2" fill="currentColor" stroke="none"/></>,
  "apple": <><path fill="currentColor" stroke="none" d="M16.37 1.43c0 1.14-.42 2.2-1.26 3.04-.84.84-1.86 1.33-3.06 1.24-.14-1.1.38-2.2 1.2-3.06.9-.94 2.02-1.45 3.12-1.22ZM20.9 17.06c-.56 1.28-.82 1.84-1.54 2.98-.98 1.56-2.36 3.5-4.08 3.52-1.52.02-1.92-.98-4-.98s-2.52 1-4 .96c-1.72-.04-3.04-1.8-4.02-3.36C.2 17.2-.2 12.12 1.48 9.44c1.18-1.9 3.04-3 4.8-3 1.78 0 2.9 1 4.38 1s2.34-1 4.42-1c1.58 0 3.26.86 4.46 2.36-3.92 2.14-3.28 7.72.36 9.26Z"/></>,
};

export function Glyph({ name, className }: { name: string; className?: string }) {
  return (
    <svg className={className ? "ic " + className : "ic"} aria-hidden="true" viewBox="0 0 24 24">
      {paths[name]}
    </svg>
  );
}
