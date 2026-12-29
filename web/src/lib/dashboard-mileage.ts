const mileageLine = /^(?:(?:odo(?:meter)?|пробег)\s*[:.]?\s*)?(\d{1,7}|\d{1,3}(?:[ \u00a0\u202f]\d{3}){1,2})(?:\s*(km|км|mi|miles))?$/iu;
const unitLine = /^(km|км|mi|miles)$/iu;
const milesUnit = /^(mi|miles)$/i;

export function dashboardMileageKm(text: string, minimum: number): number | null {
  const lines = text.trim().split(/\r?\n/).map(line => line.trim()).filter(Boolean);
  const candidates = new Set<number>();
  for (const [index, line] of lines.entries()) {
    const match = mileageLine.exec(line);
    if (!match?.[1]) continue;
    const nextLineUnit = unitLine.exec(lines[index + 1] ?? "")?.[1];
    const unit = match[2] ?? nextLineUnit;
    if (!unit || (nextLineUnit && milesUnit.test(unit) !== milesUnit.test(nextLineUnit))) return null;
    const raw = Number(match[1].replace(/\s/g, ""));
    const km = milesUnit.test(unit) ? Math.round(raw * 1.609344) : raw;
    if (!Number.isInteger(km) || km <= 0 || km > 9_999_999) return null;
    candidates.add(km);
  }
  const [km] = candidates;
  return km !== undefined && candidates.size === 1 && km >= minimum ? km : null;
}
