import { useMotion } from "../lib/motion/MotionProvider.tsx";
import { spring } from "../lib/motion/presets.ts";
import { useCallback, useEffect, useId, useRef, useState, type PointerEvent } from "react";
import { Glyph } from "../mobile/Glyph.tsx";
import { t } from "../lib/i18n.ts";
import { isTelegramMiniApp, syncTelegramBackButton, telegramHaptic } from "../lib/telegram.ts";

const sources = ["camera", "voice", "file"] as const;
type Source = typeof sources[number];
const labels = {
  camera: t("App.recordCamera"), voice: t("App.voiceInput"), file: t("App.recordFile"),
};
const radius = 52 * 1.85;
const diagonal = radius / Math.SQRT2;
const centers = { camera: [-radius, 0], voice: [-diagonal, -diagonal], file: [0, -radius] } as const;

function haptic() {
  if (isTelegramMiniApp()) telegramHaptic("selection");
  else if (!window.matchMedia("(prefers-reduced-motion: reduce)").matches) navigator.vibrate?.(12);
}

interface RecordButtonProps {
  disabled: boolean;
  allowSources: boolean;
  freshId: number | null;
  userId: number;
  feedbackVisible: boolean;
  onAdd: () => void;
  label: string;
  service: boolean;
  onSource: (source: Source) => void;
}

export function RecordButton({ disabled, allowSources, freshId, userId, feedbackVisible, onAdd, onSource, label, service }: RecordButtonProps) {
  const m = useMotion();
  const button = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const id = useId();
  const [open, setOpen] = useState(false);
  const [highlight, setHighlight] = useState<Source | null>(null);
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
    if (disabled || !allowSources) dismiss();
  }, [disabled, allowSources, dismiss]);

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

  useEffect(() => {
    if (!open) return;
    menu.current?.querySelector("button")?.focus({ preventScroll: true });
    return syncTelegramBackButton(true, closeMenu, 1);
  }, [open]);

  function closeMenu() {
    dismiss();
    button.current?.focus({ preventScroll: true });
  }

  function reveal() {
    if (disabled || !allowSources || open) return;
    suppressClick.current = true;
    rememberHint();
    setHint(false);
    setOpen(true);
    haptic();
  }

  function choose(source: Source) {
    closeMenu();
    if (disabled || !allowSources) return;
    onSource(source);
  }

  function down(event: PointerEvent<HTMLButtonElement>) {
    if (!event.isPrimary || event.button !== 0) return;
    suppressClick.current = false;
    if (!allowSources || disabled || open) return;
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
    const target = sources.find(key => Math.hypot(dx - centers[key][0], dy - centers[key][1]) <= 32) ?? null;
    if (released) {
      press.current = null;
      setHighlight(null);
      if (target) choose(target);
      else if (Math.hypot(dx, dy) > 40) closeMenu();
    } else if (target !== highlight) {
      setHighlight(target);
      if (target) haptic();
    }
  }

  return (
    <div className="record-trigger" onKeyDown={event => {
      if (open && event.key === "Escape") {
        event.stopPropagation();
        closeMenu();
      } else if (open && ["ArrowDown", "ArrowRight", "ArrowLeft", "ArrowUp", "Tab", "Home", "End"].includes(event.key)) {
        event.preventDefault();
        const buttons = Array.from(menu.current!.querySelectorAll("button"));
        const index = buttons.indexOf(document.activeElement as HTMLButtonElement);
        const step = event.shiftKey || event.key === "ArrowLeft" || event.key === "ArrowUp" ? -1 : 1;
        const next = event.key === "Home" ? 0 : event.key === "End" ? buttons.length - 1 : (index + step + buttons.length) % buttons.length;
        buttons[next]?.focus();
      }
    }}>
      {showHint && <button type="button" className="record-hint" onClick={reveal}>{t("App.recordHint")}</button>}
      {open && <div aria-hidden="true" className="record-scrim" onClick={closeMenu} />}
      <button
        type="button" className="tab-plus" ref={button} data-service-pencil={service || undefined}
        title={allowSources ? label + t("RecordButton.holdToChoose") : label} disabled={disabled}
        aria-label={label} aria-haspopup={allowSources ? "menu" : undefined}
        aria-expanded={allowSources ? open : undefined} aria-controls={open ? id : undefined}
        aria-description={allowSources ? t("App.recordHint") : undefined}
        onPointerDown={down} onPointerMove={event => track(event, false)} onPointerUp={event => track(event, true)}
        onPointerCancel={dismiss} onLostPointerCapture={() => { if (press.current) dismiss(); }}
        onKeyDown={event => {
          if (!open && allowSources && ["ArrowUp", "ArrowDown"].includes(event.key)) {
            event.preventDefault();
            reveal();
          }
        }}
        onContextMenu={event => {
          if (allowSources) {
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
            onAdd();
          }
        }}>
        {m ? <m.Layer>
          <m.span className="record-face" whileTap={disabled ? undefined : { scale: .92 }}
            whileHover={disabled ? undefined : { scale: 1.04 }} transition={spring.bouncy}>
            <m.AnimatePresence mode="wait">
              <m.span key={freshId ?? "compose"} aria-hidden="true"
                initial={{ opacity: 0, rotate: -90, scale: .7 }}
                animate={{ opacity: 1, rotate: 0, scale: 1 }}
                exit={{ opacity: 0, rotate: 90, transition: { duration: .09 } }}
                transition={spring.bouncy}>
                <Glyph name={freshId === null ? "compose" : "check"} />
              </m.span>
            </m.AnimatePresence>
          </m.span>
          {freshId !== null && <m.span className="saved-ring" aria-hidden="true" key={freshId}
            initial={{ opacity: .6, scale: 1 }} animate={{ opacity: 0, scale: 1.45 }} transition={{ duration: .32 }} />}
        </m.Layer> : <Glyph name={freshId === null ? "compose" : "check"} />}
      </button>
      {open && <div className="record-menu" role="menu" ref={menu} id={id} aria-label={label}>
        {sources.map(source => (
          <button key={source} type="button" role="menuitem" tabIndex={-1} aria-label={labels[source]}
            data-source={source === "voice" ? "mic" : source}
            className={highlight === source ? "target" : undefined} onClick={() => choose(source)}>
            <Glyph name={source === "camera" ? "camera" : source === "voice" ? "mic" : "clip"} />
          </button>
        ))}
      </div>}
    </div>
  );
}
