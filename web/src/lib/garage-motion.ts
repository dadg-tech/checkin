export type GarageView = "overview" | "diagram" | "xray" | "list";
export type MapView = Exclude<GarageView, "overview">;
export type StageEntrySource = GarageView | "custom" | null;

const modeOrder: Record<GarageView, number> = { overview: 0, diagram: 1, xray: 2, list: 3 };

export function resolveAxis(from: StageEntrySource, to: GarageView) {
  return from === null || from === "custom" ? 0 : Math.sign(modeOrder[to] - modeOrder[from]);
}

export const studioDrive = { duration: 320, anticipation: 24, stiffness: 576, damping: 48, mass: 1 } as const;

export function sampleStudioDrive(ms: number) {
  const { duration, anticipation, stiffness, damping, mass } = studioDrive;
  const rate = damping / (2 * mass);
  const t = Math.max(0, Math.min(ms, duration) - anticipation) / 1000;
  const end = (duration - anticipation) / 1000;
  const displacement = (seconds: number) => (1 + rate * seconds) * Math.exp(-rate * seconds);
  const tail = displacement(end);
  return {
    remaining: (displacement(t) - tail) / (1 - tail),
    velocity: ms <= anticipation || ms >= duration ? 0 : -stiffness / mass * t * Math.exp(-rate * t) / (1 - tail),
  };
}
