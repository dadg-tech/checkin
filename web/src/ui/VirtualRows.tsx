import { defaultRangeExtractor, elementScroll, useVirtualizer } from "@tanstack/react-virtual";
import { Fragment, type ReactNode, useCallback, useLayoutEffect, useMemo, useRef, useState } from "react";
import { canAdjustVirtualScroll } from "../lib/virtual-scroll.ts";

export interface RowMeasurement {
  "data-index": number;
  ref: (node: HTMLElement | null) => void;
  onFocusCapture: () => void;
  "aria-posinset"?: number;
  "aria-setsize"?: number;
}

interface Rows<T> {
  items: readonly T[];
  itemKey: (item: T) => string | number;
  estimate: (item: T) => number;
  threshold?: number;
  ordered?: boolean;
  children: (item: T, measurement?: RowMeasurement) => ReactNode;
}

export function VirtualRows<T>(props: Rows<T>) {
  if (props.items.length <= (props.threshold ?? 48)) {
    return props.items.map(item => <Fragment key={props.itemKey(item)}>{props.children(item)}</Fragment>);
  }
  return <WindowedRows {...props} />;
}

function WindowedRows<T>({ items, itemKey, estimate, ordered, children }: Rows<T>) {
  "use no memo";
  const marker = useRef<HTMLElement | null>(null);
  const [viewport, setViewport] = useState<HTMLElement | null>(null);
  const [margin, setMargin] = useState(0);
  const [focused, setFocused] = useState<string | number>();
  useLayoutEffect(() => {
    const start = marker.current!;
    let parent = start.parentElement;
    while (parent && !/auto|scroll/.test(getComputedStyle(parent).overflowY)) parent = parent.parentElement;
    const scroll = parent ?? document.documentElement;
    setViewport(scroll);
    const measure = () => setMargin(start.getBoundingClientRect().top - scroll.getBoundingClientRect().top + scroll.scrollTop);
    measure();
    let frame = 0;
    const observer = new ResizeObserver(() => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(measure);
    });
    for (let node = start.parentElement; node; node = node.parentElement) {
      observer.observe(node);
      if (node === scroll) break;
    }
    return () => {
      observer.disconnect();
      cancelAnimationFrame(frame);
    };
  }, []);

  const pinned = useMemo(() => focused == null ? -1 : items.findIndex(item => itemKey(item) === focused), [items, itemKey, focused]);
  const getItemKey = useCallback((index: number) => itemKey(items[index]!), [items, itemKey]);
  const rows = useVirtualizer<HTMLElement, HTMLElement, string | number>({
    count: items.length,
    getScrollElement: () => viewport,
    scrollMargin: margin,
    getItemKey,
    estimateSize: index => estimate(items[index]!),
    overscan: 4,
    useAnimationFrameWithResizeObserver: true,
    scrollToFn(offset, options, instance) {
      // A queued measurement can run after a jump but before its scroll event.
      const pane = instance.scrollElement;
      if (options.adjustments && pane && !canAdjustVirtualScroll(pane, offset)) return;
      elementScroll(offset, options, instance);
    },
    rangeExtractor(range) {
      const indices = defaultRangeExtractor(range);
      // Keep the focused opener mounted while a detail sheet is on top.
      if (pinned >= 0 && !indices.includes(pinned)) indices.push(pinned);
      return indices.sort((a, b) => a - b);
    },
  });
  const Spacer = ordered ? "li" : "div";
  const visible = rows.getVirtualItems();
  let end = margin;
  return <>
    <Spacer aria-hidden="true" ref={(element: HTMLElement | null) => { marker.current = element; }} style={{ height: 0 }} />
    {visible.map(row => {
      const gap = row.start - end;
      end = row.end;
      return <Fragment key={row.key}>
        {gap > 0 && <Spacer aria-hidden="true" style={{ height: gap }} />}
        {children(items[row.index]!, {
          "data-index": row.index,
          ref: rows.measureElement,
          onFocusCapture: () => setFocused(row.key),
          ...(ordered ? { "aria-posinset": row.index + 1, "aria-setsize": items.length } : {}),
        })}
      </Fragment>;
    })}
    <Spacer aria-hidden="true" style={{ height: Math.max(0, rows.getTotalSize() + margin - end) }} />
  </>;
}
