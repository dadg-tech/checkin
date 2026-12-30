// Gesture library velocities are signed by the caller in CSS pixels per millisecond.
export function shouldCommit(distance: number, speed: number, threshold: number) {
  if (distance < 32 || speed < -.45) return false;
  return distance >= threshold || (speed >= .55 && distance + speed * 90 >= threshold);
}

export function resistance(distance: number, limit: number) {
  return distance * limit / (limit + Math.abs(distance));
}
