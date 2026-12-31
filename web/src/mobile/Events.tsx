import { createPortal } from "react-dom";
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import type { InsurancePolicy, MaintenanceItem, MobileRecords, ParkingSession, Trip } from "@shared/types";
import { queryKeys, useWarrantiesQuery } from "../lib/queries.ts";
import { useCarScope } from "../lib/car-scope.ts";
import { daysBetweenIsoDates, todayIso } from "../lib/date.ts";
import { useGarageAccess } from "../lib/garage-access.tsx";
import { locale, t } from "../lib/i18n.ts";
import { formatOdometerKm } from "../lib/money.ts";
import { isStandaloneMode } from "../infrastructure/browserPlatform.ts";
import { documentSummary, mostUrgent, newNotification, type EventTiming } from "./eventSummary.ts";
import { usePull } from "./usePull.ts";
import { useWorkspaceFeatures, useWorkspaceNavigationContext, useWorkspaceSession } from "./context.ts";
import type { DocumentsRequest } from "./Documents.tsx";
import { currentOsago } from "./DocumentsPolicy.ts";
import { Glyph, MobileSheet } from "./ui.tsx";
import "./EventDrawer.css";

interface EventRow extends EventTiming { title: string; meta: string; icon: string; tint: string; open: () => void; when?: string; summary?: string }
const dateFormat = new Intl.DateTimeFormat(locale, { day: "numeric", month: "short", timeZone: "UTC" });
const dateWithYear = new Intl.DateTimeFormat(locale, { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });

function EventPanel({ events, unread, failed, pending, offline, retrying, error, canMark, saving, close, markAll, undo, retry, standalone }: {
  events: EventRow[]; unread: Set<string>; failed: boolean; pending: boolean; offline: boolean; retrying: boolean; error: boolean; canMark: boolean;
  saving: boolean;
  standalone: boolean;
  close: (key?: string) => void; markAll: () => void; undo?: () => void; retry: () => void;
}) {
  const complete = !pending && !failed && !offline;
  const sub = unread.size ? t("Events.unread") + unread.size : complete && events.length && !undo && !saving ? t("Events.allEventsRead") : undefined;
  const body = (
    <div>
      {offline ? <p role="status">{t("Home.someDataIsUnavailableOffline")}</p>
        : failed ? <p role="status">{t("Events.partial")} <button className="btn-ghost" type="button" disabled={retrying} aria-busy={retrying} onClick={retry}>{t("Events.tryAgain")}</button></p>
        : pending && <p role="status">{t("Events.loadingEvents")}</p>}
      {undo || saving ? <p role="status">{undo ? t("Events.readPending") : t("ServiceForm.saving")}</p>
        : error && <p role="alert">{t("Events.couldnTMarkEventsAsRead")}</p>}
      {events.length > 0 ? <div className="notif-list">{events.map(event => <button key={event.key} className={"notif-item" + (unread.has(event.key) ? "" : " read")} type="button" onClick={() => {
        close(unread.has(event.key) ? event.key : undefined);
        event.open();
      }}>
        {unread.has(event.key) && <span className="events-sr sr-only">{t("Events.unread2")}</span>}
        <span className="unread" aria-hidden="true" /><span className={"op-ico tint-" + event.tint}><Glyph name={event.icon} /></span>
        <span className="body"><span className="t">{event.title}</span><span className="m">{[event.meta, event.when].filter(Boolean).join(" · ")}</span></span>
        <Glyph name="chevron-right" className="xs events-row-chevron text-muted opacity-65" />
      </button>)}</div> : complete && <div className="events-empty grid justify-items-center gap-2 px-2.5 pt-[18px] pb-5 text-center">
        <span className="grid size-[44px] place-items-center rounded-(--radius-sm) bg-(--surface-1) text-secondary"><Glyph name="calendar" /></span>
        <strong>{t("Events.noNewEvents")}</strong>
        <p className="max-w-[29ch] text-secondary text-caption leading-[1.4]">{t("Events.serviceRemindersAndOtherGarageNotificationsWillAppear")}</p>
      </div>}
    </div>
  );
  return <MobileSheet title={t("Events.events")} className={standalone ? "events-panel events-notifications-panel events-panel-full" : "events-panel events-notifications-panel"} onClose={() => close()} sub={sub}
    footer={canMark && (undo || unread.size > 0) ? <button className="events-mark-read w-full min-h-tap rounded-(--r-control)" type="button" onClick={undo ?? markAll}>
      {undo ? t("Service.undo") : t("Events.markAllAsRead2")}
    </button> : undefined}>
    {body}
  </MobileSheet>;
}

