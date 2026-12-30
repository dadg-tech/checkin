import { ArrowClockwiseIcon } from "@phosphor-icons/react/ArrowClockwise";
import { ArrowSquareOutIcon } from "@phosphor-icons/react/ArrowSquareOut";
import { ArrowUpRightIcon } from "@phosphor-icons/react/ArrowUpRight";
import { ArrowsDownUpIcon } from "@phosphor-icons/react/ArrowsDownUp";
import { BatteryMediumIcon } from "@phosphor-icons/react/BatteryMedium";
import { BellIcon } from "@phosphor-icons/react/Bell";
import { BookmarkIcon } from "@phosphor-icons/react/Bookmark";
import { CalendarCheckIcon } from "@phosphor-icons/react/CalendarCheck";
import { CameraIcon } from "@phosphor-icons/react/Camera";
import { CaretDownIcon } from "@phosphor-icons/react/CaretDown";
import { CaretLeftIcon } from "@phosphor-icons/react/CaretLeft";
import { CaretRightIcon } from "@phosphor-icons/react/CaretRight";
import { ChatTextIcon } from "@phosphor-icons/react/ChatText";
import { ClockIcon } from "@phosphor-icons/react/Clock";
import { ClockCounterClockwiseIcon } from "@phosphor-icons/react/ClockCounterClockwise";
import { CommandIcon } from "@phosphor-icons/react/Command";
import { CopyIcon } from "@phosphor-icons/react/Copy";
import { DesktopIcon } from "@phosphor-icons/react/Desktop";
import { DotsThreeIcon } from "@phosphor-icons/react/DotsThree";
import { DownloadSimpleIcon } from "@phosphor-icons/react/DownloadSimple";
import { DropIcon } from "@phosphor-icons/react/Drop";
import { EnvelopeIcon } from "@phosphor-icons/react/Envelope";
import { FadersHorizontalIcon } from "@phosphor-icons/react/FadersHorizontal";
import { FileTextIcon } from "@phosphor-icons/react/FileText";
import { GasPumpIcon } from "@phosphor-icons/react/GasPump";
import { GaugeIcon } from "@phosphor-icons/react/Gauge";
import { GlobeIcon } from "@phosphor-icons/react/Globe";
import { IdentificationCardIcon } from "@phosphor-icons/react/IdentificationCard";
import { InfoIcon } from "@phosphor-icons/react/Info";
import { LinkIcon } from "@phosphor-icons/react/Link";
import { ListChecksIcon } from "@phosphor-icons/react/ListChecks";
import { LockIcon } from "@phosphor-icons/react/Lock";
import { MagnifyingGlassIcon } from "@phosphor-icons/react/MagnifyingGlass";
import { MapTrifoldIcon } from "@phosphor-icons/react/MapTrifold";
import { MicrophoneIcon } from "@phosphor-icons/react/Microphone";
import { MoonStarsIcon } from "@phosphor-icons/react/MoonStars";
import { NotePencilIcon } from "@phosphor-icons/react/NotePencil";
import { NotebookIcon } from "@phosphor-icons/react/Notebook";
import { PackageIcon } from "@phosphor-icons/react/Package";
import { PaperPlaneTiltIcon } from "@phosphor-icons/react/PaperPlaneTilt";
import { PaperclipIcon } from "@phosphor-icons/react/Paperclip";
import { PathIcon } from "@phosphor-icons/react/Path";
import { PencilSimpleIcon } from "@phosphor-icons/react/PencilSimple";
import { PlayIcon } from "@phosphor-icons/react/Play";
import { PlusIcon } from "@phosphor-icons/react/Plus";
import { QrCodeIcon } from "@phosphor-icons/react/QrCode";
import { ReceiptIcon } from "@phosphor-icons/react/Receipt";
import { RepeatIcon } from "@phosphor-icons/react/Repeat";
import { RulerIcon } from "@phosphor-icons/react/Ruler";
import { ShieldCheckIcon } from "@phosphor-icons/react/ShieldCheck";
import { SlidersHorizontalIcon } from "@phosphor-icons/react/SlidersHorizontal";
import { SnowflakeIcon } from "@phosphor-icons/react/Snowflake";
import { SquaresFourIcon } from "@phosphor-icons/react/SquaresFour";
import { StackIcon } from "@phosphor-icons/react/Stack";
import { StarIcon } from "@phosphor-icons/react/Star";
import { StopIcon } from "@phosphor-icons/react/Stop";
import { SunIcon } from "@phosphor-icons/react/Sun";
import { TagIcon } from "@phosphor-icons/react/Tag";
import { UploadSimpleIcon } from "@phosphor-icons/react/UploadSimple";
import { UserIcon } from "@phosphor-icons/react/User";
import { UsersIcon } from "@phosphor-icons/react/Users";
import { WarningIcon } from "@phosphor-icons/react/Warning";
import { WaveformIcon } from "@phosphor-icons/react/Waveform";
import { WifiHighIcon } from "@phosphor-icons/react/WifiHigh";
import { WrenchIcon } from "@phosphor-icons/react/Wrench";

