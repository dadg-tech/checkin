import { spring } from "./presets.ts";

export function animateSheet(
  el: HTMLElement, from: number, to: number, velocity: number,
  generateSpring: typeof import("motion").spring | undefined, horizontal = false, fade = false,
) {
  const { stiffness, damping } = spring.sheet;
  const curve = generateSpring?.({ keyframes: [from, to], stiffness, damping, velocity: velocity * 1000 });
  const frames: Keyframe[] = [];
  const transform = (offset: number) => horizontal ? `translateX(${offset}px)` : `translateY(${offset}px)`;
  const duration = to === 0 ? 320 : 240;
  if (!curve) frames.push({ transform: transform(from), opacity: fade && to === 0 ? .5 : 1 });
  for (let time = 0; curve && time < duration; time += 16) {
    const frame: Keyframe = { transform: transform(curve.next(time).value), offset: time / duration };
    if (fade) frame.opacity = to === 0 ? .5 + time / duration * .5 : 1 - time / duration;
    frames.push(frame);
  }
  frames.push({ transform: transform(to), opacity: !fade || to === 0 ? 1 : 0 });
  const animation = el.animate(frames, { duration, fill: "forwards", easing: curve ? "linear" : "ease-out" });
  const finished = animation.finished.then(() => {
    el.style.transform = to === 0 ? "" : transform(to);
    animation.cancel();
  }, () => undefined);
  return {
    finished,
    stop() {
      if (animation.playState === "idle") return;
      const position = getComputedStyle(el).transform;
      animation.cancel();
      el.style.transform = position === "none" ? "" : position;
    },
  };
}
