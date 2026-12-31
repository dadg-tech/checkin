import { Fragment, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { t } from "../lib/i18n.ts";
import { selectionHaptic } from "../lib/telegram.ts";
import { useMobile } from "./context.ts";
import { Glyph, MobileSheet } from "./ui.tsx";
import { useLongPress } from "./useLongPress.ts";

const labels = {
  tasks: t("Home.upcomingTasks"),
  summary: t("Home.aboutTheCar2"),
  documents: t("Documents.documents"),
  notes: t("Home.notes"),
  issues: t("Home.issues"),
};
type Block = keyof typeof labels;
const defaults = Object.keys(labels) as Block[];
const SWAP_HYSTERESIS_PX = 6;

function readOrder(key: string) {
  try {
    const saved: unknown = JSON.parse(localStorage.getItem(key) ?? "null");
    if (Array.isArray(saved) && saved.length === defaults.length && defaults.every(id => saved.includes(id))) return saved as Block[];
  } catch { /* Storage may be disabled. */ }
  return defaults;
}

export function GarageOrder({ blocks, editing, onEdit }: {
  blocks: Record<Block, ReactNode>; editing: boolean; onEdit: (value: boolean) => void;
}) {
  const { user, platform } = useMobile();
  const key = "garage-order:" + user.id;
  const [order, setOrder] = useState(() => readOrder(key));
  const [dragging, setDragging] = useState<Block | null>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const orderRef = useRef(order);
  const drag = useRef<{
    id: Block;
    pointerId: number;
    rows: { id: Block; midY: number }[];
    dirty: boolean;
  } | null>(null);
  const hold = useLongPress(() => onEdit(true));

  function measureRows(): { id: Block; midY: number }[] {
    const container = listRef.current;
    if (!container) return [];
    return Array.from(container.querySelectorAll<HTMLElement>("[data-block]")).map((el) => {
      const rect = el.getBoundingClientRect();
      return { id: el.dataset.block as Block, midY: rect.top + rect.height / 2 };
    });
  }

  useLayoutEffect(() => {
    orderRef.current = order;
    if (drag.current) {
      drag.current.rows = measureRows();
    }
  }, [order]);

  if (platform !== "mobile") return defaults.map(id => <Fragment key={id}>{blocks[id]}</Fragment>);
  const visible = order.filter(id => blocks[id]);

  function persist(next: Block[]) {
    try { localStorage.setItem(key, JSON.stringify(next)); } catch { /* Keep the in-memory order. */ }
  }

  function move(id: Block, target: Block | undefined, save = true) {
    if (!target || target === id) return false;
    const current = orderRef.current;
    const from = current.indexOf(id);
    const to = current.indexOf(target);
    if (from < 0 || to < 0) return false;
    const next = [...current];
    next.splice(from, 1);
    next.splice(to, 0, id);
    orderRef.current = next;
    setOrder(next);
    selectionHaptic();
    if (save) persist(next);
    return true;
  }

  function finishDrag(pointerId?: number) {
    const active = drag.current;
    if (!active || (pointerId !== undefined && active.pointerId !== pointerId)) return;
    drag.current = null;
    setDragging(null);
    if (active.dirty) persist(orderRef.current);
  }

  return <>
    {visible.map(id => <div key={id} className="garage-block flow-root select-none" {...(visible.length > 1 ? hold : {})}>{blocks[id]}</div>)}
    {editing && <MobileSheet title={t("Home.arrange")} onClose={() => { finishDrag(); onEdit(false); }}>
      <div ref={listRef} className="garage-order" role="list">
        {visible.map((id, index) => <div key={id} className="flex min-h-[52px] items-center gap-1 px-2 py-1" data-block={id} data-dragging={dragging === id ? "" : undefined} role="listitem">
          <span className="min-w-0 flex-1 wrap-anywhere">{labels[id]}</span>
          <button type="button" disabled={!index} aria-label={labels[id] + " · " + t("Home.up")} onClick={() => move(id, visible[index - 1])}><Glyph name="chevron-down" /></button>
          <button type="button" disabled={index === visible.length - 1} aria-label={labels[id] + " · " + t("Home.down")} onClick={() => move(id, visible[index + 1])}><Glyph name="chevron-down" /></button>
          <span className="garage-grip" aria-hidden="true" onPointerDown={event => {
            if (event.button !== 0 || !event.isPrimary) return;
            if (drag.current) finishDrag();
            event.currentTarget.setPointerCapture(event.pointerId);
            drag.current = { id, pointerId: event.pointerId, rows: measureRows(), dirty: false };
            setDragging(id);
          }} onPointerMove={event => {
            const active = drag.current;
            if (!active || active.id !== id || active.pointerId !== event.pointerId) return;
            const { rows } = active;
            const currentIndex = rows.findIndex(row => row.id === id);
            if (currentIndex < 0) return;
            const y = event.clientY;
            let target: Block | undefined;
            for (let i = 0; i < currentIndex; i++) {
              if (y < rows[i]!.midY - SWAP_HYSTERESIS_PX) {
                target = rows[i]!.id;
                break;
              }
            }
            if (!target) {
              for (let i = rows.length - 1; i > currentIndex; i--) {
                if (y > rows[i]!.midY + SWAP_HYSTERESIS_PX) {
                  target = rows[i]!.id;
                  break;
                }
              }
            }
            if (target && move(id, target, false)) {
              active.dirty = true;
              const nextIds = rows.map(row => row.id);
              const targetIndex = rows.findIndex(row => row.id === target);
              nextIds.splice(currentIndex, 1);
              nextIds.splice(targetIndex, 0, id);
              active.rows = rows.map((row, idx) => ({ id: nextIds[idx]!, midY: row.midY }));
            }
          }} onPointerUp={event => finishDrag(event.pointerId)} onPointerCancel={event => finishDrag(event.pointerId)} onLostPointerCapture={event => finishDrag(event.pointerId)} />
        </div>)}
      </div>
    </MobileSheet>}
  </>;
}
