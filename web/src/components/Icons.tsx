import { iconPaths } from "./IconPaths.tsx";
import type { ExpenseCategory } from "@shared/types";

interface IconProps {
  size?: number;
}

export function PlusIcon({ size = 16 }: IconProps) {
  return <Icon name="plus" size={size} />;
}

export function ChevronRightIcon({ size = 12 }: IconProps) {
  return (
    <svg width={Math.round(size * .6)} height={size} viewBox="6 2 12 20" fill="none"
      stroke="currentColor" strokeWidth="2.25" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      {iconPaths.next}
    </svg>
  );
}

export function PaperclipIcon({ size = 14 }: IconProps) {
  return <Icon name="clip" size={size} />;
}

export function SearchIcon({ size = 15 }: IconProps) {
  return <Icon name="search" size={size} />;
}

export function MicIcon({ size = 18 }: IconProps) {
  return <Icon name="mic" size={size} />;
}

export function StopIcon({ size = 18 }: IconProps) {
  return <Icon name="stop" size={size} />;
}

export function DownloadIcon({ size = 15 }: IconProps) {
  return <Icon name="download" size={size} />;
}

export function UploadIcon({ size = 15 }: IconProps) {
  return <Icon name="upload" size={size} />;
}

export function Icon({ name, size = 20, className }: {
  name: keyof typeof iconPaths;
  size?: number | string;
  className?: string;
}) {
  return (
    <svg className={className} width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor"
      strokeWidth="var(--icon-stroke, 2)" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      {iconPaths[name]}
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
  return <img src="/icons/icon-192.png" width="44" height="44" alt="" />;
}

export function TelegramIcon() {
  return (
    <svg width="21" height="21" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
      <path d="M2 11.2 20.7 4c1.2-.45 2 .3 1.7 1.8l-3.1 14.4c-.2 1.1-1 1.4-2 .7l-5.1-3.8-2.5 2.4c-.3.3-.6.5-1.1.5l.4-5.2 9.6-8.5c.4-.4-.1-.6-.6-.3L6.3 13.5l-4.4-1.3c-.9-.3-.9-.7.1-1Z" />
    </svg>
  );
}
