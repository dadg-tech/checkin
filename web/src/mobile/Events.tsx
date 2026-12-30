import { GlassButton } from "../ui/GlassSurface.tsx";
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
import { useHorizontalSwipe } from "./useHorizontalSwipe.ts";
import { usePull } from "./usePull.ts";
import { useMobile } from "./context.ts";
import type { DocumentsRequest } from "./Documents.tsx";
import { currentOsago } from "./DocumentsPolicy.ts";
import { Glyph, MobileSheet } from "./ui.tsx";

interface EventRow { key: string; title: string; meta: string; icon: string; tint: string; open: () => void; when?: string }
const dateFormat = new Intl.DateTimeFormat(locale, { day: "numeric", month: "short", timeZone: "UTC" });
const dateWithYear = new Intl.DateTimeFormat(locale, { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });

function EventPanel({ events, unread, failed, pending, offline, retrying, error, canMark, saving, close, markAll, undo, retry }: {
  events: EventRow[]; unread: Set<string>; failed: boolean; pending: boolean; offline: boolean; retrying: boolean; error: boolean; canMark: boolean;
  saving: boolean;
  close: (key?: string) => void; markAll: () => void; undo?: () => void; retry: () => void;
}) {
  const complete = !pending && !failed && !offline;
  const sub = unread.size ? t("Events.unread") + unread.size : complete && events.length && !undo && !saving ? t("Events.allEventsRead") : undefined;
  return <MobileSheet title={t("Events.events")} className="events-panel" onClose={() => close()} sub={sub}
    footer={canMark && (undo || unread.size > 0) ? <button className="events-mark-read w-full min-h-tap rounded-(--r-control)" type="button" onClick={undo ?? markAll}>
      {undo ? t("Service.undo") : t("Events.markAllAsRead2")}
    </button> : undefined}>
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
  </MobileSheet>;
}

function EventBanner({ event, dismiss, activate }: { event: EventRow; dismiss: () => void; activate: () => void }) {
  const swipe = useHorizontalSwipe(true, dismiss, false, "row");
  const mouseStartY = useRef<number | null>(null);
  const [paused, setPaused] = useState(false);
  useEffect(() => {
    if (paused) return;
    const timer = window.setTimeout(dismiss, 4500);
    return () => window.clearTimeout(timer);
  }, [dismiss, paused]);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") dismiss(); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [dismiss]);

  return <div className="event-banner absolute inset-x-0 top-full flex items-center gap-2 shadow-control"
    {...swipe}
    onMouseEnter={() => setPaused(true)}
    onMouseLeave={() => setPaused(false)}
    onFocus={() => setPaused(true)}
    onBlur={() => setPaused(false)}
    onPointerDown={e => {
      swipe.onPointerDown(e);
      mouseStartY.current = e.pointerType === "mouse" && e.button === 0 ? e.clientY : null;
    }}
    onPointerCancel={() => { mouseStartY.current = null; }}
    onPointerUp={e => {
      if (mouseStartY.current !== null && mouseStartY.current - e.clientY >= 24) dismiss();
      mouseStartY.current = null;
    }}>
    <button type="button" className="flex min-w-0 flex-1 items-center gap-3 text-start bg-transparent border-0 p-0 text-inherit cursor-pointer" onClick={activate}>
      <Glyph name="bell" />
      <span role="status" className="min-w-0">
        <strong className="block truncate text-label-copy">{event.title}</strong>
        <small className="block truncate mt-0.5 text-caption text-secondary">{[event.meta, event.when].filter(Boolean).join(" · ")}</small>
      </span>
    </button>
    <button type="button" className="grid size-tap flex-none place-items-center rounded-circle bg-transparent border-0 text-secondary cursor-pointer" aria-label={t("Composer.close")} onClick={dismiss}>
      <Glyph name="close" className="sm" />
    </button>
  </div>;
}

type EventSource = { isLoading: boolean; isError: boolean; isPaused: boolean; isFetching: boolean; refetch: () => Promise<unknown> };

