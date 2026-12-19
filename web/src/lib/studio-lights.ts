import type { StudioLight } from "@shared/types";

export const STUDIO_STAGE_WIDTH = 1220;
export const STUDIO_STAGE_HEIGHT = 555;

export const STARTER_STUDIO_LIGHTS: readonly StudioLight[] = [
  { x: 260, y: 295, rx: 64, ry: 54 },
  { x: 520, y: 295, rx: 76, ry: 54 },
];

export interface StudioStageRect {
  left: number;
  top: number;
  width: number;
  height: number;
}

/** Clamp stage coordinates to the interactive area and round to whole units. */
export function clampStudioPoint(x: number, y: number): Pick<StudioLight, "x" | "y"> {
  return {
    x: Math.round(Math.min(1204, Math.max(16, x))),
    y: Math.round(Math.min(539, Math.max(16, y))),
  };
}

/** Convert client coordinates to clamped stage coordinates rounded to whole units. */
export function studioPointFromClient(
  clientX: number,
  clientY: number,
  rect: StudioStageRect,
): Pick<StudioLight, "x" | "y"> {
  const width = rect.width || STUDIO_STAGE_WIDTH;
  const height = rect.height || STUDIO_STAGE_HEIGHT;
  return clampStudioPoint(
    ((clientX - rect.left) / width) * STUDIO_STAGE_WIDTH,
    ((clientY - rect.top) / height) * STUDIO_STAGE_HEIGHT,
  );
}
