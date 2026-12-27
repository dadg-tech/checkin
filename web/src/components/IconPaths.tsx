const tint = { fill: "currentColor", fillOpacity: .16 };
const solid = { fill: "currentColor", stroke: "none" };

// The silhouettes share a 24-unit grid. Small moving parts stay inside their viewBox.
const marks = {
  car: <>
    <path d="m5 10 1.5-4.2A2.8 2.8 0 0 1 9.1 4h5.8a2.8 2.8 0 0 1 2.6 1.8L19 10M2 9l2 1m16 0 2-1"/>
    <path {...tint} d="M5 10h14l1.4 1.7c.4.5.6 1.1.6 1.8V17a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1v-3.5c0-.7.2-1.3.6-1.8Z"/>
    <path className="ic-lights" {...solid} d="m5 12.5 3.4.8.6 1.7H6.5Q5 15 5 13.5Zm14 0-3.4.8L15 15h2.5q1.5 0 1.5-1.5Z"/>
    <path {...solid} d="M10 13.5h4l-.5 2h-3ZM3 17h4v3q0 1-1 1H4q-1 0-1-1Zm14 0h4v3q0 1-1 1h-2q-1 0-1-1Z"/>
  </>,
  headlight: <>
    <path {...tint} d="M12 5c-2 2-2 12 0 14 5.5 0 9-2.8 9-7s-3.5-7-9-7Z"/>
    <path d="M7 6 2 8m4.5 3-5 2M7 16l-5 2M14 9v6"/>
  </>,
  wrench: <>
    <path {...tint} d="M20.8 7.8a6.1 6.1 0 0 1-8 7.1l-5.2 5.3a2.7 2.7 0 0 1-3.8-3.8l5.3-5.2a6.1 6.1 0 0 1 7.1-8l-3.7 3.7.9 3.7 3.7.9Z"/>
    <circle {...solid} cx="5.8" cy="18.2" r="1"/>
    <path d="m8.8 15.2 2-2" strokeWidth="1.3"/>
  </>,
  sparkles: <>
    <path {...tint} d="M10 3c1.1 6 3 8 9 9-6 1-7.9 3-9 9-1.1-6-3-8-9-9 6-1 7.9-3 9-9Z"/>
    <path {...solid} opacity=".35" d="M10 4v8H2c5-1 7-3 8-8Zm0 16v-8h8c-5 1-7 3-8 8Z"/>
    <path className="ic-glint" d="M19 2v5m-2.5-2.5h5M19 17v4m-2-2h4"/>
  </>,
  chart: <g {...solid}>
    <rect x="2" y="11" width="4" height="10" rx="2"/>
    <rect x="10" y="3" width="4" height="18" rx="2"/>
    <rect x="18" y="7" width="4" height="14" rx="2" opacity=".75"/>
  </g>,
  more: <>
    <rect {...tint} x="3" y="3" width="7" height="7" rx="2"/>
    <circle cx="17.5" cy="6.5" r="3.5" {...solid}/>
    <rect x="3" y="14" width="7" height="7" rx="2"/>
    <rect {...tint} x="14" y="14" width="7" height="7" rx="2"/>
  </>,
  compose: <>
    <path d="M11 4H7a4 4 0 0 0-4 4v9a4 4 0 0 0 4 4h9a4 4 0 0 0 4-4v-4"/>
    <path {...tint} d="m8 16 1-4 8.5-8.5a2.12 2.12 0 0 1 3 3L12 15Z"/>
    <path d="m15.5 5.5 3 3"/>
    <path {...solid} d="m8 16 1-4 3 3Z"/>
  </>,
  fuel: <>
    <path d="M2 21h13M4 21V5a2 2 0 0 1 2-2h5a2 2 0 0 1 2 2v16m0-10h1a3 3 0 0 1 3 3v3a2 2 0 0 0 4 0V9l-4-4"/>
    <path {...tint} d="M18 6v2a2 2 0 0 0 2 2h1V9ZM4 10h9v11H4Z"/>
    <path d="M7 7h3" strokeWidth="1.5"/>
  </>,
  receipt: <>
    <path d="M5 21V5a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2v16l-3.5-2.5L12 21l-3.5-2.5Z"/>
    <path d="M9 7h6m-6 4h6m-6 4h2m4 0h.01"/>
  </>,
  parking: <>
    <rect {...tint} x="3" y="3" width="18" height="18" rx="5.5"/>
    <path d="M10 17V7h3a3 3 0 1 1 0 6h-3"/>
  </>,
  drop: <>
    <path {...tint} d="M12 2C9 6.3 5 10.4 5 14a7 7 0 0 0 14 0c0-3.6-4-7.7-7-12Z"/>
    <path d="M8.6 14.2a3.6 3.6 0 0 0 2.8 3.2"/>
  </>,
  gauge: <>
    <path {...tint} d="M4 19a10 10 0 1 1 16 0"/>
    <path d="M6 13H5m2-5 1 1m4-3v1m6 6h1" strokeWidth="1.75"/>
    <path {...solid} d="M10.4 13.8 17 8l-3.4 8a2 2 0 1 1-3.2-2.2Z"/>
  </>,
  tires: <>
    <circle cx="12" cy="12" r="10" {...tint}/>
    <circle cx="12" cy="12" r="6.5" strokeWidth="1.5"/>
    <path d="M12 6v6l-5.7-2m2.2 6.8L12 12l3.5 4.8M12 12l5.7-2" strokeWidth="1.5"/>
    <circle cx="12" cy="12" r="2" {...solid}/>
  </>,
  plus: <path d="M4.5 12h15M12 4.5v15"/>,
  xmark: <path d="m5.8 5.8 12.4 12.4m0-12.4L5.8 18.2"/>,
  ellipsis: <g {...solid}><circle cx="4.5" cy="12" r="1.8"/><circle cx="12" cy="12" r="1.8"/><circle cx="19.5" cy="12" r="1.8"/></g>,
  "chevron-right": <path d="m9 5.5 6.1 6a.7.7 0 0 1 0 1l-6.1 6"/>,
  "chevron-left": <path d="m15 5.5-6.1 6a.7.7 0 0 0 0 1l6.1 6"/>,
  "chevron-down": <path d="m5.5 9 6 6.1a.7.7 0 0 0 1 0l6-6.1"/>,
  bell: <>
    <path {...tint} d="M6 9a6 6 0 0 1 12 0c0 3 .6 4.2 1.7 5.8.7 1 .1 2.2-1.2 2.2h-13c-1.3 0-1.9-1.2-1.2-2.2C5.4 13.2 6 12 6 9Z"/>
    <path d="M12 2v1m-2 17a2.5 2.5 0 0 0 4 0"/>
  </>,
  person: <>
    <circle cx="12" cy="7" r="4" {...tint}/>
    <path {...tint} d="M4 20c.3-3.5 3.3-6 8-6s7.7 2.5 8 6"/>
  </>,
  license: <>
    <rect x="2" y="4" width="20" height="16" rx="3"/>
    <circle cx="8" cy="10" r="2.3" {...solid}/>
    <path {...solid} d="M4.5 16.5q.4-3 3.5-3t3.5 3Z"/>
    <path d="M14 10h4m-4 4h3"/>
  </>,
  users: <>
    <circle cx="9" cy="8" r="4" {...tint}/>
    <path {...tint} d="M2 20c.3-3.2 3.1-5 7-5s6.7 1.8 7 5"/>
    <path d="M16 4a4 4 0 0 1 0 8m2 3c2.5.7 3.8 2.5 4 5"/>
  </>,
  search: <><circle cx="10.5" cy="10.5" r="7.5"/><path d="m16 16 5 5" strokeWidth="2.2"/></>,
  calendar: <>
    <rect x="3" y="5" width="18" height="16" rx="3"/>
    <path d="M8 3v4m8-4v4M3 10h18"/>
    <path d="m7 15 1.7 1.7L12 13.4"/>
  </>,
  link: <path d="m8.5 15.5 7-7M9 7l2-2a5.7 5.7 0 0 1 8 8l-2 2m-2 2-2 2a5.7 5.7 0 0 1-8-8l2-2"/>,
  mail: <><rect x="2.5" y="4.5" width="19" height="15" rx="4"/><path d="m3.5 7.5 6.6 5.1q1.9 1.5 3.8 0l6.6-5.1"/></>,
  moon: <path {...tint} d="M20.8 13.3A9 9 0 0 1 10.7 3.2a9 9 0 1 0 10.1 10.1Z"/>,
  sun: <><circle cx="12" cy="12" r="4.5" {...tint}/><path d="M12 2v2m0 16v2M2 12h2m16 0h2M5 5l1.4 1.4M17.6 17.6 19 19m0-14-1.4 1.4M6.4 17.6 5 19"/></>,
  globe: <>
    <circle cx="12" cy="12" r="10"/>
    <ellipse cx="12" cy="12" rx="4.3" ry="10" {...tint}/>
    <path d="M2 12h20"/>
  </>,
  export: <path d="M13 4h7v7M20 4 10 14M9 5H7Q3 5 3 9v8q0 4 4 4h8q4 0 4-4v-2"/>,
  download: <path d="M12 3v12m-5-5 5 5 5-5M3.5 16v1.5q0 3 3 3h11q3 0 3-3V16"/>,
  upload: <path d="M12 15V3M7 8l5-5 5 5M3.5 15v2.5q0 3 3 3h11q3 0 3-3V15"/>,
  doc: <path d="M13 2.5H8Q4.5 2.5 4.5 6v12q0 3.5 3.5 3.5h8q3.5 0 3.5-3.5V9L13 2.5V7q0 2 2 2h4.5M8.5 13h7m-7 4H13"/>,
  shield: <>
    <path {...tint} d="M12 2.5 20 6v5c0 5-3.4 8.5-8 10.5C7.4 19.5 4 16 4 11V6Z"/>
    <path d="m8.6 11.8 2.3 2.3 4.7-5"/>
  </>,
  map: <>
    <path d="m2 6 7-3 6 3 7-3v15l-7 3-6-3-7 3Z"/>
    <path {...tint} d="M9 3v15l6 3V6Z"/>
    <path d="m5.5 14 .5-1m5-1.5 1.5.5m5.5 0 1-2" strokeWidth="1.5"/>
  </>,
  camera: <>
    <path d="M5.5 7H7l1.4-2.1Q9 4 10 4h4q1 0 1.6.9L17 7h1.5Q22 7 22 10.5v6q0 3.5-3.5 3.5h-13Q2 20 2 16.5v-6Q2 7 5.5 7Z"/>
    <circle cx="12" cy="13" r="4" {...tint}/>
    <circle cx="18.5" cy="10.5" r="1" {...solid}/>
  </>,
  clip: <path d="M20.5 11 12 19.5a5.4 5.4 0 0 1-7.6-7.6l8.4-8.4a3.6 3.6 0 0 1 5.1 5.1l-8.4 8.3a1.8 1.8 0 0 1-2.5-2.5l7.4-7.5"/>,
  mic: <><rect x="8.4" y="2.5" width="7.2" height="12" rx="3.6" {...tint}/><path d="M5 11a7 7 0 0 0 14 0m-7 7v3.5"/></>,
  send: <path {...tint} d="M3.4 10.1 20 3.6q1.5-.6 1 1l-6.2 16q-.6 1.4-1.4.1L10 14l-6.8-2.6q-1.6-.7.2-1.3ZM10 14l5-5"/>,
  check: <path d="m4 12.5 5 5L20 6.5" pathLength="1" strokeWidth="2.2"/>,
  alert: <><path {...tint} d="M10.1 4.4a2.2 2.2 0 0 1 3.8 0l7.4 13a2.1 2.1 0 0 1-1.8 3.1h-15a2.1 2.1 0 0 1-1.8-3.1Z"/><path d="M12 9v4m0 3.5h.01" strokeWidth="2.1"/></>,
  clock: <><circle cx="12" cy="12" r="9.2"/><path d="M12 6.5V12l4 2.5"/></>,
  tag: <>
    <path {...tint} d="M3 5a2 2 0 0 1 2-2h7l8.4 8.4a2.2 2.2 0 0 1 0 3.1l-6 6a2.2 2.2 0 0 1-3.1 0L3 12Z"/>
    <circle cx="8" cy="8" r="1.6" {...solid}/>
    <path d="m12 16 4-4" strokeWidth="1.6"/>
  </>,
  box: <path d="m12 2.5 9 4.8v9.4l-9 4.8-9-4.8V7.3Zm9 4.8-9 4.8-9-4.8m9 4.8v9.4M7.5 5l9 4.6"/>,
  sliders: <>
    <path d="M3 7h9m6 0h3M3 17h3m6 0h9"/>
    <circle cx="15" cy="7" r="3" {...tint}/>
    <circle cx="9" cy="17" r="3" {...tint}/>
  </>,
  lock: <><rect {...tint} x="4.5" y="10" width="15" height="11" rx="3.5"/><path d="M7.5 10V7a4.5 4.5 0 1 1 9 0v3M12 14.5v2"/></>,
  star: <path {...tint} d="m12 2.5 3.1 6 6.6 1-4.8 4.8 1.2 6.6-6.1-3-6.1 3 1.2-6.6-4.8-4.8 6.6-1Z"/>,
  command: <path d="M9 9H6a3 3 0 1 1 3-3v12a3 3 0 1 1-3-3h12a3 3 0 1 1-3 3V6a3 3 0 1 1 3 3Z"/>,
  refresh: <path d="M20.5 9a9 9 0 1 0-.2 6.6M21 3.5V9h-5.5"/>,
  "arrow-up-right": <path d="M5.5 18.5 18.5 5.5M7 5.5h11.5V17"/>,
  info: <><circle cx="12" cy="12" r="9.2"/><path d="M11 11.5h1V17m0-10h.01" strokeWidth="2.2"/></>,
  play: <path {...solid} d="M6 5q0-3 2.5-1.6l12 7.1q2.3 1.5 0 3l-12 7Q6 22 6 19Z"/>,
  stop: <rect x="5" y="5" width="14" height="14" rx="3.5" {...solid}/>,
  wifi: <><path d="M2 8.5a15.3 15.3 0 0 1 20 0m-17 4a10 10 0 0 1 14 0m-10.5 3.6a5 5 0 0 1 7 0"/><circle {...solid} cx="12" cy="19" r="1.5"/></>,
  battery: <><rect x="2" y="6.5" width="17" height="11" rx="3"/><rect x="5" y="9.5" width="9" height="5" rx="1.25" {...solid}/><path d="M22 10v4"/></>,
  control: <><path d="M3 7h18M3 17h18"/><g {...solid}><circle cx="9" cy="7" r="3.2"/><circle cx="15" cy="17" r="3.2"/></g></>,
  journal: <path d="M6 3h11q3 0 3 3v15H6a2.5 2.5 0 0 1 0-5h14M3.5 18.5v-13A2.5 2.5 0 0 1 6 3Zm4 4h8m-8 4h5"/>,
  bookmark: <path {...tint} d="M5 21V6q0-3 3-3h8q3 0 3 3v15l-7-4.5Z"/>,
  route: <><path d="M7 6h10a3 3 0 1 1 0 6H7a3 3 0 1 0 0 6h10"/><circle cx="5" cy="6" r="2.4"/><circle cx="19" cy="18" r="2.4"/></>,
  repeat: <path d="M3 11v-.5Q3 6 7.5 6H20l-3.5-3.5M20 6l-3.5 3.5M21 13v.5q0 4.5-4.5 4.5H4l3.5 3.5M4 18l3.5-3.5"/>,
  checklist: <path d="m3 6 1.5 1.5L8 4m4 2h9M3 12l1.5 1.5L8 10m4 2h9M3 18l1.5 1.5L8 16m4 2h9"/>,
  conversation: <><path d="M12 3c5.7 0 10 3.7 10 8.6s-4.3 8.6-10 8.6q-2 0-4-.7L3 21l1.3-4.2Q2 14.4 2 11.6C2 6.7 6.3 3 12 3Z"/><path d="M8 12h.01M12 12h.01M16 12h.01" strokeWidth="2.5"/></>,
  waveform: <path d="M3 10v4M7.5 6v12M12 3v18m4.5-13v8M21 10v4" strokeWidth="2.3"/>,
  history: <path d="M3.5 10a8.7 8.7 0 1 1 1 7M3 4.5V10h5.5M12 7v5l3.5 2.5"/>,
  snow: <path d="M12 2v20M3.3 7l17.4 10M3.3 17 20.7 7M9 4l3 2 3-2M9 20l3-2 3 2M3.7 10.3 7 9l-.6-3.5m11.2 13L17 15l3.3-1.3m-16.6 0L7 15l-.6 3.5m11.2-13L17 9l3.3 1.3"/>,
  system: <><rect x="2.5" y="3.5" width="19" height="14" rx="3.3"/><path d="M12 18v3m-4 0h8"/></>,
  edit: <path d="m3 21 1.2-5L16.1 4.1q2.1-2.1 4.1 0t-.1 4L8.2 20ZM14 6.2l3.9 3.9"/>,
  trash: <path d="M3.5 6h17M9 6V4a1.5 1.5 0 0 1 1.5-1.5h3A1.5 1.5 0 0 1 15 4v2M5.5 6l.8 13.2a2 2 0 0 0 2 1.8h7.4a2 2 0 0 0 2-1.8L18.5 6M10 10v7m4-7v7"/>,
  qr: <><rect x="3" y="3" width="6.5" height="6.5" rx="1.4"/><rect x="14.5" y="3" width="6.5" height="6.5" rx="1.4"/><rect x="3" y="14.5" width="6.5" height="6.5" rx="1.4"/><path d="M14.5 21v-6.5H18V18h3m0-4h.01M18 21h.01"/></>,
  layers: <path d="m12 2.5 10 5-10 5-10-5ZM2 12l10 5 10-5M2 16.5l10 5 10-5"/>,
  forward: <path d="M3 12h17m-6.5-6.5L20 12l-6.5 6.5"/>,
  sort: <path d="M7 3v17m-4-4 4 4 4-4m6 5V4m-4 4 4-4 4 4"/>,
  copy: <><rect x="8.5" y="8.5" width="12.5" height="12.5" rx="3"/><path d="M15 5.5Q15 3 12 3H6Q3 3 3 6v6q0 3 2.5 3"/></>,
  engine: <path d="M2 10v6m0-3h3m4-9h6m-3 0v3M5 10h2l3-3h7v4h2l2-2h1v10h-1l-2-2h-2v3h-7l-3-3H5Z"/>,
  transmission: <><path d="M5 5v14m7-14v14m7-14v14M5 12h14"/><path d="M5 5h.01M12 5h.01M19 5h.01M5 19h.01M12 19h.01M19 19h.01" strokeWidth="4.5"/></>,
  strut: <g transform="rotate(34 12 12)">
    <path d="M12 2v4M7.5 6h9M8 10l8-1.6M8 14l8-1.6M8 18l8-1.6M12 17.2V22"/>
  </g>,
  suspension: <><path d="M3 5h10M4 9l8-1.4M4 13l7-1.2M3 17h6"/><circle cx="16.5" cy="15.5" r="5"/><circle cx="16.5" cy="15.5" r="1.6" {...solid}/></>,
  brakes: <><path d="M9 4a8.5 8.5 0 1 0 11 11M12 2a10 10 0 0 1 10 10h-5a5 5 0 0 0-5-5Z"/><circle cx="11" cy="13" r="3"/></>,
  electrical: <><rect x="2.5" y="7" width="19" height="13" rx="3"/><path d="M6 4h2.5M15.5 4H18M6 13.5h4m-2-2v4m6-2h4"/></>,
  "apple": <><path fill="currentColor" stroke="none" d="M16.37 1.43c0 1.14-.42 2.2-1.26 3.04-.84.84-1.86 1.33-3.06 1.24-.14-1.1.38-2.2 1.2-3.06.9-.94 2.02-1.45 3.12-1.22ZM20.9 17.06c-.56 1.28-.82 1.84-1.54 2.98-.98 1.56-2.36 3.5-4.08 3.52-1.52.02-1.92-.98-4-.98s-2.52 1-4 .96c-1.72-.04-3.04-1.8-4.02-3.36C.2 17.2-.2 12.12 1.48 9.44c1.18-1.9 3.04-3 4.8-3 1.78 0 2.9 1 4.38 1s2.34-1 4.42-1c1.58 0 3.26.86 4.46 2.36-3.92 2.14-3.28 7.72.36 9.26Z"/></>,
};

export const iconPaths = {
  ...marks,
  service: marks.wrench,
  wash: marks.drop,
  insurance: marks.shield,
  other: marks.tag,
  people: marks.users,
  document: marks.doc,
  previous: marks["chevron-left"],
  next: marks["chevron-right"],
  close: marks.xmark,
};