export function Events({ sources, records, parking, trip, policies, items, onOpenDocument }: {
  sources: EventSource[]; records?: MobileRecords;
  parking?: ParkingSession | null; trip?: Trip | null; policies?: InsurancePolicy[]; items?: MaintenanceItem[]; onOpenDocument: (request: DocumentsRequest) => void;
}) {
  const { platform, navigate, openParking, forms, maintenance, isOnline, isArchived, notify } = useMobile();
  const { canWriteNonFuel } = useGarageAccess();
  const { api, key } = useCarScope();
  const client = useQueryClient();
  const [toolbar, setToolbar] = useState<HTMLElement | null>(null);
  useLayoutEffect(() => {
    setToolbar(platform === "mobile" ? null : document.getElementById("toolbar-events"));
  }, [platform]);
  const [open, setOpen] = useState(false);
  const show = useCallback(() => setOpen(true), []);
  const ref = useRef<HTMLButtonElement>(null);
  const suppressClick = usePull(ref, !open, show, "events");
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
    events.push({ key: "maintenance:" + item.id + ":" + (item.dueDate ?? "") + ":" + (item.dueOdometerKm ?? ""), title: item.title, meta: detail, icon: item.kind === "service" ? "wrench" : "doc", tint: item.status === "overdue" ? "fuel" : "amber", when: due, open: () => forms.openMaintenanceItem(item) });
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
      title: warranty.title, meta: t("DocumentInbox.expiring"), icon: "shield", tint: "amber",
      when: eventDate(end), open: () => onOpenDocument({ kind: "inbox", warrantyId: warranty.id }),
    });
  }
  const osago = currentOsago(policies, today);
  for (const [kind, day, label] of [["osago", osago?.endDate || records?.osagoExpiry, t("Events.osago")], ["license", records?.licenseExpiry, t("Events.driverSLicense")]] as const) {
    const remaining = day ? daysBetweenIsoDates(today, day) : null;
    if (remaining === null || remaining > 30 || !day) continue;
    const meta = remaining < 0 ? t("Events.expired") : remaining === 0 ? t("Documents.today") : t("Events.expiringSoon");
    events.push({ key: "expiry:" + kind + ":" + day, title: label, meta, icon: kind === "osago" ? "shield" : "person", tint: kind === "osago" ? "teal" : "violet", when: eventDate(day), open: () => onOpenDocument({ kind }) });
  }
  for (const issue of maintenance.issuesQuery.data?.items ?? []) {
    if (issue.status !== "open") continue;
    events.push({
      key: "issue:" + issue.id, title: issue.title, meta: t("Events.openIssue"), icon: "alert", tint: "amber",
      when: eventDate(issue.reportedDate), open: () => forms.openMaintenanceSheet({ kind: "issue", issue }),
    });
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
  const seen = useRef<Set<string> | null>(null);
  const [bannerKey, setBannerKey] = useState<string | null>(null);
  const dismiss = useCallback(() => setBannerKey(null), []);
  useLayoutEffect(() => {
    if (!records || offline || pending || failures.length) return;
    const previous = seen.current;
    const fresh = previous && events.find(event => unread.has(event.key) && !previous.has(event.key));
    const known = previous ?? new Set<string>();
    for (const event of events) known.add(event.key);
    seen.current = known;
    if (open || platform !== "mobile" || isArchived) dismiss();
    else if (fresh) setBannerKey(fresh.key);
    else if (bannerKey && !unread.has(bannerKey)) dismiss();
  });
  const banner = !open && bannerKey && unread.has(bannerKey) ? events.find(event => event.key === bannerKey) : undefined;
  const title = offline ? t("Events.offline") : failures.length ? t("Events.partial") : pending ? t("Events.loading")
    : events.find(event => unread.has(event.key))?.title ?? t("Events.noNewEvents");
  const ToolButton = toolbar ? "button" : GlassButton;
  const trigger = <ToolButton type="button" className={"events-trigger relative z-1 flex flex-none self-center items-center justify-center gap-2 w-[min(100%,246px)] mb-2 min-h-tap" + (unread.size ? "" : " read")} ref={ref} data-events-trigger="" aria-haspopup="dialog" aria-expanded={open}
    title={title} aria-description={toolbar ? undefined : t("Events.pullDownOrTapToOpen")}
    onClick={event => { if (suppressClick.current && event.detail > 0) { suppressClick.current = false; return; } setOpen(true); }}>
    <Glyph name={failures.length && !offline ? "alert" : "bell"} />
    {platform === "mobile"
      ? <span className="events-trigger-label">{t("Events.events")}<span className="sr-only"> {title}</span></span>
      : <span className="sr-only">{t("Events.events")} {title}</span>}
    {unread.size > 0 && <span className="events-trigger-count flex-none min-w-[18px] px-[5px] py-0.5 rounded-control bg-(--accent-soft) text-content text-[length:var(--fs-11)] tabular-nums leading-[1.2] text-center"><span className="sr-only">{t("Events.unread")}</span>{unread.size}</span>}
  </ToolButton>;
  return <>{toolbar ? createPortal(trigger, toolbar) : trigger}
  {banner && <EventBanner key={banner.key} event={banner} dismiss={dismiss} activate={() => {
    dismiss();
    if (canMark) mutation.mutate([banner.key]);
    banner.open();
  }} />}
  {open && <EventPanel events={events} unread={unread} failed={failures.length > 0} pending={pending} offline={offline} error={readInterrupted || mutation.isError} canMark={canMark} saving={mutation.isPending}
    retrying={failures.some(query => query.isFetching)} retry={() => failures.forEach(query => void query.refetch())} close={closeEvents}
    markAll={() => { setReadInterrupted(false); mutation.reset(); setPendingRead([...unread]); }}
    undo={pendingRead.length ? () => setPendingRead([]) : undefined} />}</>;
}
