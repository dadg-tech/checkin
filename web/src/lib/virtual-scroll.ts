type Viewport = Pick<Element, "scrollTop" | "scrollHeight" | "clientHeight">;

export function canAdjustVirtualScroll(pane: Viewport, measuredOffset: number) {
  // The browser rounds fractional positions and clamps writes to the current
  // bottom until the new row heights have been committed.
  const expected = Math.min(measuredOffset, pane.scrollHeight - pane.clientHeight);
  return Math.abs(pane.scrollTop - expected) <= 1;
}