function EventDrawer({ events, unread, ready, status, standalone, open, show }: {
  events: EventRow[]; unread: ReadonlySet<string>; ready: boolean; status?: string;
  standalone: boolean; open: boolean; show: () => void;
}) {
  const { scrollRef } = useWorkspaceNavigationContext();
  const { sheets } = useWorkspaceFeatures();
  const drawer = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const suppressClick = usePull(trigger, !open, show, "events");
  const seen = useRef<Set<string> | null>(null);
  const [previewKey, setPreviewKey] = useState<string | null>(null);
  const [paused, setPaused] = useState(false);
  const preview = !open && previewKey && unread.has(previewKey) ? events.find(event => event.key === previewKey) : undefined;
  const event = preview ?? mostUrgent(events);
  const label = event && (event.summary ?? event.title);
  const detail = event && !event.summary ? event.when ?? event.meta : undefined;
  const summary = [label, detail].filter(Boolean).join(" · ");
  const more = events.length > 1 ? t("Events.more", { count: events.length - 1 }) : undefined;

  useLayoutEffect(() => {
    if (!ready) return;
    const fresh = newNotification(events, seen.current, unread);
    seen.current ??= new Set();
    for (const item of events) seen.current.add(item.key);
    if (open || (scrollRef.current?.scrollTop ?? 0) <= 1) {
      if (previewKey) setPreviewKey(null);
    } else if (fresh) {
      setPaused(false);
      setPreviewKey(fresh.key);
    } else if (previewKey && !preview) setPreviewKey(null);
  });

  // The garage disables browser scroll anchoring. Account for the row appearing,
  // disappearing or wrapping without moving the content the user is reading.
  useLayoutEffect(() => {
    const el = drawer.current;
    const scroller = scrollRef.current ?? el?.closest<HTMLElement>(".mobile-scroll");
    if (!el || !scroller) return;
    let height = el.offsetHeight;
    const observer = new ResizeObserver(() => {
      const next = el.offsetHeight;
      if (next !== height && scroller.scrollTop > 1) scroller.scrollTop += next - height;
      height = next;
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, [scrollRef]);

  useEffect(() => {
    const scroller = scrollRef.current;
    if (!previewKey || !scroller || open || sheets.anySheetOpen) return;
    const hide = () => setPreviewKey(null);
    const onScroll = () => { if (scroller.scrollTop <= 1) hide(); };
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") hide(); };
    const timer = paused ? undefined : window.setTimeout(hide, 4500);
    scroller.addEventListener("scroll", onScroll);
    window.addEventListener("keydown", onKey);
    return () => {
      window.clearTimeout(timer);
      scroller.removeEventListener("scroll", onScroll);
      window.removeEventListener("keydown", onKey);
    };
  }, [previewKey, open, paused, scrollRef, sheets.anySheetOpen]);

  return <div ref={drawer} className="event-drawer" data-standalone={standalone || undefined}
    data-empty={!event || undefined} data-preview={!!preview || undefined}>
    <button type="button" className={event ? "events-trigger events-top-strip" : "events-trigger"}
      ref={trigger} data-events-trigger=""
      aria-haspopup="dialog" aria-expanded={open} aria-description={t("Events.pullDownOrTapToOpen")}
      onFocus={() => { if (preview) setPaused(true); }} onBlur={() => setPaused(false)}
      onPointerEnter={e => { if (preview && e.pointerType === "mouse") setPaused(true); }}
      onPointerLeave={e => { if (e.pointerType === "mouse") setPaused(false); }}
      onClick={e => {
        if (suppressClick.current && e.detail > 0) { suppressClick.current = false; return; }
        show();
      }}>
      <span className="sr-only">{t("Events.events")}</span>
      {event && <span className="events-strip-dot" data-urgency={event.urgency} aria-hidden="true" />}
      {!event && <Glyph name="bell" />}
      {event && <span className="events-strip-body">
        {label && <span className="events-strip-title">{label}</span>}
        {detail && <span className="events-strip-date">{detail}</span>}
      </span>}
      {event && events.length > 0 && <span className="events-strip-pill">{more ?? events.length}</span>}
      {status && <span className="sr-only">{status}</span>}
      {unread.size > 0 ? <span className="events-trigger-count sr-only">{t("Events.unread")}{unread.size}</span>
        : !status && <span className="sr-only">{t("Events.noNewEvents")}</span>}
    </button>
    <span role="status" className="sr-only">{preview ? summary : null}</span>
  </div>;
}

type EventSource = { isLoading: boolean; isError: boolean; isPaused: boolean; isFetching: boolean; refetch: () => Promise<unknown> };

export function Events({ sources, records, parking, trip, policies, items, onOpenDocument }: {
  sources: EventSource[]; records?: MobileRecords;
  parking?: ParkingSession | null; trip?: Trip | null; policies?: InsurancePolicy[]; items?: MaintenanceItem[]; onOpenDocument: (request: DocumentsRequest) => void;
}) {
  const { platform, inMiniApp, isOnline, isArchived } = useWorkspaceSession();
  const { navigate, openParking, notify } = useWorkspaceNavigationContext();
  const { forms, maintenance } = useWorkspaceFeatures();
  const { canWriteNonFuel } = useGarageAccess();
  const { api, key } = useCarScope();
  const client = useQueryClient();
  const [toolbar, setToolbar] = useState<HTMLElement | null>(null);
  useLayoutEffect(() => {
    setToolbar(platform === "mobile" ? null : document.getElementById("toolbar-events"));
  }, [platform]);
  const [open, setOpen] = useState(false);
  const show = useCallback(() => setOpen(true), []);
  const standalone = platform === "mobile" && !inMiniApp && isStandaloneMode();
  const today = todayIso();
  function eventDate(day: string) {
    const format = day.slice(0, 4) === today.slice(0, 4) ? dateFormat : dateWithYear;
    return format.format(new Date(day));
  }
  // Keys identify the particular due occurrence, not its status or presentation.
  const events: EventRow[] = [];
  for (const item of items ?? []) {
    if (item.status === "ok") continue;
    const detail = item.status === "overdue" ? t("Events.overdue") : t("Events.dueSoon");
    const due = item.dueDate ? eventDate(item.dueDate) : item.dueOdometerKm !== null ? formatOdometerKm(item.dueOdometerKm) : undefined;
    events.push({
      key: "maintenance:" + item.id + ":" + (item.dueDate ?? "") + ":" + (item.dueOdometerKm ?? ""),
      urgency: item.status, days: item.daysRemaining, title: item.title, meta: detail, when: due,
      icon: item.kind === "service" ? "wrench" : "doc", tint: item.status === "overdue" ? "fuel" : "amber",
      open: () => forms.openMaintenanceItem(item),
    });
  }
  const warranties = useWarrantiesQuery(isOnline && !isArchived);
  const queries = isArchived ? sources : [...sources, warranties];
  const failures = queries.filter(query => query.isError);
  const pending = queries.some(query => query.isLoading);
  const offline = !isOnline || queries.some(query => query.isPaused);
  for (const warranty of warranties.data?.items ?? []) {
    if (!warranty.dueSoon || warranty.expired || isArchived) continue;
    const end = warranty.estimatedDate && warranty.estimatedDate < warranty.endDate ? warranty.estimatedDate : warranty.endDate;
    events.push({
      key: "warranty:" + warranty.id + ":" + warranty.endDate + ":" + (warranty.endKm ?? ""),
      urgency: "due_soon", days: daysBetweenIsoDates(today, end),
      title: warranty.title, meta: t("DocumentInbox.expiring"), icon: "shield", tint: "amber",
      when: eventDate(end), open: () => onOpenDocument({ kind: "inbox", warrantyId: warranty.id }),
    });
  }
  const osago = currentOsago(policies, today);
  for (const [kind, day, label] of [["osago", osago?.endDate || records?.osagoExpiry, t("Events.osago")], ["license", records?.licenseExpiry, t("Events.driverSLicense")]] as const) {
    const remaining = day ? daysBetweenIsoDates(today, day) : null;
    if (remaining === null || remaining > 30 || !day) continue;
    const meta = remaining < 0 ? t("Events.expired") : remaining === 0 ? t("Documents.today") : t("Events.expiringSoon");
    events.push({
      key: "expiry:" + kind + ":" + day, urgency: remaining < 0 ? "overdue" : "due_soon", days: remaining,
      title: label, meta, when: eventDate(day), summary: documentSummary(kind, remaining),
      icon: kind === "osago" ? "shield" : "person", tint: kind === "osago" ? "teal" : "violet",
      open: () => onOpenDocument({ kind }),
    });
  }
  for (const issue of maintenance.issuesQuery.data?.items ?? []) {
    if (issue.status !== "open") continue;
    events.push({
      key: "issue:" + issue.id, urgency: issue.severity, title: issue.title, meta: t("Events.openIssue"), icon: "alert", tint: "amber",
      when: eventDate(issue.reportedDate), open: () => forms.openMaintenanceSheet({ kind: "issue", issue }),
    });
  }
  if (parking) events.push({ key: "parking:" + parking.id, urgency: "activity", title: parking.spotNote || t("Events.parking"), meta: t("Events.vehicleIsParked"), icon: "parking", tint: "parking", open: openParking });
  if (trip) events.push({ key: "trip:" + trip.id, urgency: "activity", title: trip.name || t("Events.currentTrip"), meta: t("Events.tripStarted"), icon: "map", tint: "teal", open: () => navigate("road") });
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
  const [pendingRead, setPendingRead] = useState<string[]>([]);
  const [readInterrupted, setReadInterrupted] = useState(false);
  const canMark = Boolean(records && isOnline && !isArchived && canWriteNonFuel && !mutation.isPending);
  const read = new Set(records?.readEvents);
  const marking = new Set(mutation.isPending ? mutation.variables : canMark ? pendingRead : []);
  const unread = new Set(events.filter(event => records && !read.has(event.key) && !marking.has(event.key)).map(event => event.key));
  const { mutate: markRead } = mutation;
  // The API only adds read keys. Keep the exact batch local until the undo window ends or the panel closes.
  useEffect(() => {
    if (!pendingRead.length) return;
    if (!canMark) {
      setPendingRead([]);
      setReadInterrupted(true);
      return;
    }
    const flush = () => {
      markRead(pendingRead);
      setPendingRead([]);
    };
    const timer = window.setTimeout(flush, 6000);
    window.addEventListener("pagehide", flush);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener("pagehide", flush);
    };
  }, [pendingRead, canMark, markRead]);
  function closeEvents(opened?: string) {
    const keys = opened ? [...pendingRead, opened] : pendingRead;
    if (canMark && keys.length) markRead(keys);
    setPendingRead([]);
    setReadInterrupted(false);
    setOpen(false);
  }
  const status = offline ? t("Events.offline") : failures.length ? t("Events.partial") : pending ? t("Events.loading") : undefined;
  const title = status ?? events.find(event => unread.has(event.key))?.title ?? t("Events.noNewEvents");
  return <>{platform === "mobile" ? <EventDrawer events={events} unread={unread} status={status}
    ready={!!records && !status && !isArchived && !queries.some(query => query.isFetching)}
    standalone={standalone} open={open} show={show} /> : toolbar && createPortal(
    <button type="button" className={"events-trigger relative z-1 flex flex-none self-center items-center justify-center gap-2 min-h-tap" + (unread.size ? "" : " read")}
      data-events-trigger="" aria-haspopup="dialog" aria-expanded={open} title={title} onClick={show}>
      <Glyph name={failures.length && !offline ? "alert" : "bell"} />
      <span className="sr-only">{t("Events.events")} {title}</span>
      {unread.size > 0 && <span className="events-trigger-count flex-none min-w-[18px] px-[5px] py-0.5 rounded-control bg-(--accent-soft) text-content text-[length:var(--fs-11)] tabular-nums leading-[1.2] text-center"><span className="sr-only">{t("Events.unread")}</span>{unread.size}</span>}
    </button>, toolbar)}
  {open && <EventPanel events={events} unread={unread} standalone={standalone} failed={failures.length > 0} pending={pending} offline={offline} error={readInterrupted || mutation.isError} canMark={canMark} saving={mutation.isPending}
    retrying={failures.some(query => query.isFetching)} retry={() => failures.forEach(query => void query.refetch())} close={closeEvents}
    markAll={() => { setReadInterrupted(false); mutation.reset(); setPendingRead([...unread]); }}
    undo={pendingRead.length ? () => setPendingRead([]) : undefined} />}</>;
}
