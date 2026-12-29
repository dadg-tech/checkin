import { t } from "../lib/i18n.ts";
import {
  cloneElement,
  createContext,
  isValidElement,
  useContext,
  useLayoutEffect,
  useEffect,
  useId,
  useRef,
  useState,
  type ReactNode,
  type PointerEvent,
} from "react";
import { createPortal } from "react-dom";
import { SheetHost, SheetPresence } from "./SheetHost.ts";
import { Icon } from "./Icons.tsx";
import { selectionHaptic } from "../lib/telegram.ts";
import { resistance, shouldCommit, trackMotion } from "../lib/gesture.ts";
import { prefersReducedMotion } from "../lib/motion.ts";
import { useMotion } from "../lib/motion/MotionProvider.tsx";
import { animateSheet } from "../lib/motion/sheet.ts";
import { consumeAnchor, morphFromRect, type SharedElementHandle } from "../lib/motion/sharedElement.ts";

export const SheetNotice = createContext<string | undefined>(undefined);

interface DraggableSheetProps {
  open: boolean;
  loadingFallback?: boolean;
  mobilePanel?: {
    className: string;
    sub?: string;
    footerClassName: string;
    registered?: boolean;
    sharedHeaderKey?: string;
  };
  title: string;
  leftAction?: ReactNode;
  rightAction?: ReactNode;
  bottomAction?: ReactNode;
  formLayout?: boolean;
  focusOnOpen?: boolean;
  focusableBody?: boolean;
  dismissDisabled?: boolean;
  swipeToDismiss?: boolean;
  sharedOriginKey?: string;
  onClose: () => void;
  children: ReactNode;
}

function isDesktopModal(): boolean {
  return (
    typeof window !== "undefined" &&
    typeof window.matchMedia === "function" &&
    window.matchMedia("(min-width: 768px) and (pointer: fine)").matches
  );
}

function getTabbableControls(container: HTMLElement): HTMLElement[] {
  const candidates = container.querySelectorAll<HTMLElement>(
    'button:not(:disabled), input:not(:disabled):not([type="hidden"]), select:not(:disabled), textarea:not(:disabled), a[href], audio[controls], video[controls], [tabindex]:not([tabindex="-1"])',
  );
  return Array.from(candidates).filter((el) => {
    if (el.tabIndex < 0 || el.hasAttribute("hidden") || el.closest("[hidden], [inert]")) {
      return false;
    }
    if (el.getClientRects().length === 0) {
      return false;
    }
    return window.getComputedStyle(el).visibility !== "hidden";
  });
}

function cycleDialogFocus(event: KeyboardEvent, dialog: HTMLElement) {
  const controls = getTabbableControls(dialog);
  event.preventDefault();
  if (!controls.length) {
    dialog.focus({ preventScroll: true });
    return;
  }
  const index = controls.indexOf(document.activeElement as HTMLElement);
  const next = event.shiftKey
    ? index <= 0 ? controls.length - 1 : index - 1
    : index < 0 || index === controls.length - 1 ? 0 : index + 1;
  controls[next]?.focus({ preventScroll: true });
}

interface SheetActionProps {
  children?: ReactNode;
  className?: string;
  "aria-label"?: string;
  title?: string;
}

function enhanceSheetAction(action: ReactNode, side: "left" | "right", compact: boolean): ReactNode {
  if (!isValidElement<SheetActionProps>(action) || action.type !== "button") {
    return action;
  }
  const label = typeof action.props.children === "string" ? action.props.children.trim() : "";
  if (!label) return action;

  let glyph: "close" | "previous" | "check" | null = null;
  let primary = false;
  if (compact && (label === t("DraggableSheet.close") || label === t("DraggableSheet.cancel"))) {
    glyph = "close";
  } else if (side === "left") {
    if (label === t("DraggableSheet.close") || label === t("DraggableSheet.cancel")) {
      glyph = "close";
    } else if (label === t("DraggableSheet.back")) {
      glyph = "previous";
    }
  } else if (side === "right" && (label === t("DraggableSheet.save") || label === t("DraggableSheet.done"))) {
    glyph = "check";
    primary = true;
  }
  if (!glyph) return action;

  const existing = action.props.className ?? "";
  const extra = primary ? "sheet-glass-btn sheet-glass-primary" : "sheet-glass-btn";
  return cloneElement(action, {
    className: `${existing} ${extra}`.trim(),
    "aria-label": action.props["aria-label"] ?? label,
    title: action.props.title ?? label,
    children: (
      <>
        <Icon name={glyph} size={18} />
        <span className="sr-only">{label}</span>
      </>
    ),
  });
}

