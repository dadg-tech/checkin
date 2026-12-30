import { Fragment, lazy, Suspense, useId, useLayoutEffect, useRef, useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import type { CarNote, InsurancePolicy, MaintenanceItem, MobileRecords } from "@shared/types";
import { useCarScope } from "../lib/car-scope.ts";
import { useGarageAccess } from "../lib/garage-access.tsx";
import { daysBetweenIsoDates, isValidIsoDate, todayIso } from "../lib/date.ts";
import { language, locale, t } from "../lib/i18n.ts";
import { queryKeys } from "../lib/queries.ts";
import { useMobile } from "./context.ts";
import { currentOsago } from "./DocumentsPolicy.ts";
import { Glyph, MobileSheet } from "./ui.tsx";
import { useInboundDraftReview } from "./useInboundDraftReview.ts";

const DocumentInbox = lazy(() => import("./DocumentInbox.tsx"));

type DateKind = "osago" | "license";
export type DocumentsRequest = { kind: DateKind | "list" | "inbox" };
const kinds = {
  osago: { title: t("Documents.osago"), short: t("Documents.osago"), icon: "shield", tint: "teal" },
  license: { title: t("Documents.driverSLicense"), short: t("Documents.license"), icon: "license", tint: "violet" },
} as const;
const statuses = { expired: t("Documents.expired"), today: t("Documents.today"), soon: t("Documents.soon") };
const dateFormat = new Intl.DateTimeFormat(locale, { day: "2-digit", month: "2-digit", year: "numeric", timeZone: "UTC" });

function expiry(date: string | null | undefined, unavailable = false) {
  const day = date && isValidIsoDate(date) ? date : null;
  const remaining = day ? daysBetweenIsoDates(todayIso(), day) : null;
  const status: keyof typeof statuses | null = remaining === null ? null : remaining < 0 ? "expired" : remaining === 0 ? "today" : remaining <= 30 ? "soon" : null;
  return { status, remaining, text: day ? t("Documents.until") + " " + dateFormat.format(new Date(day)) : unavailable ? t("Documents.noExpirySet") : t("Documents.setExpiry") };
}

const relativeDays = new Intl.RelativeTimeFormat(language);

function expiryHint(kind: DateKind, days: number | null) {
  if (days === null) return null;
  if (days < 0) return kind === "osago" ? t("Documents.policyExpired") : t("Documents.expired");
  if (days === 0) return t("Documents.expiresToday");
  return t("Documents.expires") + " " + relativeDays.format(days, "day");
}

function policyTitle(policy: InsurancePolicy) {
  return policy.kind === "osago" ? kinds.osago.title : policy.kind === "kasko" ? t("Documents.kasko") : t("Documents.insurancePolicy");
}

function DateEditor({ kind, date, canEdit, onClose }: { kind: DateKind; date: string | null; canEdit: boolean; onClose: () => void }) {
  const { api, key, userId } = useCarScope();
  const { notify } = useMobile();
  const id = useId();
  const hintId = id + "-hint";
  const errorId = id + "-error";
  const [value, setValue] = useState(date ?? "");
  const { remaining, status } = expiry(value);
  const client = useQueryClient();
  const mutation = useMutation({
    mutationFn: (next: string | null) => api.saveDocumentExpiry(kind, next),
    onSuccess: async (_, next) => {
      const filters = kind === "license" ? {
        queryKey: ["account", userId, "car"],
        predicate: ({ queryKey }: { queryKey: readonly unknown[] }) => queryKey.length === 5 && queryKey[4] === queryKeys.mobileRecords[0],
      } : { queryKey: key(queryKeys.mobileRecords), exact: true };
      await client.cancelQueries(filters);
      client.setQueriesData<MobileRecords>(filters, current => current && ({ ...current, [kind === "license" ? "licenseExpiry" : "osagoExpiry"]: next }));
      void client.invalidateQueries(filters);
    },
  });
  const [confirmClear, setConfirmClear] = useState(false);
  async function save(next: string | null) {
    try {
      await mutation.mutateAsync(next);
    } catch { return; }
    onClose();
    notify(next ? t("Documents.expirySaved") : t("Documents.expiryCleared"));
  }
  const canSubmit = !mutation.isPending && isValidIsoDate(value) && value !== (date ?? "");
  const footer = canEdit && date && <button type="button" className="btn-ghost mobile-doc-clear" disabled={mutation.isPending} onClick={() => {
    if (!confirmClear) { setConfirmClear(true); return; }
    setConfirmClear(false);
    void save(null);
  }}>{confirmClear ? t("FamilyAccessSection.confirm") : t("Documents.clearExpiry")}</button>;
  return <MobileSheet title={kinds[kind].title} className="mobile-documents-sheet" onClose={onClose} footer={footer || undefined} busy={mutation.isPending}
    submitAction={canEdit && <button type="submit" className="btn-primary" form={id} disabled={!canSubmit}>{t("Documents.save")}</button>}>
    {canEdit ? <form id={id} className="mobile-document-date grid grid-cols-1 gap-[6px]" onSubmit={event => { event.preventDefault(); if (canSubmit) void save(value); }}>
      <label htmlFor={id + "-expiry"}>
        <span>{t("Documents.expiryDate")}</span>
        <input id={id + "-expiry"} className="input" type="date" min="1950-01-01" max="2100-12-31" value={value}
          onChange={event => { setValue(event.target.value); setConfirmClear(false); if (mutation.isError) mutation.reset(); }} disabled={mutation.isPending} required
          aria-invalid={mutation.isError || undefined}
          aria-describedby={id + "-remaining " + hintId + (mutation.isError ? " " + errorId : "")} />
      </label>
      <p id={id + "-remaining"} className="mobile-expiry-countdown" data-status={status} role="status">{expiryHint(kind, remaining)}</p>
      <p id={hintId}>{t("Documents.onlyTheExpiryDateIsSavedNoNumber")}</p>
      {mutation.isError && <p id={errorId} className="mobile-document-error" role="alert">{t("Documents.couldnTSaveExpiry")}</p>}
    </form> : <p>{expiry(date, true).text} {expiryHint(kind, remaining)}</p>}
  </MobileSheet>;
}

type DocumentPanel = { kind: "list" } | { kind: "inbox" } | { kind: "date"; dateKind: DateKind; fromList: boolean } | { kind: "policy"; policy: InsurancePolicy; fromList: boolean };

export function Documents({ onNote, records, policies, documents, passportPending, passportFailed, request, clearRequest }: {
  onNote: (note: CarNote) => void; records?: MobileRecords; policies?: InsurancePolicy[]; documents: MaintenanceItem[]; passportPending: boolean; passportFailed: boolean; request: DocumentsRequest | null; clearRequest: () => void;
}) {
  const { sheets, forms, isOnline, isArchived, selectedCar } = useMobile();
  const { readOnly, manageCar } = useGarageAccess();
  const { carId, api, key } = useCarScope();
  const client = useQueryClient();
  const [localPanel, setLocalPanel] = useState<DocumentPanel | null>(null);
  const policiesByExpiry = [...(policies ?? [])].sort((a, b) => b.endDate.localeCompare(a.endDate) || b.id - a.id);
  const today = todayIso();
  const osago = currentOsago(policies, today);
  function policyInfo(policy: InsurancePolicy) {
    return policy.startDate > today
      ? { text: t("Documents.startsOn", { date: dateFormat.format(new Date(policy.startDate)) }), status: null, remaining: null }
      : expiry(policy.endDate, true);
  }
  const dates = { osago: osago?.endDate || records?.osagoExpiry, license: records?.licenseExpiry };
  const canEdit = (kind: DateKind) => Boolean(records && isOnline && !readOnly && !isArchived && (kind === "license" || manageCar && !passportFailed && !passportPending));
  const status = (value: ReturnType<typeof expiry>["status"]) => value && <span className={"mobile-doc-status flex-initial min-w-0 ms-auto text-content text-[length:var(--fs-11)] font-[number:var(--weight-semibold)] leading-[1.2] text-end whitespace-normal " + value}>{statuses[value]}</span>;
  const kindPanel = (kind: DateKind, fromList: boolean): DocumentPanel => kind === "osago" && osago ? { kind: "policy", policy: osago, fromList } : { kind: "date", dateKind: kind, fromList };
  const panel: DocumentPanel | null = !request ? localPanel : request.kind === "list" ? { kind: "list" } : request.kind === "inbox" ? { kind: "inbox" } : kindPanel(request.kind, false);
  const policyExpiry = panel?.kind === "policy" ? policyInfo(panel.policy) : null;
  const owner = selectedCar.accessRole === "owner";
  const inboundReview = useInboundDraftReview(carId, panel?.kind === "inbox" && isOnline && owner,
    owner && isOnline && manageCar && !isArchived);
  const mark = useMutation({
    mutationFn: (keys: string[]) => api.markEventsRead(keys),
    onSuccess: async (_, keys) => {
      const queryKey = key(queryKeys.mobileRecords);
      await client.cancelQueries({ queryKey });
      client.setQueryData<MobileRecords>(queryKey, current => current && ({
        ...current, readEvents: [...new Set([...current.readEvents, ...keys])],
      }));
      void client.invalidateQueries({ queryKey });
    },
  });
  const setPanel = (next: DocumentPanel | null) => { clearRequest(); setLocalPanel(next); };
  const listOpener = useRef<HTMLButtonElement | null>(null);
  const returnRow = useRef<string | null>(null);
  const list = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (panel?.kind !== "list" || !returnRow.current) return;
    const frame = requestAnimationFrame(() => {
      list.current?.querySelector<HTMLButtonElement>(`[data-document-row="${returnRow.current}"]`)?.focus();
      returnRow.current = null;
    });
    return () => cancelAnimationFrame(frame);
  }, [panel?.kind]);
  function closeList() {
    const opener = listOpener.current;
    listOpener.current = null;
    setPanel(null);
    requestAnimationFrame(() => {
      if (document.activeElement === document.body) opener?.focus({ preventScroll: true });
    });
  }
  const openKind = (kind: DateKind, fromList: boolean) => setPanel(kindPanel(kind, fromList));
  const closeDetail = () => {
    if (!panel || panel.kind === "list" || panel.kind === "inbox" || !panel.fromList) return setPanel(null);
    returnRow.current = panel.kind === "date" ? panel.dateKind : `policy-${panel.policy.id}`;
    setPanel({ kind: "list" });
  };
  const passportAction = () => { setPanel(null); sheets.handleOpenCarSheet("passport"); };

  function row(title: string, text: string, icon: string, tint: string, value: ReturnType<typeof expiry>["status"], onOpen: () => void, rowKey?: string) {
    return <button className="r-row" type="button" data-document-row={rowKey} onClick={onOpen}><span className={"op-ico tint-" + tint}><Glyph name={icon} /></span><div className="r-main"><div className="r-title">{title}</div>{text && <div className="r-meta">{text}</div>}</div>{status(value)}<Glyph name="chevron-right" className="sm chev" /></button>;
  }
  const dateRow = (kind: DateKind) => {
    const info = kind === "osago" && osago ? policyInfo(osago) : expiry(dates[kind], !canEdit(kind));
    return row(kinds[kind].title, info.text, kinds[kind].icon, kinds[kind].tint, info.status, () => openKind(kind, true), kind === "osago" && osago ? `policy-${osago.id}` : kind);
  };

  return <>
    <section className="auto-section mobile-documents" aria-labelledby="mobile-documents-title">
      <div className="auto-section-title"><h2 id="mobile-documents-title">{t("Documents.documents")}</h2><button type="button" data-documents="" onClick={event => { listOpener.current = event.currentTarget; setPanel({ kind: "list" }); }}>{t("Documents.all")} <Glyph name="chevron-right" className="sm" /></button></div>
      <div className="mobile-doc-cards grid grid-cols-2 gap-2">{(["osago", "license"] as const).map(kind => {
        const info = kind === "osago" && osago ? policyInfo(osago) : expiry(dates[kind], !canEdit(kind));
        const isValid = Boolean(dates[kind]) && !info.status && !(kind === "osago" && osago && osago.startDate > today);
        return <button className="mobile-doc-card grid content-start gap-1 min-w-0" data-valid={isValid || undefined} data-empty={!dates[kind] && canEdit(kind) || undefined} type="button" key={kind} data-document-expiry={kind === "osago" && osago ? undefined : kind} onClick={event => { listOpener.current = event.currentTarget; openKind(kind, false); }}>
          <span className="mobile-doc-card-top flex items-center gap-1 min-w-0"><span className={"op-ico tint-" + kinds[kind].tint}><Glyph name={kinds[kind].icon} /></span>{status(info.status)}<Glyph name={!dates[kind] && canEdit(kind) ? "plus" : "chevron-right"} className="sm mobile-doc-arrow" /></span>
          <strong>{kinds[kind].short}</strong><span className="mobile-doc-card-date text-secondary text-caption leading-[1.25] wrap-anywhere tabular-nums">{info.text}</span>
        </button>;
      })}</div>
      <button className="auto-row" type="button" data-documents-inbox="" onClick={event => { listOpener.current = event.currentTarget; setPanel({ kind: "inbox" }); }}>
        <Glyph name="doc" /><span>{t("Documents.inbox")}</span><Glyph name="chevron-right" className="sm" />
      </button>
    </section>
    {panel?.kind === "list" && <MobileSheet title={t("Documents.documents")} onClose={closeList} className="mobile-documents-sheet">
      <div ref={list} className="mobile-documents-list">
        <section><h3>{t("Documents.driver")}</h3><div className="r-list mobile-flat-list">{dateRow("license")}</div></section>
        <section><h3>{t("Documents.vehicle")}</h3><div className="r-list mobile-flat-list">
          {dateRow("osago")}
          {policiesByExpiry.filter(policy => policy.id !== osago?.id).map(policy => {
            const info = policyInfo(policy);
            return <Fragment key={"policy-" + policy.id}>{row(policyTitle(policy), [policy.company, info.text].filter(Boolean).join(" · "), "shield", "teal", info.status, () => setPanel({ kind: "policy", policy, fromList: true }), `policy-${policy.id}`)}</Fragment>;
          })}
          {documents.map(item => {
            const info = expiry(item.dueDate, true);
            return <Fragment key={"item-" + item.id}>{row(item.title, info.text, "doc", "violet", info.status, () => {
              setPanel(null);
              forms.openMaintenanceItem(item);
            })}</Fragment>;
          })}
          {row(t("Documents.vehicleCard"), "", "car", "teal", null, passportAction)}
          {passportFailed && <p className="py-2 text-danger text-caption" role="alert">{t("Documents.couldnTLoadPolicies")}</p>}
        </div></section>
      </div>
    </MobileSheet>}
    {panel?.kind === "inbox" && <MobileSheet title={t("Documents.inbox")} onClose={closeList} className="mobile-documents-sheet">
      <div ref={list} className="mobile-documents-list">
        {records ? <Suspense fallback={<p className="mobile-empty" role="status">{t("Events.loading")}</p>}>
          <DocumentInbox inbound={inboundReview} mark={mark} records={records} onNote={onNote} close={closeList} />
        </Suspense> : <p className="mobile-empty" role="status">{t("Events.loading")}</p>}
      </div>
    </MobileSheet>}
    {panel?.kind === "date" && <DateEditor key={panel.dateKind} kind={panel.dateKind} date={dates[panel.dateKind] ?? null} canEdit={canEdit(panel.dateKind)} onClose={closeDetail} />}
    {panel?.kind === "policy" && policyExpiry && <MobileSheet title={policyTitle(panel.policy)} sub={panel.policy.company} className="mobile-documents-sheet" onClose={closeDetail}
      footer={<button type="button" className="btn-primary wide" onClick={passportAction}>{t("Documents.openVehicleCard")}</button>}>
      <div className="mobile-documents-list"><div className="r-list mobile-flat-list">
        {panel.policy.policyNumber && <div className="r-row"><div className="r-main"><div className="r-title">{t("Documents.policyNumber")}</div><div className="r-meta">{panel.policy.policyNumber}</div></div></div>}
        <div className="r-row"><div className="r-main"><div className="r-title">{policyExpiry.text}</div>{panel.policy.startDate > today && <div className="r-meta">{expiry(panel.policy.endDate, true).text}</div>}{policyExpiry.remaining !== null && policyExpiry.remaining > 0 && <div className="r-meta">{expiryHint("osago", policyExpiry.remaining)}</div>}</div>{status(policyExpiry.status)}</div>
        {panel.policy.notes && <p className="home-note-text">{panel.policy.notes}</p>}
      </div></div>
    </MobileSheet>}
  </>;
}
