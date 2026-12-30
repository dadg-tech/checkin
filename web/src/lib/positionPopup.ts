import { autoUpdate, computePosition, flip, offset, shift, size } from "@floating-ui/dom";

type PopupLayout =
  | { kind: "select" }
  | { kind: "menu"; boundary: HTMLElement; above: boolean };

export function positionPopup(anchor: HTMLElement, popup: HTMLElement, layout: PopupLayout) {
  const select = layout.kind === "select";
  const above = !select && layout.above;
  const bounds = { padding: 8, boundary: select ? [] : layout.boundary };
  let revision = 0;
  const stop = autoUpdate(anchor, popup, () => {
    const request = ++revision;
    void computePosition(anchor, popup, {
      strategy: select ? "fixed" : "absolute",
      placement: select ? "bottom-start" : above ? "top-end" : "bottom-end",
      middleware: [
        offset(select ? 6 : 8),
        !above && flip({ ...bounds, crossAxis: false }),
        shift(bounds),
        size({
          ...bounds,
          apply({ availableHeight, availableWidth, rects }) {
            if (request !== revision) return;
            popup.style.maxHeight = Math.max(0, availableHeight) + "px";
            if (select) popup.style.width = Math.max(0, Math.min(rects.reference.width, availableWidth)) + "px";
          },
        }),
      ],
    }).then(({ x, y, placement }) => {
      if (request !== revision) return;
      Object.assign(popup.style, { left: x + "px", top: y + "px", right: "auto", bottom: "auto" });
      popup.dataset.placement = placement.startsWith("top") ? "above" : "below";
    });
  });
  return () => {
    revision++;
    stop();
  };
}