export function DraggableSheet({
  open: requestedOpen,
  loadingFallback = false,
  mobilePanel,
  title,
  leftAction,
  rightAction,
  bottomAction,
  formLayout = false,
  focusOnOpen = false,
  focusableBody = false,
  dismissDisabled = false,
  swipeToDismiss = !formLayout,
  sharedOriginKey,
  onClose,
  children,
}: DraggableSheetProps) {
  const host = useContext(SheetHost);
  const presence = useContext(SheetPresence);
  const open = requestedOpen && (presence?.open ?? true);
  const viewport = host?.viewport;
  const registerOpenSheet = mobilePanel?.registered ? undefined : host?.registerOpenSheet;
  const loadingShown = presence?.loadingShown;
  const loadingEnter = presence?.loadingEnter;
  const hasPresence = presence !== null;
  const onExited = useRef(presence?.onExited);
  const handoff = useRef<boolean | null>(null);
  const scrimRef = useRef<HTMLDivElement>(null);

  useLayoutEffect(() => {
    onExited.current = presence?.open === false ? presence.onExited : undefined;
  }, [presence]);

  useLayoutEffect(() => {
    if (open && viewport) return registerOpenSheet?.();
  }, [open, viewport, registerOpenSheet]);

  const titleId = useId();
  const notice = useContext(SheetNotice);
  const [rendered, setRendered] = useState(open);
  const [bodyScrolled, setBodyScrolled] = useState(false);
  const sheetRef = useRef<HTMLDivElement | null>(null);
  if (!open && bodyScrolled) {
    setBodyScrolled(false);
  }
  const animation = useRef<ReturnType<typeof animateSheet> | null>(null);
  const morphAnimation = useRef<SharedElementHandle | null>(null);
  const wasOpen = useRef(false);
  const releaseVelocity = useRef<number | null>(null);
  const motion = useMotion();
  const generator = useRef(motion?.generateSpring);
  useLayoutEffect(() => { generator.current = motion?.generateSpring; }, [motion]);
  const drag = useRef<{
    pointerId: number;
    start: number;
    startX: number;
    offset: number;
    distance: number;
    sheetHeight: number;
    parentHeight: number;
    medium: boolean;
    motion: ReturnType<typeof trackMotion>;
  } | null>(null);
  const wide = viewport?.dataset.layout === "wide";
  const compact = viewport?.dataset.layout === "compact";
  const swipe = open && swipeToDismiss && !dismissDisabled && !wide;
  const mobile = Boolean(mobilePanel);
  const headerKey = mobilePanel?.sharedHeaderKey;
  const fromTop = mobilePanel?.className.includes("events-panel") ?? false;

  // Commit interrupted positions before reversing direction. An old exit must
  // never unmount a sheet that was reopened while the animation was finishing.
  useLayoutEffect(() => {
    const el = sheetRef.current;
    if (!el) return;
    const opening = open && !wasOpen.current;
    wasOpen.current = open;
    const originKey = headerKey ?? sharedOriginKey;
    const morphAnchor = opening && originKey ? consumeAnchor(originKey) : null;
    drag.current = null;
    if (open) el.removeAttribute("data-medium");
    const scrim = scrimRef.current;
    if (scrim) {
      scrim.style.transition = "";
      scrim.style.opacity = "";
    }
    const velocity = releaseVelocity.current ?? 0;
    releaseVelocity.current = null;
    const desktop = !mobile && isDesktopModal();
    const stop = () => {
      animation.current?.stop();
      animation.current = null;
      morphAnimation.current?.cancel();
      morphAnimation.current = null;
    };
    if (open) {
      handoff.current ??= !loadingFallback && (loadingShown?.current ?? false);
      if (loadingShown) loadingShown.current = loadingFallback;
      scrimRef.current?.toggleAttribute("data-handoff", handoff.current);
    } else {
      handoff.current = null;
    }
    if (morphAnchor) {
      animation.current?.stop();
      animation.current = null;
      el.style.transform = "";
      setRendered(true);
      const header = headerKey && el.querySelector<HTMLElement>(".panel-head");
      morphAnimation.current = morphFromRect(el, morphAnchor, {
        initialOpacity: .85,
        revealHeight: header ? header.offsetTop + header.offsetHeight : undefined,
      });
      return stop;
    }
    if ((handoff.current && open) || prefersReducedMotion() || !el.animate ||
        (!desktop && formLayout && (open || !hasPresence))) {
      el.style.transform = "";
      setRendered(open);
      if (!open) onExited.current?.();
      return stop;
    }
    if (open) setRendered(true);
    const record = mobile && wide && el.classList.contains("mobile-record-sheet");
    const horizontal = record && viewport?.dataset.platform !== "mac";
    const matrix = el.style.transform ? new DOMMatrixReadOnly(getComputedStyle(el).transform) : null;
    const position = matrix ? (horizontal ? matrix.m41 : matrix.m42) : 0;
    const away = record ? horizontal ? 72 : -40 : fromTop ? -24 : wide || desktop ? 12 : mobile ? Math.min(120, el.offsetHeight * .4) : el.offsetHeight;
    const exit = velocity || Math.abs(position) > Math.abs(away)
      ? Math.sign(away) * el.offsetHeight : away;
    const controls = animateSheet(el, matrix ? position : open ? away : 0, open ? 0 : exit, velocity, generator.current, horizontal, mobile);
    animation.current = controls;
    if (open && loadingFallback && loadingEnter) loadingEnter.current = controls.finished;
    void controls.finished.then(() => {
      if (animation.current !== controls) return;
      animation.current = null;
      if (!open) {
        setRendered(false);
        onExited.current?.();
      }
    });
    return stop;
  }, [open, formLayout, viewport, loadingFallback, loadingShown, loadingEnter, hasPresence, mobile, fromTop, wide, sharedOriginKey, headerKey]);

  function startDrag(event: PointerEvent<HTMLDivElement>) {
    if (!swipe || !event.isPrimary || event.button !== 0 || (!mobile && isDesktopModal()) ||
      (event.target as Element).closest("button, a, input, select, textarea")) return;
    const el = sheetRef.current;
    if (!el) return;
    // Keep rapid consecutive swipes from starting native text selection in WebKit.
    event.preventDefault();
    event.currentTarget.setPointerCapture(event.pointerId);

    // A second drag can interrupt the return animation. Preserve the visible offset.
    const transform = getComputedStyle(el).transform;
    const offset = transform === "none" ? 0 : new DOMMatrixReadOnly(transform).m42;
    const sheetHeight = Math.max(el.offsetHeight, 1);
    const parentHeight = el.parentElement?.clientHeight ?? 0;
    const medium = el.hasAttribute("data-medium");
    animation.current?.stop();
    animation.current = null;
    morphAnimation.current?.cancel();
    morphAnimation.current = null;
    if (offset) el.style.transform = `translateY(${offset}px)`;
    const scrim = scrimRef.current;
    if (scrim && !prefersReducedMotion()) {
      scrim.style.transition = "none";
    }
    drag.current = {
      pointerId: event.pointerId, start: event.clientY, startX: event.clientX, offset, distance: 0,
      sheetHeight, parentHeight, medium,
      motion: trackMotion(event.clientY, event.timeStamp),
    };
  }

  function moveDrag(event: PointerEvent<HTMLDivElement>) {
    const gesture = drag.current;
    if (!gesture || gesture.pointerId !== event.pointerId || !swipe) return;
    if (event.currentTarget.classList.contains("panel-body") &&
        Math.abs(event.clientX - gesture.startX) > Math.max(8, Math.abs(event.clientY - gesture.start))) {
      drag.current = null;
      if (event.currentTarget.hasPointerCapture(event.pointerId)) {
        event.currentTarget.releasePointerCapture(event.pointerId);
      }
      if (sheetRef.current) returnToRest(sheetRef.current, 0);
      return;
    }
    gesture.motion.move(event.clientY, event.timeStamp);
    gesture.distance = event.clientY - gesture.start;
    if (prefersReducedMotion() || !sheetRef.current) return;
    const limit = gesture.medium ? gesture.sheetHeight - gesture.parentHeight : 0;
    const raw = gesture.offset + gesture.distance;
    const edge = fromTop ? Math.min(0, raw) : Math.max(limit, raw);
    const offset = compact ? edge + resistance((raw - edge) * .35, 24) : edge;
    const scrim = scrimRef.current;
    if (scrim) {
      scrim.style.opacity = String(Math.max(0, 1 - Math.abs(fromTop ? offset : Math.max(0, offset)) / gesture.sheetHeight));
    }
    sheetRef.current.style.transform = `translateY(${offset}px)`;
  }

  function endDrag(event: PointerEvent<HTMLDivElement>) {
    const gesture = drag.current;
    const el = sheetRef.current;
    if (!gesture || !el || gesture.pointerId !== event.pointerId) return;
    drag.current = null;
    if (event.type === "pointerup" && event.currentTarget.classList.contains("panel-body")) {
      gesture.distance = event.clientY - gesture.start;
      if (gesture.distance < Math.abs(event.clientX - gesture.startX) * 1.25) gesture.distance = 0;
    }
    const velocity = event.type === "pointerup" ? gesture.motion.release(event.timeStamp) : 0;
    // Only long sheets have a middle stop. Short menus and entry forms retain direct dismissal.
    if (swipe && compact && mobile && !fromTop && event.type === "pointerup" &&
        event.currentTarget.classList.contains("panel-grab") && !el.querySelector("form")) {
      const height = el.offsetHeight;
      const available = el.parentElement?.clientHeight ?? 0;
      const medium = el.hasAttribute("data-medium");
      const collapse = !medium && available >= 480 && height > available * .68 &&
        shouldCommit(gesture.distance, velocity, 48) && gesture.distance < height * .43;
      if (collapse || (medium && shouldCommit(-gesture.distance, -velocity, 36))) {
        el.toggleAttribute("data-medium", collapse);
        if (!prefersReducedMotion()) {
          const offset = new DOMMatrixReadOnly(getComputedStyle(el).transform).m42 + el.offsetHeight - height;
          el.style.transform = `translateY(${offset}px)`;
        }
        returnToRest(el, velocity);
        selectionHaptic();
        return;
      }
    }
    const flick = gesture.distance > 48 && velocity > 0.65;
    const crossed = gesture.distance >= Math.min(96, el.offsetHeight * 0.3) && velocity > -0.5;
    const direction = fromTop ? -1 : 1;
    const dismiss = mobile ? shouldCommit(direction * gesture.distance, direction * velocity, 64) : crossed || flick;
    if (swipe && event.type === "pointerup" && dismiss) {
      releaseVelocity.current = velocity;
      onClose();
      // A dirty form can keep the sheet open while it asks for confirmation.
      requestAnimationFrame(() => {
        if (releaseVelocity.current === null || sheetRef.current !== el || drag.current) return;
        releaseVelocity.current = null;
        returnToRest(el, 0);
      });
      return;
    }
    returnToRest(el, velocity);
  }

  function returnToRest(el: HTMLElement, velocity: number) {
    if (scrimRef.current) {
      scrimRef.current.style.transition = "";
      scrimRef.current.style.opacity = "";
    }
    if (!el.style.transform) return;
    if (prefersReducedMotion() || !el.animate) el.style.transform = "";
    else {
      const offset = new DOMMatrixReadOnly(getComputedStyle(el).transform).m42;
      animation.current = animateSheet(el, offset, 0, velocity, generator.current);
    }
  }

  useEffect(() => {
    const sheet = sheetRef.current;
    if (!open || !rendered || !sheet) return;
    // Keep an input's autofocus, but never leave focus behind the scrim.
    if (focusOnOpen || !sheet.contains(document.activeElement)) {
      sheet.focus({ preventScroll: true });
    }
  }, [focusOnOpen, open, rendered, viewport]);

  // Escape closes sheet & Tab focus trap applies to all open modal sheets
  useEffect(() => {
    if (!open) {
      return;
    }
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing) return;
      const openSheets = viewport?.querySelectorAll(":scope > :is(.sheet-layer,.overlay) > [role='dialog'][data-open='true']");
      if (openSheets && openSheets[openSheets.length - 1] !== sheetRef.current) return;
      // A nested native dialog handles its own Escape, while Tab cycles within it.
      const dialog = document.querySelector<HTMLElement>("dialog[open]");
      if (dialog) {
        if (event.key === "Tab") cycleDialogFocus(event, dialog);
        return;
      }
      if (event.key === "Escape") {
        if (document.querySelector(":popover-open")) return;
        event.preventDefault();
        if (!dismissDisabled) {
          onClose();
        }
        return;
      }
      if (event.key === "Tab" && sheetRef.current) {
        const sheet = sheetRef.current;
        const controls = getTabbableControls(sheet);
        const first = controls[0];
        const last = controls.at(-1);
        const active = document.activeElement;
        if (!first || !last) {
          event.preventDefault();
          sheet.focus({ preventScroll: true });
        } else if (
          active === sheet ||
          !sheet.contains(active) ||
          (event.shiftKey ? active === first : active === last)
        ) {
          event.preventDefault();
          (event.shiftKey ? last : first).focus();
        }
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [open, onClose, dismissDisabled, viewport]);

  if (!open && !rendered) {
    return null;
  }

  const sheet = mobilePanel ? (
    <div className={fromTop ? "overlay events-layer" : "overlay"} data-open={open} inert={!open}>
      <div ref={scrimRef} className="overlay-backdrop" aria-hidden="true" onClick={dismissDisabled ? undefined : onClose} />
      <div ref={sheetRef} className={"overlay-panel panel-sheet " + mobilePanel.className}
        role="dialog" aria-modal="true" aria-labelledby={titleId} tabIndex={-1} data-open={open}>
        <div className="panel-grab" aria-hidden="true" onPointerDown={startDrag} onPointerMove={moveDrag}
          onPointerUp={endDrag} onPointerCancel={endDrag} onLostPointerCapture={endDrag} />
        <div className="panel-head">
          <div><h2 id={titleId}>{title}</h2>{mobilePanel.sub && <div className="sub">{mobilePanel.sub}</div>}</div>
          {leftAction}
          {rightAction}
        </div>
        {notice && open && <div className="sheet-notice" role="status">{notice}</div>}
        <div className="panel-body" onPointerDown={event => {
          if (!event.isPrimary && drag.current) {
            drag.current = null;
            if (sheetRef.current) returnToRest(sheetRef.current, 0);
            return;
          }
          if (!(event.target as Element).closest("[data-sheet-drag]") || event.currentTarget.scrollTop > 0 ||
              event.clientX < 24 || event.clientX > window.innerWidth - 24 || (window.visualViewport?.scale ?? 1) > 1) return;
          startDrag(event);
        }} onPointerMove={moveDrag} onPointerUp={endDrag} onPointerCancel={endDrag} onLostPointerCapture={endDrag}>
          {children}
        </div>
        {bottomAction && <div className={"panel-foot " + mobilePanel.footerClassName}>{bottomAction}</div>}
      </div>
    </div>
  ) : (
    <>
      <div
        ref={scrimRef}
        className="sheet-scrim"
        data-open={open}
        aria-hidden="true"
        onClick={dismissDisabled ? undefined : onClose}
      />
      <div className="sheet-layer">
        <div
          ref={sheetRef}
          className="ios-sheet"
          data-form={formLayout ? "" : undefined}
          data-open={open}
          tabIndex={-1}
          role="dialog"
          inert={!open}
          aria-hidden={!open}
          aria-modal="true"
          aria-labelledby={titleId}
        >
          <div
            className="sheet-header"
            data-swipe={swipe || undefined}
            data-scrolled={bodyScrolled || undefined}
            onPointerDown={startDrag}
            onPointerMove={moveDrag}
            onPointerUp={endDrag}
            onPointerCancel={endDrag}
            onLostPointerCapture={endDrag}
          >
            <div className="sheet-nav">
              <div>{enhanceSheetAction(leftAction, "left", compact)}</div>
              <h2 id={titleId} className="sheet-nav-title">
                {title}
              </h2>
              <div>{enhanceSheetAction(rightAction, "right", compact)}</div>
            </div>
          </div>
          {notice && open && <div className="sheet-notice" role="status">{notice}</div>}
          <div
            className="sheet-body"
            tabIndex={focusableBody ? 0 : undefined}
            onScroll={(e) => {
              const next = e.currentTarget.scrollTop > 8;
              if (next !== bodyScrolled) setBodyScrolled(next);
            }}
          >
            {children}
          </div>
          {bottomAction ? <div className="sheet-footer">{bottomAction}</div> : null}
        </div>
      </div>
    </>
  );
  return host ? viewport ? createPortal(sheet, viewport) : null : sheet;
}
