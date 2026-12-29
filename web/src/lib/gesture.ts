// Positions are CSS pixels, timestamps are milliseconds.
export function trackMotion(position: number, time: number) {
  let speed = 0;
  return {
    move(next: number, now: number) {
      const elapsed = now - time;
      if (elapsed <= 0 || next === position) return;
      const sample = (next - position) / Math.max(8, elapsed);
      speed = Math.sign(speed) === Math.sign(sample) && elapsed < 80
        ? speed * .35 + sample * .65 : sample;
      position = next;
      time = now;
    },
    release(now: number) {
      return now - time >= 80 ? 0 : Math.max(-2, Math.min(2, speed));
    },
  };
}

export function shouldCommit(distance: number, speed: number, threshold: number) {
  if (distance < 32 || speed < -.45) return false;
  return distance >= threshold || (speed >= .55 && distance + speed * 90 >= threshold);
}

export function resistance(distance: number, limit: number) {
  return distance * limit / (limit + Math.abs(distance));
}
