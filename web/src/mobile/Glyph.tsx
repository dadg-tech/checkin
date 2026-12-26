import type { ReactNode } from "react";
import { iconPaths } from "../components/IconPaths.tsx";

const paths: Record<string, ReactNode> = iconPaths;

export function Glyph({ name, className }: { name: string; className?: string }) {
  return (
    <svg className={className ? "ic " + className : "ic"} aria-hidden="true" viewBox="0 0 24 24">
      {paths[name]}
    </svg>
  );
}
