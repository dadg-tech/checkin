import { GlassButton } from "../ui/GlassSurface.tsx";
import { memo, useCallback, useEffect, useId, useRef, useState, type PointerEvent } from "react";
import { Glyph } from "../ui/Icon.tsx";
import { t } from "../lib/i18n.ts";
import { selectionHaptic, syncTelegramBackButton } from "../lib/telegram.ts";
import { captureAnchor } from "../lib/motion/sharedElement.ts";

const sources = ["camera", "voice", "file"] as const;
type Source = typeof sources[number];
type MenuItem = Source | "search";
const labels = {
  camera: t("App.recordCamera"), voice: t("App.voiceInput"), file: t("App.recordFile"), search: t("WorkspaceChrome.searchTheApp"),
};
const icons = { camera: "camera", voice: "mic", file: "clip", search: "search" } as const;
const radius = 52 * 1.85;
const diagonal = radius / Math.SQRT2;
const centers: Partial<Record<MenuItem, readonly [number, number]>> = { camera: [-radius, 0], voice: [-diagonal, -diagonal], file: [0, -radius] };
// Four items need a wider arc, 30 degrees apart. Keep in sync with .record-menu[data-search].
const wideRadius = 52 * 2.4;
const far = wideRadius * Math.sqrt(3) / 2;
const centersWithSearch: typeof centers = {
  camera: [-wideRadius, 0], voice: [-far, -wideRadius / 2], file: [-wideRadius / 2, -far], search: [0, -wideRadius],
};

interface RecordButtonProps {
  compact: boolean;
  disabled: boolean;
  allowSources: boolean;
  freshId: number | null;
  userId: number;
  feedbackVisible: boolean;
  onAdd: () => void;
  label: string;
  service: boolean;
  expense: boolean;
  onSource: (source: Source) => void;
  onSearch?: () => void;
}

