import { resolveAxis, type GarageView } from "../../lib/garage-motion.ts";

const slots = [".garage-stage", ".garage-panel"] as const;
const names = ["garage-stage", "garage-panel"] as const;

export function prefersReducedMotion() {
  return matchMedia("(prefers-reduced-motion: reduce)").matches;
}

export function transitionGarage(
  card: HTMLElement,
  from: GarageView,
  to: GarageView,
  custom: boolean,
  commit: () => boolean,
  onFinish: () => void,
) {
  const root = document.documentElement;
  const reduced = prefersReducedMotion();
  const duration = reduced ? 120 : 320;
  const distance = resolveAxis(from, to) * (custom ? 8 : 22);
  const easing = getComputedStyle(card).getPropertyValue("--ease-out").trim() || "ease-out";
  const elements = () => slots.map(selector => card.querySelector<HTMLElement>(selector));
  const radii = () => elements().map(element => element ? getComputedStyle(element).borderRadius : "0px");
  const animations: Animation[] = [];
  let cancelled = false;
  let vt: ViewTransition | undefined;
  let applied = false;

  const clearFallback = () => {
    delete card.dataset.garageFade;
    card.style.removeProperty("--garage-travel");
  };

  const fade = async (phase: "out" | "in") => {
    card.dataset.garageFade = phase;
    const effects = elements().flatMap(element => element?.getAnimations?.() ?? []);
    await Promise.allSettled(effects.map(effect => effect.finished));
  };

  const fallback = async (alreadyCommitted = false) => {
    card.style.setProperty("--garage-travel", `${distance}px`);
    if (!alreadyCommitted) {
      await fade("out");
      if (cancelled || !commit()) return;
    }
    await fade("in");
  };

  const finish = () => {
    if (cancelled) return;
    clearFallback();
    if (vt) {
      delete root.dataset.garageVt;
      root.style.removeProperty("--garage-travel");
    }
    onFinish();
  };

  if (typeof document.startViewTransition === "function") {
    const before = reduced ? [] : radii();
    let after: string[] = [];
    root.dataset.garageVt = reduced ? "reduced" : custom ? "crossfade" : "morph";
    root.style.setProperty("--garage-travel", `${distance}px`);
    try {
      vt = document.startViewTransition(() => {
        if (cancelled) return;
        applied = commit();
        if (applied && !reduced) after = radii();
      });
    } catch {
      delete root.dataset.garageVt;
      root.style.removeProperty("--garage-travel");
    }
    if (vt) {
      // The browser interpolates snapshot bounds. WAAPI adds the corner radius
      // on the same pseudo-elements; the live layout has already committed.
      void vt.ready?.then(() => {
        if (cancelled || reduced || custom || !applied) return;
        names.forEach((name, i) => {
          if (before[i] === after[i]) return;
          try {
            animations.push(root.animate([{ borderRadius: before[i] }, { borderRadius: after[i] }], {
              pseudoElement: `::view-transition-group(${name})`, duration, easing, fill: "both",
            }));
          } catch {
            // Engines without pseudo-element WAAPI still animate the bounds.
          }
        });
      }, () => {});
      const transition = vt;
      void transition.finished.then(async () => {
        if (cancelled || !applied || !transition.ready) return;
        // A browser can skip a supported VT (for example while resizing).
        // In that case the committed layout uses the same incoming fallback.
        await transition.ready.catch(async () => {
          if (cancelled) return;
          delete root.dataset.garageVt;
          await fallback(true);
        });
      }, () => {}).finally(finish);
    }
  }
  if (!vt) void fallback().finally(finish);

  return () => {
    cancelled = true;
    vt?.skipTransition();
    animations.forEach(animation => animation.cancel());
    clearFallback();
    if (vt) {
      delete root.dataset.garageVt;
      root.style.removeProperty("--garage-travel");
    }
  };
}