const symbols = {
  wrench: WrenchIcon,
  more: SquaresFourIcon,
  compose: NotePencilIcon,
  fuel: GasPumpIcon,
  receipt: ReceiptIcon,
  drop: DropIcon,
  gauge: GaugeIcon,
  plus: PlusIcon,
  ellipsis: DotsThreeIcon,
  "chevron-right": CaretRightIcon,
  "chevron-left": CaretLeftIcon,
  "chevron-down": CaretDownIcon,
  bell: BellIcon,
  person: UserIcon,
  license: IdentificationCardIcon,
  users: UsersIcon,
  search: MagnifyingGlassIcon,
  calendar: CalendarCheckIcon,
  link: LinkIcon,
  mail: EnvelopeIcon,
  moon: MoonStarsIcon,
  sun: SunIcon,
  globe: GlobeIcon,
  export: ArrowSquareOutIcon,
  download: DownloadSimpleIcon,
  upload: UploadSimpleIcon,
  doc: FileTextIcon,
  shield: ShieldCheckIcon,
  map: MapTrifoldIcon,
  camera: CameraIcon,
  clip: PaperclipIcon,
  mic: MicrophoneIcon,
  send: PaperPlaneTiltIcon,
  alert: WarningIcon,
  clock: ClockIcon,
  tag: TagIcon,
  box: PackageIcon,
  ruler: RulerIcon,
  sliders: SlidersHorizontalIcon,
  lock: LockIcon,
  star: StarIcon,
  command: CommandIcon,
  refresh: ArrowClockwiseIcon,
  "arrow-up-right": ArrowUpRightIcon,
  info: InfoIcon,
  play: PlayIcon,
  stop: StopIcon,
  wifi: WifiHighIcon,
  battery: BatteryMediumIcon,
  control: FadersHorizontalIcon,
  journal: NotebookIcon,
  bookmark: BookmarkIcon,
  route: PathIcon,
  repeat: RepeatIcon,
  checklist: ListChecksIcon,
  conversation: ChatTextIcon,
  waveform: WaveformIcon,
  history: ClockCounterClockwiseIcon,
  snow: SnowflakeIcon,
  system: DesktopIcon,
  edit: PencilSimpleIcon,
  qr: QrCodeIcon,
  layers: StackIcon,
  sort: ArrowsDownUpIcon,
  copy: CopyIcon,
};

const solid = { fill: "currentColor", stroke: "none" };

