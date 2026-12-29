import { createPortal } from "react-dom";
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import type { InsurancePolicy, MaintenanceItem, MobileRecords, ParkingSession, Trip } from "@shared/types";
import { queryKeys, useWarrantiesQuery } from "../lib/queries.ts";
import { useCarScope } from "../lib/car-scope.ts";
import { daysBetweenIsoDates, todayIso } from "../lib/date.ts";
import { locale, t } from "../lib/i18n.ts";
import { prefersReducedMotion } from "../lib/motion.ts";
import { useMobile } from "./context.ts";
import { currentOsago } from "./DocumentsPolicy.ts";
import { Glyph, MobileSheet } from "./ui.tsx";

interface EventRow { key: string; title: string; meta: string; icon: string; tint: string; open: () => void; when?: string }
const dateFormat = new Intl.DateTimeFormat(locale, { day: "numeric", month: "short", timeZone: "UTC" });
const numberFormat = new Intl.NumberFormat(locale);

// Use both touch and mouse: passive touchstart preserves normal scrolling; only a
// downward gesture from the very top consumes touchmove.
function usePull(open: boolean, onOpen: () => void) {
  const { scrollRef, sheets, platform } = useMobile();
  const ref = useRef<HTMLButtonElement>(null);
  const suppressClick = useRef(false);
  useEffect(() => {
    const button = ref.current;
    const scroller = scrollRef.current;
    if (platform !== "mobile" || !button || !scroller || open || sheets.anySheetOpen) return;
    let drag: { x: number; y: number; id: number; touch: boolean; active: boolean } | null = null;
    const canPull = () => scroller.scrollTop <= 1 && !button.closest("[inert]");
    function reset() {
      drag = null;
      button?.removeAttribute("data-pulling");
      button?.style.removeProperty("--events-pull");
    }
    function move(x: number, y: number, cancelable = true) {
      if (!drag) return false;
      const dx = x - drag.x;
      const dy = y - drag.y;
      if (!drag.active) {
        if (Math.max(Math.abs(dx), Math.abs(dy)) < 6) return false;
        if (!drag.touch) suppressClick.current = true;
        if (!cancelable || !canPull() || dy <= Math.abs(dx) * 1.25) { reset(); return false; }
        drag.active = true;
        button?.setAttribute("data-pulling", "");
      }
      if (!prefersReducedMotion()) {
        button?.style.setProperty("--events-pull", Math.min(80, Math.max(0, dy * .8)) + "px");
      }
      return true;
    }
    function finish(x: number, y: number) {
      const pulled = drag?.active && y - drag.y >= 64 && y - drag.y > Math.abs(x - drag.x) * 1.25 && canPull();
      reset();
      if (pulled) { button?.focus({ preventScroll: true }); onOpen(); }
    }
    function down(event: PointerEvent) {
      if (!event.isPrimary || event.button !== 0) return;
      suppressClick.current = false;
      if (event.pointerType === "touch" || !canPull()) return;
      drag = { x: event.clientX, y: event.clientY, id: event.pointerId, touch: false, active: false };
      button?.setPointerCapture(event.pointerId);
    }
    function pointerMove(event: PointerEvent) { if (drag && !drag.touch && drag.id === event.pointerId) move(event.clientX, event.clientY); }
    function pointerUp(event: PointerEvent) { if (drag && !drag.touch && drag.id === event.pointerId) finish(event.clientX, event.clientY); }
    function touchStart(event: TouchEvent) {
      if (event.touches.length !== 1) { reset(); return; }
      const touch = event.touches[0];
      if (!touch || !button || !canPull() || touch.clientX < 24 || touch.clientX > window.innerWidth - 24 || touch.clientY > button.getBoundingClientRect().bottom) {
        reset();
        return;
      }
      drag = { x: touch.clientX, y: touch.clientY, id: touch.identifier, touch: true, active: false };
    }
    function touchMove(event: TouchEvent) {
      if (!drag?.touch) return;
      const touch = event.touches[0];
      if (!touch || event.touches.length !== 1 || touch.identifier !== drag.id) { reset(); return; }
      if (move(touch.clientX, touch.clientY, event.cancelable)) event.preventDefault();
    }
    function touchEnd(event: TouchEvent) {
      if (!drag?.touch) return;
      const touch = Array.from(event.changedTouches).find(item => item.identifier === drag?.id);
      if (!touch) {
        if (!Array.from(event.touches).some(item => item.identifier === drag?.id)) reset();
        return;
      }
      if (drag.active && event.cancelable) event.preventDefault();
      finish(touch.clientX, touch.clientY);
    }
    button.addEventListener("pointerdown", down);
    button.addEventListener("pointermove", pointerMove);
    button.addEventListener("pointerup", pointerUp);
    button.addEventListener("lostpointercapture", reset);
    scroller.addEventListener("touchstart", touchStart, { passive: true });
    scroller.addEventListener("touchmove", touchMove, { passive: false });
    scroller.addEventListener("touchend", touchEnd, { passive: false });
    scroller.addEventListener("touchcancel", reset);
    return () => {
      reset();
      button.removeEventListener("pointerdown", down);
      button.removeEventListener("pointermove", pointerMove);
      button.removeEventListener("pointerup", pointerUp);
      button.removeEventListener("lostpointercapture", reset);
      scroller.removeEventListener("touchstart", touchStart);
      scroller.removeEventListener("touchmove", touchMove);
      scroller.removeEventListener("touchend", touchEnd);
      scroller.removeEventListener("touchcancel", reset);
    };
  }, [open, onOpen, platform, scrollRef, sheets.anySheetOpen]);
  return { ref, suppressClick };
}

