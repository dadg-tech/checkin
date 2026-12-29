import { Fragment, useRef, useState, type ReactNode } from "react";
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
  const drag = useRef<Block | null>(null);
  const hold = useLongPress(() => { selectionHaptic(); onEdit(true); });
  if (platform !== "mobile") return defaults.map(id => <Fragment key={id}>{blocks[id]}</Fragment>);
  const visible = order.filter(id => blocks[id]);
  function move(id: Block, target: Block | undefined) {
    if (!target || target === id) return;
    const next = [...order];
    next.splice(order.indexOf(id), 1);
    next.splice(order.indexOf(target), 0, id);
    setOrder(next);
    selectionHaptic();
    try { localStorage.setItem(key, JSON.stringify(next)); } catch { /* Keep the in-memory order. */ }
  }
  return <>
    {visible.map(id => <div key={id} className="garage-block" {...hold}>{blocks[id]}</div>)}
    {editing && <MobileSheet title={t("Home.arrange")} onClose={() => { drag.current = null; setDragging(null); onEdit(false); }}>
      <div className="garage-order" role="list">
        {visible.map((id, index) => <div key={id} data-block={id} data-dragging={dragging === id ? "" : undefined} role="listitem">
          <span>{labels[id]}</span>
          <button type="button" disabled={!index} aria-label={labels[id] + " · " + t("Home.up")} onClick={() => move(id, visible[index - 1])}><Glyph name="chevron-down" /></button>
          <button type="button" disabled={index === visible.length - 1} aria-label={labels[id] + " · " + t("Home.down")} onClick={() => move(id, visible[index + 1])}><Glyph name="chevron-down" /></button>
          <span className="garage-grip" aria-hidden="true" onPointerDown={event => {
            if (event.button !== 0 || !event.isPrimary) return;
            event.currentTarget.setPointerCapture(event.pointerId);
            drag.current = id;
            setDragging(id);
          }} onPointerMove={event => {
            if (drag.current !== id || !event.currentTarget.hasPointerCapture(event.pointerId)) return;
            const row = document.elementFromPoint(event.clientX, event.clientY)?.closest("[data-block]");
            move(id, visible.find(item => item === row?.getAttribute("data-block")));
          }} onLostPointerCapture={() => { drag.current = null; setDragging(null); }} />
        </div>)}
      </div>
    </MobileSheet>}
  </>;
}