export function RecordButton({ compact, disabled, allowSources, freshId, userId, feedbackVisible, onAdd, onSource, onSearch, label, service, expense }: RecordButtonProps) {
  const items: MenuItem[] = [...(allowSources ? sources : []), ...(onSearch ? ["search" as const] : [])];
  const hintText = onSearch ? t("App.recordHintWithSearch") : t("App.recordHint");
  const hasMenu = items.length > 0;
  const ToolButton = compact ? GlassButton : "button";
  const button = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const id = useId();
  const [open, setOpen] = useState(false);
  const [highlight, setHighlight] = useState<MenuItem | null>(null);
  const [hint, setHint] = useState(false);
  const hintKey = `checkin.record-menu.${userId}`;
  const learned = useRef(false);
  const suppressClick = useRef(false);
  const press = useRef<{ id: number; x: number; y: number; timer: number; held: boolean } | null>(null);

  const dismiss = useCallback(() => {
    if (press.current) window.clearTimeout(press.current.timer);
    press.current = null;
    setOpen(false);
    setHighlight(null);
  }, []);

  function rememberHint() {
    learned.current = true;
    try { localStorage.setItem(hintKey, "1"); } catch { /* Session only. */ }
  }

  useEffect(() => {
    if (disabled || !hasMenu) dismiss();
  }, [disabled, hasMenu, dismiss]);

  useEffect(() => {
    if (freshId === null || learned.current || !allowSources) return;
    try { if (localStorage.getItem(hintKey)) return; } catch { /* Session only. */ }
    setHint(true);
  }, [freshId, allowSources, hintKey]);

  const showHint = hint && !disabled && allowSources && !feedbackVisible && !open;
  useEffect(() => {
    if (!showHint) return;
    rememberHint();
    const timer = window.setTimeout(() => setHint(false), 6000);
    return () => window.clearTimeout(timer);
  }, [showHint, hintKey]);

  useEffect(() => {
    window.addEventListener("blur", dismiss);
    return () => {
      window.removeEventListener("blur", dismiss);
      if (press.current) window.clearTimeout(press.current.timer);
    };
  }, [dismiss]);

  const closeMenu = useCallback(() => {
    dismiss();
    button.current?.focus({ preventScroll: true });
  }, [dismiss]);

  useEffect(() => {
    if (!open) return;
    menu.current?.querySelector("button")?.focus({ preventScroll: true });
    return syncTelegramBackButton(true, closeMenu, 1);
  }, [open, closeMenu]);

  function reveal() {
    if (disabled || !hasMenu || open) return;
    suppressClick.current = true;
    rememberHint();
    setHint(false);
    setOpen(true);
    selectionHaptic();
  }

  function choose(source: MenuItem) {
    closeMenu();
    if (disabled) return;
    if (source === "search") return onSearch?.();
    if (!allowSources) return;
    if (button.current) captureAnchor("record-entry", button.current);
    onSource(source);
  }

  function down(event: PointerEvent<HTMLButtonElement>) {
    if (!event.isPrimary || event.button !== 0) return;
    suppressClick.current = false;
    if (!hasMenu || disabled || open) return;
    const { pointerId, clientX, clientY } = event;
    event.currentTarget.setPointerCapture(pointerId);
    press.current = { id: pointerId, x: clientX, y: clientY, held: false, timer: window.setTimeout(() => {
      const current = press.current;
      if (!current) return;
      const rect = button.current!.getBoundingClientRect();
      current.x = rect.left + rect.width / 2;
      current.y = rect.top + rect.height / 2;
      current.held = true;
      reveal();
    }, 400) };
  }

  function track(event: PointerEvent<HTMLButtonElement>, released: boolean) {
    const current = press.current;
    if (!current || event.pointerId !== current.id) return;
    const dx = event.clientX - current.x;
    const dy = (event.clientY - current.y) * (event.currentTarget.closest(".workspace-toolbar") ? -1 : 1);
    if (!current.held) {
      if (Math.hypot(dx, dy) > 12) suppressClick.current = true;
      if (released || suppressClick.current) dismiss();
      return;
    }
    // Use final positions even when the reveal animation is still running.
    const places = onSearch ? centersWithSearch : centers;
    const target = items.find(key => {
      const center = places[key];
      return center && Math.hypot(dx - center[0], dy - center[1]) <= 32;
    }) ?? null;
    if (released) {
      press.current = null;
      setHighlight(null);
      if (target) choose(target);
      else if (Math.hypot(dx, dy) > 40) closeMenu();
    } else if (target !== highlight) {
      setHighlight(target);
      if (target) selectionHaptic();
    }
  }

  return (
    <div className="record-trigger" onKeyDown={event => {
      if (open && event.key === "Escape") {
        event.stopPropagation();
        closeMenu();
      } else if (showHint && event.key === "Escape") {
        event.stopPropagation();
        setHint(false);
        button.current?.focus({ preventScroll: true });
      } else if (open && ["ArrowDown", "ArrowRight", "ArrowLeft", "ArrowUp", "Tab", "Home", "End"].includes(event.key)) {
        event.preventDefault();
        const buttons = Array.from(menu.current!.querySelectorAll("button"));
        const index = buttons.indexOf(document.activeElement as HTMLButtonElement);
        const step = event.shiftKey || event.key === "ArrowLeft" || event.key === "ArrowUp" ? -1 : 1;
        const next = event.key === "Home" ? 0 : event.key === "End" ? buttons.length - 1 : (index + step + buttons.length) % buttons.length;
        buttons[next]?.focus();
      }
    }}>
      {showHint && <button type="button" className="record-hint" onClick={reveal}>{hintText}</button>}
      {open && <div aria-hidden="true" className="record-scrim" onClick={closeMenu} />}
      <ToolButton
        type="button" className="tab-plus" ref={button} data-service-pencil={service || undefined} data-route-opener={onSearch && "search"}
        title={hasMenu ? label + t("RecordButton.holdToChoose") : label} disabled={disabled}
        aria-label={label} aria-haspopup={hasMenu ? "menu" : undefined}
        aria-expanded={hasMenu ? open : undefined} aria-controls={open ? id : undefined}
        aria-description={allowSources ? hintText : undefined}
        onPointerDown={down} onPointerMove={event => track(event, false)} onPointerUp={event => track(event, true)}
        onPointerCancel={dismiss} onLostPointerCapture={() => { if (press.current) dismiss(); }}
        onKeyDown={event => {
          if (!open && hasMenu && ["ArrowUp", "ArrowDown"].includes(event.key)) {
            event.preventDefault();
            reveal();
          }
        }}
        onContextMenu={event => {
          if (hasMenu) {
            event.preventDefault();
            if (!press.current) reveal();
          }
        }}
        onClick={event => {
          if (event.detail && suppressClick.current) return;
          if (open) closeMenu();
          else {
            // Safari doesn't focus tapped buttons. Save the same return target as a keyboard activation.
            event.currentTarget.focus({ preventScroll: true });
            setHint(false);
            if (button.current) captureAnchor("record-entry", button.current);
            onAdd();
          }
        }}>
        <RecordFace freshId={freshId} compact={compact} icon={compact || expense ? "plus" : service ? "wrench" : "compose"} />
      </ToolButton>
      {open && <div className="record-menu" role="menu" data-search={onSearch ? "" : undefined} ref={menu} id={id} aria-label={label}>
        {items.map(source => (
          <button key={source} type="button" role="menuitem" tabIndex={-1} aria-label={labels[source]}
            data-source={source === "voice" ? "mic" : source}
            className={highlight === source ? "target" : undefined} onClick={() => choose(source)}>
            <Glyph name={icons[source]} />
          </button>
        ))}
      </div>}
    </div>
  );
}

const RecordFace = memo(function RecordFace({ freshId, compact, icon }: Pick<RecordButtonProps, "freshId"> & { compact: boolean; icon: "compose" | "wrench" | "plus" }) {
  return <span className="record-face">
    {freshId === null ? (
      compact && icon !== "wrench" ? (
        <svg className="ic ic-sf-compose" width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M12 4H6.5A2.5 2.5 0 0 0 4 6.5v11A2.5 2.5 0 0 0 6.5 20h11a2.5 2.5 0 0 0 2.5-2.5V12" />
          <path d="M18.375 3.625a1.8 1.8 0 0 1 2.546 2.546L12.5 14.59l-3.6.91.91-3.6 8.565-8.275Z" />
        </svg>
      ) : <Glyph name={icon} />
    ) : <>
      <span key={freshId} className="saved-icon" aria-hidden="true"><Glyph name="check" /></span>
      <span className="saved-ring" aria-hidden="true" key={"ring-" + freshId} />
    </>}
  </span>;
});