// Automotive details, animated paths and signature controls keep their original 24-unit grid.
const marks = {
  car: <>
    <path d="M4.5 10 6 5.7Q6.6 4 9 4h6q2.4 0 3 1.7l1.5 4.3M2 8.5l2.5 1.6L3 12v5.5h18V12l-1.5-1.9L22 8.5M5 10q7-1 14 0"/>
    <path className="ic-lights" {...solid} d="m5 12 4 1 .6 1.6H6L5 14Zm14 0-4 1-.6 1.6H18l1-.6Z"/>
    <path d="M5 18v1.5M19 18v1.5" strokeWidth="3.5"/>
  </>,
  headlight: <path d="M11 5q11 0 11 7t-11 7Q8 12 11 5Zm4 4v6M6 6 2 8m3 3-3 1.5M6 16l-4 2"/>,
  sparkles: <>
    <path d="M10 3Q11.5 11 19 13 11.5 14 10 22 8.5 14 2 13 8.5 11 10 3Z"/>
    <path className="ic-glint" d="M18 2v6m-3-3h6"/>
    <circle {...solid} cx="19" cy="19" r="1.7"/>
  </>,
  chart: <>
    <path d="M3 19v-7l4-2v10H4q-1 0-1-1Z"/>
    <path d="M10 20V7l4-2v15Z"/>
    <path {...solid} d="M17 20V4l4-2v16q0 2-2 2Z"/>
  </>,
  parking: <path d="M3 9q0-6 6-6h12v12q0 6-6 6H3Zm6 8V7h4a3.2 3.2 0 0 1 0 6.4H9"/>,
  tires: <>
    <circle cx="12" cy="12" r="9.7"/><circle cx="12" cy="12" r="6.4"/>
    <path d="m12 12-2-6m2 6 5-4m-5 4 5 4m-5-4-2 6m2-6H6"/>
  </>,
  xmark: <path d="M5 5l14 14M19 5 5 19" strokeWidth="2.6"/>,
  back: <path d="M11 4.5 3.5 12l7.5 7.5M4 12h16.5" strokeWidth="2.35"/>,
  "work-record": <path d="M4 21V6q0-3 3-3h7l6 6v9q0 3-3 3ZM14 3v6h6M8 14l2.6 2.6 5.4-5.4"/>,
  check: <path d="m3.5 12 5.2 5.2q.6.6 1.2 0L21 5.8" pathLength="1" strokeWidth="2.75"/>,
  trash: <>
    <path d="M3 6h18M8.5 6l1-3h5l1 3M5 6l1 12q.2 3 3 3h6q2.8 0 3-3l1-12"/>
    <path d="m10 10 .3 7m3.7-7-.3 7" strokeWidth="1.8"/>
  </>,
  forward: <path d="M3 12h17M13 5l7 7-7 7" strokeWidth="2.35"/>,
  engine: <path d="M2 10v7m0-3h3m4-10h7m-4 0v3m-7 3h2l3-3h7v4h2l3-2v10l-3-2h-2v3h-7l-3-3H5Z"/>,
  transmission: <path d="M5 4v16m7-16v16m7-16v8H5M3 4h4m3 0h4m3 0h4M3 20h4m3 0h4"/>,
  strut: <path transform="rotate(30 12 12)" d="M12 2v4M7 6h10m-9 5 8-2m-8 6 8-2m-9 5h10m-5 0v4"/>,
  suspension: <>
    <path d="M2 4h12M3 8l9-1M3 12l6-1M2 16h6"/>
    <circle cx="16" cy="15" r="5.5"/><circle {...solid} cx="16" cy="15" r="1.75"/>
  </>,
  brakes: <path d="M8 4a9 9 0 1 0 12 12M12 2q10 0 10 10h-5q0-5-5-5ZM11 10a3 3 0 1 0 .01 0"/>,
  electrical: <path d="M2 11q0-4 4-4h16v9q0 4-4 4H2ZM6 4h3m6 0h3M5 13.5h5m-2.5-2.5v5m6.5-2.5h5"/>,
  "apple": <><path fill="currentColor" stroke="none" d="M16.37 1.43c0 1.14-.42 2.2-1.26 3.04-.84.84-1.86 1.33-3.06 1.24-.14-1.1.38-2.2 1.2-3.06.9-.94 2.02-1.45 3.12-1.22ZM20.9 17.06c-.56 1.28-.82 1.84-1.54 2.98-.98 1.56-2.36 3.5-4.08 3.52-1.52.02-1.92-.98-4-.98s-2.52 1-4 .96c-1.72-.04-3.04-1.8-4.02-3.36C.2 17.2-.2 12.12 1.48 9.44c1.18-1.9 3.04-3 4.8-3 1.78 0 2.9 1 4.38 1s2.34-1 4.42-1c1.58 0 3.26.86 4.46 2.36-3.92 2.14-3.28 7.72.36 9.26Z"/></>,
};

