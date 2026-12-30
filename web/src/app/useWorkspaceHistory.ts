import { useLayoutEffect, useRef, useState } from "react";
import { useEventCallback } from "usehooks-ts";
import type { MobileRoute } from "../mobile/navigation.ts";

interface Destination {
  route: MobileRoute;
  history: boolean;
}

// Keep routes and filters in this car's workspace. The browser only needs the
// depth so Back can unwind a nested page without adding stops for primary tabs.
export function useWorkspaceHistory(
  enabled: boolean, route: MobileRoute, history: boolean, back: () => void,
  restore: (route: MobileRoute, history: boolean) => void,
) {
  const [owner] = useState(() => Date.now());
  const entries = useRef<Destination[]>([]);
  const current = useRef(0);
  const traversing = useRef(false);

  const sync = useEventCallback(() => {
    if (!enabled || traversing.current || window.history.state?.adminDepth) return;
    const ancestors: MobileRoute[] = [];
    for (let parent = route.previous; parent; parent = parent.previous) ancestors.unshift(parent);
    const depth = ancestors.length;
    entries.current[depth] = { route, history };
    if (depth < current.current) {
      // The app's own Back button already restored the page and its focus.
      traversing.current = true;
      window.history.go(depth - current.current);
      return;
    }
    while (current.current < depth) {
      const index = current.current + 1;
      try {
        window.history.pushState({ ...window.history.state, checkinWorkspace: { owner, index } }, "");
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
    const index = mark?.owner === owner ? mark.index : 0;
    const previous = current.current;
    if (traversing.current) {
      traversing.current = false;
      current.current = index;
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