function EventPanel({ events, unread, failed, pending, busy, error, canMark, close, mark, retry }: {
  events: EventRow[]; unread: Set<string>; failed: boolean; pending: boolean; busy: boolean; error: boolean; canMark: boolean;
  close: () => void; mark: (keys: string[]) => void; retry: () => void;
}) {
  return <MobileSheet title={t("Events.events")} className="events-panel" onClose={close} sub={events.length ? unread.size ? t("Events.unread") + unread.size : t("Events.allEventsRead") : undefined}
    footer={unread.size > 0 && canMark ? <button className="btn-primary wide" type="button" disabled={busy} onClick={() => mark([...unread])}>{t("Events.markAllAsRead")}</button> : undefined}>
    <div>
      {pending && <p role="status">{t("Events.loadingEvents")}</p>}
      {failed && <p role="status">{t("Events.couldnTLoadEvents")} <button className="btn-ghost" type="button" onClick={retry}>{t("Events.tryAgain")}</button></p>}
      {error && <p role="alert">{t("Events.couldnTMarkEventsAsRead")}</p>}
      {events.length > 0 ? <div className="notif-list">{events.map(event => <button key={event.key} className={"notif-item" + (unread.has(event.key) ? "" : " read")} type="button" onClick={() => {
        if (canMark && unread.has(event.key)) mark([event.key]);
        close(); event.open();
      }}>
        {unread.has(event.key) && <span className="events-sr">{t("Events.unread2")}</span>}
        <span className="unread" aria-hidden="true" /><span className={"op-ico tint-" + event.tint}><Glyph name={event.icon} /></span>
        <span className="body"><span className="t">{event.title}</span><span className="m">{event.meta}</span></span>
        {event.when && <span className="when">{event.when}</span>}<Glyph name="chevron-right" className="xs events-row-chevron" />
      </button>)}</div> : !pending && !failed && <div className="events-empty"><span><Glyph name="calendar" /></span><strong>{t("Events.noEventsYet")}</strong><p>{t("Events.serviceRemindersAndOtherGarageNotificationsWillAppear")}</p></div>}
    </div>
  </MobileSheet>;
}