const icons = {
  ...symbols,
  ...marks,
  close: marks.xmark,
  service: symbols.wrench,
  wash: symbols.drop,
  insurance: symbols.shield,
  other: symbols.tag,
  people: symbols.users,
  document: symbols.doc,
  previous: symbols["chevron-left"],
  next: symbols["chevron-right"],
};

export type IconName = keyof typeof icons;

// Keep the available variants in sync with scripts/phosphor.ts.
type IconProps = {
  size?: number | string;
  className?: string;
} & ({ name: IconName; weight?: never } | { name: "next"; weight: "bold" });

export function isIconName(name: string): name is IconName {
  return Object.hasOwn(icons, name);
}

function isCustom(name: IconName): name is keyof typeof marks | "close" {
  return name === "close" || Object.hasOwn(marks, name);
}

export function Icon({ name, size = 20, className, weight }: IconProps) {
  if (isCustom(name)) {
    return (
      <svg className={className} width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor"
        strokeWidth="var(--icon-stroke, 2)" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        {icons[name]}
      </svg>
    );
  }
  const SymbolIcon = icons[name];
  const defaultWeight = name === "play" || name === "stop" ? "fill" : "regular";
  return <SymbolIcon className={className} aria-hidden="true" size={size} weight={weight ?? defaultWeight}
    style={{ fill: "currentColor", stroke: "none" }} />;
}

export function Glyph({ name, className, filled }: { name: string; className?: string; filled?: boolean }) {
  if (!isIconName(name)) return null;
  const classes = className ? "ic " + className : "ic";
  if (filled && (name === "wrench" || name === "more")) {
    const SymbolIcon = icons[name];
    return <SymbolIcon className={classes} aria-hidden="true" size={20} weight="fill"
      style={{ fill: "currentColor", stroke: "none" }} />;
  }
  if (filled && name === "car") return (
    <svg className={classes} viewBox="0 0 24 24" aria-hidden="true">
      <path {...solid} fillRule="evenodd" d="M4 9 5.3 5Q6 3 9 3h6q3 0 3.7 2L20 9l1.4-.9a1 1 0 0 1 1.1 1.7L21 11l1 1.5V18h-1.4v1.5a1.6 1.6 0 0 1-3.2 0V18H6.6v1.5a1.6 1.6 0 0 1-3.2 0V18H2v-5.5L3 11 1.5 9.8a1 1 0 0 1 1.1-1.7ZM6 9q6-.8 12 0l-1.2-3.4Q16.5 5 15 5H9q-1.5 0-1.8.6ZM5 12l4 1 .6 1.6H6L5 14Zm14 0-4 1-.6 1.6H18l1-.6Z" />
    </svg>
  );
  return <Icon name={name} className={classes} />;
}

export function BrandMark() {
  return <img src="/icons/icon-192.png" width="44" height="44" alt="" />;
}

export function TelegramIcon() {
  return (
    <svg width="21" height="21" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
      <path d="M2 11.2 20.7 4c1.2-.45 2 .3 1.7 1.8l-3.1 14.4c-.2 1.1-1 1.4-2 .7l-5.1-3.8-2.5 2.4c-.3.3-.6.5-1.1.5l.4-5.2 9.6-8.5c.4-.4-.1-.6-.6-.3L6.3 13.5l-4.4-1.3c-.9-.3-.9-.7.1-1Z" />
    </svg>
  );
}
