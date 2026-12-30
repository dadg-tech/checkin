import { tabbable } from "tabbable";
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
import { Drawer } from "vaul";
import { GlassSurface } from "./GlassSurface.tsx";
import { SheetHost, SheetPresence } from "../components/SheetHost.ts";
import { Icon } from "../components/Icons.tsx";
import { selectionHaptic } from "../lib/telegram.ts";
import { resistance, shouldCommit, trackMotion } from "../lib/gesture.ts";
import { prefersReducedMotion } from "../lib/motion.ts";
import { consumeAnchor, morphFromRect, type SharedElementHandle } from "../lib/motion/sharedElement.ts";

export const SheetNotice = createContext<string | undefined>(undefined);

interface SheetProps {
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

function cycleDialogFocus(event: KeyboardEvent, dialog: HTMLElement) {
  const controls = tabbable(dialog);
  event.preventDefault();
  if (!controls.length) {
    dialog.focus({ preventScroll: true });
    return;
  }
  const index = controls.findIndex(control => control === document.activeElement);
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

  let glyph: "close" | "back" | "check" | null = null;
  let primary = false;
  if (compact && (label === t("DraggableSheet.close") || label === t("DraggableSheet.cancel"))) {
    glyph = "close";
  } else if (side === "left") {
    if (label === t("DraggableSheet.close") || label === t("DraggableSheet.cancel")) {
      glyph = "close";
    } else if (label === t("DraggableSheet.back")) {
      glyph = "back";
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

export function Sheet({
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
}: SheetProps) {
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
  const animation = useRef<Animation | null>(null);
  const morphAnimation = useRef<SharedElementHandle | null>(null);
  const wasOpen = useRef(false);
  const releasing = useRef(false);
  const handleStart = useRef<number | null>(null);
  const vaulReadyAt = useRef(Infinity);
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
    const dismissedBySwipe = releasing.current;
    releasing.current = false;
    const desktop = !mobile && isDesktopModal();
    const stop = () => {
      if (animation.current?.playState === "running") el.style.transform = getComputedStyle(el).transform;
      animation.current?.cancel();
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
      animation.current?.cancel();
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
    const exit = dismissedBySwipe || Math.abs(position) > Math.abs(away)
      ? Math.sign(away) * el.offsetHeight : away;
    const translate = (offset: number) => horizontal ? `translateX(${offset}px)` : `translateY(${offset}px)`;
    const controls = el.animate([
      { transform: translate(matrix ? position : open ? away : 0), opacity: mobile && open ? .5 : 1 },
      { transform: translate(open ? 0 : exit), opacity: mobile && !open ? 0 : 1 },
    ], { duration: open ? 320 : 240, easing: "cubic-bezier(.32,.72,0,1)" });
    el.style.transform = "";
    animation.current = controls;
    const finished = controls.finished.catch(() => undefined);
    if (open && loadingFallback && loadingEnter) loadingEnter.current = finished;
    void finished.then(() => {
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
    animation.current?.cancel();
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
      if (sheetRef.current) returnToRest(sheetRef.current);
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
    if (!gesture || !el || gesture.pointerId !== event.pointerId) {
      if (el && event.type === "pointercancel" && handleStart.current !== null) {
        handleStart.current = null;
        returnToRest(el);
      }
      return;
    }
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
        returnToRest(el);
        selectionHaptic();
        return;
      }
    }
    const flick = gesture.distance > 48 && velocity > 0.65;
    const crossed = gesture.distance >= Math.min(96, el.offsetHeight * 0.3) && velocity > -0.5;
    const direction = fromTop ? -1 : 1;
    const dismiss = mobile ? shouldCommit(direction * gesture.distance, direction * velocity, 64) : crossed || flick;
    if (swipe && event.type === "pointerup" && dismiss) {
      releasing.current = true;
      onClose();
      // A dirty form can keep the sheet open while it asks for confirmation.
      requestAnimationFrame(() => {
        if (!releasing.current || sheetRef.current !== el || drag.current) return;
        releasing.current = false;
        returnToRest(el);
      });
      return;
    }
    returnToRest(el);
  }

  function returnToRest(el: HTMLElement) {
    if (scrimRef.current) {
      scrimRef.current.style.transition = "";
      scrimRef.current.style.opacity = "";
    }
    if (!el.style.transform) return;
    const transform = getComputedStyle(el).transform;
    el.style.transition = "";
    el.style.transform = "";
    if (!prefersReducedMotion() && el.animate) {
      animation.current = el.animate([{ transform }, { transform: "none" }],
        { duration: 320, easing: "cubic-bezier(.32,.72,0,1)" });
    }
  }

  // Maps, top panels and long lists with a resized middle stop have their own
  // coordinate space. Vaul handles ordinary sheets, including dirty forms.
  function pressHandle(event: PointerEvent<HTMLDivElement>) {
    const el = sheetRef.current;
    if (!el || !swipe || !event.isPrimary || event.button !== 0) {
      event.stopPropagation();
      return;
    }
    const available = el.parentElement?.clientHeight ?? 0;
    if (performance.now() < vaulReadyAt.current || fromTop || prefersReducedMotion() || el.hasAttribute("data-medium") ||
        (available >= 480 && el.offsetHeight > available * .68 && !el.querySelector("form"))) {
      event.stopPropagation();
      startDrag(event);
      return;
    }
    event.preventDefault();
    animation.current?.cancel();
    morphAnimation.current?.cancel();
    handleStart.current = event.clientY;
  }

  function releaseHandle(event: PointerEvent<HTMLDivElement>, keepOpen: boolean) {
    const el = sheetRef.current;
    if (!el || handleStart.current == null) return;
    const distance = event.clientY - handleStart.current;
    handleStart.current = null;
    if (distance >= 32 && (!keepOpen || distance >= 64) && swipe && event.type === "pointerup") {
      releasing.current = true;
      onClose();
    }
    requestAnimationFrame(() => {
      if (sheetRef.current !== el || el.dataset.open !== "true" || drag.current || handleStart.current !== null) return;
      releasing.current = false;
      returnToRest(el);
    });
  }

  useEffect(() => {
    const sheet = sheetRef.current;
    if (!open || !rendered || !sheet) return;
    // Vaul ignores the first 500 ms even if our shorter entrance has settled.
    // Let a user interrupt the entrance instead of dropping the first swipe.
    vaulReadyAt.current = performance.now() + 500;
    // Keep an input's autofocus, but never leave focus behind the scrim.
    if (focusOnOpen || !sheet.contains(document.activeElement)) {
      sheet.focus({ preventScroll: true });
    }
  }, [focusOnOpen, open, rendered, viewport]);

  // Radix loops focus between controls. Native dialogs and initial focus
  // on the non-tabbable sheet surface need their own starting point.
  useEffect(() => {
    if (!open) return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Tab" || event.defaultPrevented || event.isComposing || document.querySelector("[data-sheet-child]:not([data-closed])")) return;
      const sheet = sheetRef.current;
      const active = viewport?.querySelectorAll("[role='dialog'][data-open='true']");
      if (!sheet || (active && active[active.length - 1] !== sheet)) return;
      const dialog = document.querySelector<HTMLElement>("dialog[open]");
      if (dialog) cycleDialogFocus(event, dialog);
      else if (document.activeElement === sheet || !sheet.contains(document.activeElement)) cycleDialogFocus(event, sheet);
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [open, viewport]);

  if (!open && !rendered) {
    return null;
  }

  function handleEscape(event: KeyboardEvent) {
    if (event.defaultPrevented) return;
    event.preventDefault();
    if (document.querySelector("[data-sheet-child]:not([data-closed])")) return;
    const dialog = document.querySelector<HTMLDialogElement>("dialog[open]");
    if (dialog) {
      if (dialog.requestClose) dialog.requestClose();
      else if (dialog.dispatchEvent(new Event("cancel", { cancelable: true }))) dialog.close();
      return;
    }
    if (open && !dismissDisabled && !document.querySelector(":popover-open")) {
      // A confirmation mounted by onClose must not receive this same Escape.
      event.stopPropagation();
      onClose();
    }
  }

  const release = { onPointerUp: endDrag, onPointerCancel: endDrag, onLostPointerCapture: endDrag };
  const scrim = <div ref={scrimRef} className={mobile ? "overlay-backdrop" : "sheet-scrim"}
    data-open={open} aria-hidden="true" onClick={dismissDisabled ? undefined : onClose} />;
  const panel = <Drawer.Content asChild forceMount data-vaul-animate="false" data-vaul-custom-container="true"
    onCloseAutoFocus={event => event.preventDefault()} onEscapeKeyDown={handleEscape}>
    <GlassSurface variant="sheet" ref={sheetRef} tabIndex={-1} inert={!open} data-open={open}
      className={mobilePanel ? "overlay-panel panel-sheet " + mobilePanel.className : "ios-sheet"}
      data-form={formLayout ? "" : undefined} aria-hidden={!open} aria-modal="true" aria-labelledby={titleId}>
      {mobilePanel ? <>
        <Drawer.Handle preventCycle className="panel-grab" onPointerDownCapture={pressHandle}
          onPointerMoveCapture={moveDrag} {...release} />
        <div className="panel-head">
          <div><Drawer.Title id={titleId}>{title}</Drawer.Title>{mobilePanel.sub && <div className="sub">{mobilePanel.sub}</div>}</div>
          {leftAction}
          {rightAction}
        </div>
      </> : (
        <div className="sheet-header" data-swipe={swipe || undefined} data-scrolled={bodyScrolled || undefined}
          onPointerDown={startDrag} onPointerMove={moveDrag} {...release}>
          <div className="sheet-nav">
            <div>{enhanceSheetAction(leftAction, "left", compact)}</div>
            <Drawer.Title id={titleId} className="sheet-nav-title">{title}</Drawer.Title>
            <div>{enhanceSheetAction(rightAction, "right", compact)}</div>
          </div>
        </div>
      )}
      {notice && open && <div className="sheet-notice" role="status">{notice}</div>}
      {mobilePanel ? (
        <div className="panel-body" onPointerDown={event => {
          if (!event.isPrimary && drag.current) {
            drag.current = null;
            if (sheetRef.current) returnToRest(sheetRef.current);
            return;
          }
          if (!(event.target as Element).closest("[data-sheet-drag]") || event.currentTarget.scrollTop > 0 ||
              event.clientX < 24 || event.clientX > window.innerWidth - 24 || (window.visualViewport?.scale ?? 1) > 1) return;
          startDrag(event);
        }} onPointerMove={moveDrag} {...release}>{children}</div>
      ) : (
        <div className="sheet-body" tabIndex={focusableBody ? 0 : undefined}
          onScroll={event => setBodyScrolled(event.currentTarget.scrollTop > 8)}>{children}</div>
      )}
      {bottomAction && <div className={mobilePanel ? "panel-foot " + mobilePanel.footerClassName : "sheet-footer"}>{bottomAction}</div>}
    </GlassSurface>
  </Drawer.Content>;
  const sheet = mobilePanel ? (
    <div className={fromTop ? "overlay events-layer" : "overlay"} data-open={open} inert={!open}>{scrim}{panel}</div>
  ) : <>{scrim}<div className="sheet-layer">{panel}</div></>;
  // The workspace owns inert siblings, the keyboard viewport and exit lifetime.
  const drawer = <Drawer.Root open={open} modal={false} handleOnly noBodyStyles repositionInputs={false}
    dismissible={swipe} direction={fromTop ? "top" : "bottom"} closeThreshold={.16}
    onDrag={(_, progress) => {
      const scrim = scrimRef.current;
      if (scrim) {
        scrim.style.transition = "none";
        scrim.style.opacity = String(Math.max(0, 1 - progress));
      }
    }} onRelease={releaseHandle}>
    {sheet}
  </Drawer.Root>;
  return host ? viewport ? createPortal(drawer, viewport) : null : drawer;
}
