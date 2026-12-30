import { useLayoutEffect, useRef, useState } from "react";
import { useEventCallback } from "usehooks-ts";
import { useCarScope } from "../lib/car-scope.ts";
import { setGarageURL } from "../lib/garage-link.ts";
import type { MobileRoute } from "../mobile/navigation.ts";

interface Destination {
  route: MobileRoute;
  history: boolean;
}

// Keep routes and filters in this car's workspace. Only nested pages add stops.
export function useWorkspaceHistory(
  enabled: boolean, route: MobileRoute, history: boolean, back: () => void,
  restore: (route: MobileRoute, history: boolean) => void,
) {
  const { carId } = useCarScope();
  const [owner] = useState(() => Date.now());
  const entries = useRef<Destination[]>([]);
  const current = useRef(0);
  const traversing = useRef<"back" | "switch" | null>(null);

  const sync = useEventCallback(() => {
    const state = window.history.state;
    if (!enabled || traversing.current || state?.adminDepth || state?.__checkinAttachmentPreview) return;
    const mark = state?.checkinWorkspace;
    if (mark?.carId && mark.carId !== carId && mark.index > 0) {
      // Switching cars remounts the workspace on the previous car's nested entry.
      traversing.current = "switch";
      window.history.go(-mark.index);
      return;
    }
    const ancestors: MobileRoute[] = [];
    for (let parent = route.previous; parent; parent = parent.previous) ancestors.unshift(parent);
    if ((ancestors[0] ?? route).page === "journal") {
      // A remounted journal keeps its tab but loses its explicit parent.
      ancestors.unshift({ page: "expenses" });
      entries.current[0] = { route: ancestors[0]!, history: false };
    }
    const depth = ancestors.length;
    entries.current[depth] = { route, history };
    if (depth < current.current) {
      // The app's own Back button already restored the page and its focus.
      traversing.current = "back";
      window.history.go(depth - current.current);
      return;
    }
    while (current.current < depth) {
      const index = current.current + 1;
      try {
        window.history.pushState({ ...window.history.state, checkinWorkspace: { owner, index, carId } }, "");
      } catch {
        // Embedded webviews can disallow same-document history changes.
        return;
      }
      if (index < depth) entries.current[index] = { route: ancestors[index]!, history: false };
      current.current = index;
    }
  });
  useLayoutEffect(() => { sync(); }, [enabled, route, history, sync]);

  const pop = useEventCallback((event: PopStateEvent) => {
    if (event.state?.adminDepth || new URLSearchParams(location.search).has("tools")) return;
    const mark = event.state?.checkinWorkspace;
    const index = mark?.owner === owner && mark.carId === carId ? mark.index : 0;
    const previous = current.current;
    if (traversing.current) {
      if (traversing.current === "switch") setGarageURL(carId);
      traversing.current = null;
      current.current = index;
      sync();
      return;
    }
    if (mark?.carId && mark.carId !== carId) {
      sync();
      return;
    }
    // Attachment previews have their own history entries at the same depth.
    if (index === previous || !entries.current[index]) return;
    if (document.querySelector('dialog[open], [role="alertdialog"], [role="dialog"]:not([hidden]):not([data-state="closed"])')) {
      // Let the active sheet handle unsaved edits using its normal Escape path.
      window.history.go(previous - index);
      (document.activeElement ?? document.body).dispatchEvent(new KeyboardEvent("keydown", {
        key: "Escape", bubbles: true, cancelable: true,
      }));
      return;
    }
    current.current = index;
    if (index === previous - 1) back();
    else restore(entries.current[index].route, entries.current[index].history);
  });
  useLayoutEffect(() => {
    if (!enabled) return;
    window.addEventListener("popstate", pop);
    return () => window.removeEventListener("popstate", pop);
  }, [enabled, pop]);
}