export function Events({ records, recordsFailed, recordsPending, retryRecords, parking, trip, policies, items, onOpenDocument }: {
  records?: MobileRecords; recordsFailed: boolean; recordsPending: boolean; retryRecords: () => void;
  parking?: ParkingSession | null; trip?: Trip | null; policies?: InsurancePolicy[]; items?: MaintenanceItem[]; onOpenDocument: (kind: "osago" | "license" | "list" | "inbox") => void;
}) {
  const { platform, navigate, openParking, forms, maintenance, isOnline, isArchived, readOnly, notify } = useMobile();
  const { api, key } = useCarScope();
  const client = useQueryClient();
  const [toolbar, setToolbar] = useState<HTMLElement | null>(null);
  useLayoutEffect(() => {
    setToolbar(platform === "mobile" ? null : document.getElementById("toolbar-events"));
  }, [platform]);
  const [open, setOpen] = useState(false);
  const show = useCallback(() => setOpen(true), []);
  const { ref, suppressClick } = usePull(open, show);
  const today = todayIso();
  // Keys identify the particular due occurrence, not its status or presentation.
  const events: EventRow[] = [];
  for (const item of items ?? []) {
    if (item.status === "ok") continue;
    const detail = item.status === "overdue" ? t("Events.overdue") : t("Events.dueSoon");
    const due = item.dueDate ? dateFormat.format(new Date(item.dueDate)) : item.dueOdometerKm !== null ? numberFormat.format(item.dueOdometerKm) + " " + t("Events.km") : undefined;
    events.push({ key: "maintenance:" + item.id + ":" + (item.dueDate ?? "") + ":" + (item.dueOdometerKm ?? ""), title: item.title, meta: detail, icon: item.kind === "service" ? "wrench" : "doc", tint: item.status === "overdue" ? "fuel" : "amber", when: due, open: () => forms.openMaintenanceItem(item) });
  }
  const warranties = useWarrantiesQuery(isOnline && !isArchived);
  for (const warranty of warranties.data?.items ?? []) {
    if (!warranty.dueSoon || warranty.expired || isArchived) continue;
    const end = warranty.estimatedDate && warranty.estimatedDate < warranty.endDate ? warranty.estimatedDate : warranty.endDate;
    events.push({
      key: "warranty:" + warranty.id + ":" + warranty.endDate + ":" + (warranty.endKm ?? ""),
      title: warranty.title, meta: t("DocumentInbox.expiring"), icon: "shield", tint: "amber",
      when: dateFormat.format(new Date(end)), open: () => onOpenDocument("inbox"),
    });
  }
  const osago = currentOsago(policies, today);
  for (const [kind, day, label] of [["osago", osago?.endDate || records?.osagoExpiry, t("Events.osago")], ["license", records?.licenseExpiry, t("Events.driverSLicense")]] as const) {
    const remaining = day ? daysBetweenIsoDates(today, day) : null;
    if (remaining === null || remaining > 30 || !day) continue;
    events.push({ key: "expiry:" + kind + ":" + day, title: label, meta: remaining < 0 ? t("Events.expired") : t("Events.expiringSoon"), icon: kind === "osago" ? "shield" : "person", tint: kind === "osago" ? "teal" : "violet", when: dateFormat.format(new Date(day)), open: () => onOpenDocument(kind) });
  }
  for (const issue of maintenance.issuesQuery.data?.items ?? []) {
    if (issue.status !== "open") continue;
    events.push({ key: "issue:" + issue.id, title: issue.title, meta: t("Events.openIssue"), icon: "alert", tint: "amber", open: () => forms.openMaintenanceSheet({ kind: "issue", issue }) });
  }
  if (parking) events.push({ key: "parking:" + parking.id, title: parking.spotNote || t("Events.parking"), meta: t("Events.vehicleIsParked"), icon: "parking", tint: "parking", open: openParking });
  if (trip) events.push({ key: "trip:" + trip.id, title: trip.name || t("Events.currentTrip"), meta: t("Events.tripStarted"), icon: "map", tint: "teal", open: () => navigate("road") });
  const mutation = useMutation({
    mutationFn: async (keys: string[]) => {
      for (let offset = 0; offset < keys.length; offset += 200) await api.markEventsRead(keys.slice(offset, offset + 200));
    },
    onSuccess: async (_, keys) => {
      await client.cancelQueries({ queryKey: key(queryKeys.mobileRecords) });
      client.setQueryData<MobileRecords>(key(queryKeys.mobileRecords), current => current && ({ ...current, readEvents: [...new Set([...current.readEvents, ...keys])] }));
      void client.invalidateQueries({ queryKey: key(queryKeys.mobileRecords) });
    },
    onError: () => {
      void client.invalidateQueries({ queryKey: key(queryKeys.mobileRecords) });
      notify(t("Events.couldnTMarkEventsAsRead"));
    },
  });
  const read = new Set(records?.readEvents);
  const marking = new Set(mutation.isPending ? mutation.variables : []);
  const unread = new Set(events.filter(event => records && !read.has(event.key) && !marking.has(event.key)).map(event => event.key));
  const title = events.find(event => unread.has(event.key))?.title ?? (recordsFailed ? t("Events.couldnTLoad") : recordsPending ? isOnline ? t("Events.loading") : t("Events.offline") : t("Events.noNewEvents"));
  const trigger = <button type="button" className={"events-trigger" + (unread.size ? "" : " read")} ref={ref} data-events-trigger="" aria-haspopup="dialog" aria-expanded={open}
    title={title} aria-description={toolbar ? undefined : t("Events.pullDownOrTapToOpen")}
    onClick={event => { if (suppressClick.current && event.detail > 0) { suppressClick.current = false; return; } setOpen(true); }}>
    <Glyph name="bell" />
    <span className={toolbar || (!unread.size && !recordsFailed && isOnline) ? "sr-only" : "events-trigger-summary"}><span className="events-trigger-label">{t("Events.events")}</span>{" "}<span className="events-trigger-title">{title}</span></span>
    {unread.size > 0 && <span className="events-trigger-count"><span className="sr-only">{t("Events.unread")}</span>{unread.size}</span>}
  </button>;
  return <>{toolbar ? createPortal(trigger, toolbar) : trigger}
  {open && <EventPanel events={events} unread={unread} failed={recordsFailed} pending={recordsPending && isOnline} busy={mutation.isPending} error={mutation.isError} canMark={Boolean(records && isOnline && !isArchived && !readOnly && !mutation.isPending)}
    retry={retryRecords} close={() => setOpen(false)} mark={keys => mutation.mutate(keys)} />}</>;
}
