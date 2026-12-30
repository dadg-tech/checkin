import { useDrag } from "@use-gesture/react";
import { cycleDialogFocus } from "./cycleDialogFocus.ts";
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
import { SheetHost, SheetPresence } from "../components/SheetHost.ts";
import { Icon } from "./Icon.tsx";
import { selectionHaptic } from "../lib/telegram.ts";
import { resistance, shouldCommit } from "../lib/gesture.ts";
import { prefersReducedMotion } from "../lib/motion.ts";
import { consumeAnchor, morphFromRect, type SharedElementHandle } from "../lib/motion/sharedElement.ts";

export const SheetNotice = createContext<string | undefined>(undefined);

interface SheetProps {
  open: boolean;
  instantOpen?: boolean;
  loadingFallback?: boolean;
  mobilePanel?: {
    className: string;
    sub?: string;
    footerClassName: string;
    registered?: boolean;
    medium?: boolean;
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

interface SheetActionProps {
  type?: string;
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
  } else if (side === "right" && (label === t("DraggableSheet.save") || label === t("DraggableSheet.done") ||
      (compact && action.props.type === "submit"))) {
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

// Close belongs on the left of every phone sheet, whichever slot the caller used.
function isDismiss(action: ReactNode) {
  if (!isValidElement<SheetActionProps>(action)) return false;
  const label = action.props.children;
  return label === t("DraggableSheet.close") || label === t("DraggableSheet.cancel");
}

export function Sheet({
  open: requestedOpen,
  instantOpen = false,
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
  const bodyId = useId();
  const notice = useContext(SheetNotice);
  const [rendered, setRendered] = useState(open);
  const [bodyScrolled, setBodyScrolled] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const sheetRef = useRef<HTMLDivElement | null>(null);
  if (!open && bodyScrolled) {
    setBodyScrolled(false);
  }
  if (!rendered && expanded) setExpanded(false);
  const animation = useRef<Animation | null>(null);
  const morphAnimation = useRef<SharedElementHandle | null>(null);
  const wasOpen = useRef(false);
  const releasing = useRef(false);
  const handleStart = useRef<number | null>(null);
  const handleMoved = useRef(false);
  const vaulReadyAt = useRef(Infinity);
  const drag = useRef<{
    offset: number;
    height: number;
    limit: number;
    region: "body" | "header" | "grip";
  } | null>(null);
  const wide = viewport?.dataset.layout === "wide";
  const compact = viewport?.dataset.layout === "compact";
  const swapActions = compact && !leftAction && isDismiss(rightAction);
  const swipe = open && swipeToDismiss && !dismissDisabled && !wide;
  const mobile = Boolean(mobilePanel);
  // The registered form already has a modal host, focus restoration and a
  // gesture handler. Reuse them on compact screens during synchronous focus.
  const hostedForm = compact && mobilePanel?.registered;
  const expandable = hostedForm && mobilePanel?.medium;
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
    if (open && !hostedForm) el.removeAttribute("data-medium");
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
    if (morphAnchor && !instantOpen) {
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
    if ((open && (instantOpen || handoff.current)) || prefersReducedMotion() || !el.animate ||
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
  }, [open, instantOpen, formLayout, viewport, loadingFallback, loadingShown, loadingEnter, hasPresence, mobile, fromTop, wide, sharedOriginKey, headerKey, hostedForm]);

  function dismissFromDrag(el: HTMLElement) {
    releasing.current = true;
    onClose();
    // Dirty forms can veto dismissal while asking for confirmation.
    requestAnimationFrame(() => {
      if (!releasing.current || sheetRef.current !== el || drag.current || handleStart.current !== null) return;
      releasing.current = false;
      returnToRest(el);
    });
  }

  // A translated snap point would put the footer and focus targets below the
  // viewport. Resize at rest and animate the change in top position.
  function toggleSize(el: HTMLElement) {
    const height = el.offsetHeight;
    const transform = getComputedStyle(el).transform;
    animation.current?.cancel();
    morphAnimation.current?.cancel();
    const medium = el.toggleAttribute("data-medium");
    if (expandable) setExpanded(!medium);
    if (!prefersReducedMotion()) {
      const previous = transform === "none" ? 0 : new DOMMatrixReadOnly(transform).m42;
      el.style.transform = `translateY(${previous + el.offsetHeight - height}px)`;
    }
    selectionHaptic();
  }

  function resizeFromDrag(el: HTMLElement, distance: number, velocity: number) {
    const height = el.offsetHeight;
    const available = el.parentElement?.clientHeight ?? 0;
    const change = el.hasAttribute("data-medium") ? shouldCommit(-distance, -velocity, 36)
      : available >= 480 && height > available * .68 && distance < height * .43 &&
        shouldCommit(distance, velocity, 48);
    if (!change) return false;
    toggleSize(el);
    return true;
  }

  // The alternate drag regions share one gesture recognizer. Vaul owns the
  // ordinary grip. Window listeners let a drag leave its originating region.
  const bindDrag = useDrag(({ movement: [x, y], velocity, direction, last, event, canceled, touches }) => {
    const gesture = drag.current;
    const el = sheetRef.current;
    if (!gesture || !el) return;
    if (gesture.region === "grip" && Math.hypot(x, y) >= 8) handleMoved.current = true;
    const horizontal = gesture.region === "body" && Math.abs(x) > Math.max(8, Math.abs(y));
    if (!swipe || horizontal || touches > 1 || canceled || (last && event.type !== "pointerup")) {
      handleMoved.current = true;
      drag.current = null;
      returnToRest(el);
      return;
    }
    if (last) {
      drag.current = null;
      const speed = velocity[1] * direction[1];
      const sign = fromTop ? -1 : 1;
      const resize = gesture.region === "grip" && compact && !fromTop && (expandable || !el.querySelector("form"))
        && resizeFromDrag(el, y, speed);
      const vertical = gesture.region !== "body" || y >= Math.abs(x) * 1.25;
      const threshold = mobile ? 64 : Math.min(96, gesture.height * .3);
      if (!resize && vertical && shouldCommit(sign * y, sign * speed, threshold)) dismissFromDrag(el);
      else returnToRest(el);
      return;
    }
    if (prefersReducedMotion()) return;
    const raw = gesture.offset + y;
    const edge = fromTop ? Math.min(0, raw) : Math.max(gesture.limit, raw);
    const offset = compact ? edge + resistance((raw - edge) * .35, 24) : edge;
    scrimProgress(Math.max(0, (fromTop ? -offset : offset) / gesture.height));
    el.style.transform = `translateY(${offset}px)`;
  }, { pointer: { capture: false, keys: false } });
  const events = bindDrag();

  function scrimProgress(progress: number) {
    const scrim = scrimRef.current;
    if (!scrim) return;
    scrim.style.transition = "none";
    scrim.style.opacity = String(Math.max(0, 1 - progress));
  }

  function startDrag(event: PointerEvent<HTMLElement>, region: "body" | "header" | "grip") {
    const el = sheetRef.current;
    if (!el || !swipe || !event.isPrimary || event.button !== 0 || (!mobile && isDesktopModal()) ||
      (region !== "grip" && (event.target as Element).closest("button, a, input, select, textarea"))) return;
    event.preventDefault();
    handleMoved.current = false;
    handleStart.current = null;
    const transform = getComputedStyle(el).transform;
    const height = Math.max(el.offsetHeight, 1);
    drag.current = {
      region, height, offset: transform === "none" ? 0 : new DOMMatrixReadOnly(transform).m42,
      limit: el.hasAttribute("data-medium") ? height - (el.parentElement?.clientHeight ?? height) : 0,
    };
    animation.current?.cancel();
    morphAnimation.current?.cancel();
    events.onPointerDown?.(event);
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
      startDrag(event, "grip");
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
      dismissFromDrag(el);
    } else {
      returnToRest(el);
    }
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
      if ((event.key !== "Tab" && !(hostedForm && event.key === "Escape")) || event.defaultPrevented || event.isComposing || document.querySelector("[data-sheet-child]:not([data-closed])")) return;
      const sheet = sheetRef.current;
      const active = viewport?.querySelectorAll("[role='dialog'][data-open='true']");
      if (!sheet || (active && active[active.length - 1] !== sheet)) return;
      const dialog = document.querySelector<HTMLElement>("dialog[open]");
      if (event.key === "Escape") {
        if (!dialog) handleEscape(event);
        return;
      }
      if (dialog) cycleDialogFocus(event, dialog);
      else if (hostedForm || document.activeElement === sheet || !sheet.contains(document.activeElement)) cycleDialogFocus(event, sheet);
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [open, viewport, hostedForm, dismissDisabled, onClose]);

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

  const scrim = <div ref={scrimRef} className={(mobile ? "overlay-backdrop" : "sheet-scrim") + (instantOpen && open ? " transition-none!" : "")}
    data-open={open} aria-hidden="true" onClick={dismissDisabled ? undefined : onClose} />;
  const surface = (
    <div ref={sheetRef} role="dialog" tabIndex={-1} inert={!open} data-open={open}
      className={mobilePanel ? "overlay-panel panel-sheet " + mobilePanel.className : "ios-sheet"}
      data-medium={expandable && !expanded ? "" : undefined}
      data-form={formLayout ? "" : undefined} aria-hidden={!open} aria-modal="true" aria-labelledby={titleId}>
      {mobilePanel ? <>
        {expandable ? <button type="button" className="panel-grab" disabled={!swipe}
          aria-label={expanded ? t("ui.collapseSheet") : t("ui.expandSheet")} aria-expanded={expanded} aria-controls={bodyId}
          onPointerDown={event => startDrag(event, "grip")}
          onClick={event => {
            const el = sheetRef.current;
            if (!el || (event.detail && handleMoved.current)) return;
            toggleSize(el);
            returnToRest(el);
          }} /> :
        hostedForm ? <div className="panel-grab" aria-hidden="true" onPointerDown={event => startDrag(event, "grip")} /> :
        <Drawer.Handle preventCycle className="panel-grab" onPointerDownCapture={pressHandle}
          onPointerCancel={() => {
            handleStart.current = null;
            if (sheetRef.current) returnToRest(sheetRef.current);
          }} />}
        <div className="panel-head">
          <div>{hostedForm ? <h2 id={titleId}>{title}</h2> : <Drawer.Title id={titleId}>{title}</Drawer.Title>}{mobilePanel.sub && <div className="sub">{mobilePanel.sub}</div>}</div>
          {leftAction}
          {rightAction}
        </div>
      </> : (
        <div className="sheet-header relative shrink-0" data-swipe={swipe || undefined} data-scrolled={bodyScrolled || undefined}
          onPointerDown={event => startDrag(event, "header")}>
          <div className="sheet-nav grid gap-x-2 items-center">
            <div>{enhanceSheetAction(swapActions ? rightAction : leftAction, "left", compact)}</div>
            <Drawer.Title id={titleId} className="sheet-nav-title">{title}</Drawer.Title>
            <div>{enhanceSheetAction(swapActions ? null : rightAction, "right", compact)}</div>
          </div>
        </div>
      )}
      {notice && open && <div className="sheet-notice flex-none wrap-anywhere" role="status">{notice}</div>}
      {mobilePanel ? (
        <div className="panel-body" id={expandable ? bodyId : undefined} onPointerDown={event => {
          if (!event.isPrimary && drag.current) {
            drag.current = null;
            if (sheetRef.current) returnToRest(sheetRef.current);
            return;
          }
          if (!(event.target as Element).closest("[data-sheet-drag]") || event.currentTarget.scrollTop > 0 ||
              event.clientX < 24 || event.clientX > window.innerWidth - 24 || (window.visualViewport?.scale ?? 1) > 1) return;
          startDrag(event, "body");
        }}>{children}</div>
      ) : (
        <div className="sheet-body" tabIndex={focusableBody ? 0 : undefined}
          onScroll={event => setBodyScrolled(event.currentTarget.scrollTop > 8)}>{children}</div>
      )}
      {bottomAction && <div className={mobilePanel ? "panel-foot " + mobilePanel.footerClassName : "sheet-footer"}>{bottomAction}</div>}
    </div>
  );
  const panel = hostedForm ? surface : <Drawer.Content asChild forceMount data-vaul-animate="false" data-vaul-custom-container="true"
    onCloseAutoFocus={event => event.preventDefault()} onEscapeKeyDown={handleEscape}>
    {surface}
  </Drawer.Content>;
  const sheet = mobilePanel ? (
    <div className={fromTop ? "overlay events-layer" : "overlay"} data-open={open} inert={!open}>{scrim}{panel}</div>
  ) : <>{scrim}<div className="sheet-layer absolute flex items-end justify-center pointer-events-none">{panel}</div></>;
  // The workspace owns inert siblings, the keyboard viewport and exit lifetime.
  const drawer = hostedForm ? sheet : <Drawer.Root open={open} modal={false} handleOnly noBodyStyles repositionInputs={false}
    dismissible={swipe} direction={fromTop ? "top" : "bottom"} closeThreshold={.16}
    onDrag={(_, progress) => scrimProgress(progress)} onRelease={releaseHandle}>
    {sheet}
  </Drawer.Root>;
  return host ? viewport ? createPortal(drawer, viewport) : null : drawer;
}
