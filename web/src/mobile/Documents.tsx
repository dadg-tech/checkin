import { Fragment, useId, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import type { InsurancePolicy, MaintenanceItem, MobileRecords } from "@shared/types";
import { useCarScope } from "../lib/car-scope.ts";
import { useGarageAccess } from "../lib/garage-access.tsx";
import { daysBetweenIsoDates, isValidIsoDate, todayIso } from "../lib/date.ts";
import { language, locale, t } from "../lib/i18n.ts";
import { queryKeys, type useCarPassportQuery, type useMobileRecordsQuery } from "../lib/queries.ts";
import { AlertDialog } from "../ui/AlertDialog.tsx";
import { useSheetTelegramBack, useDiscardChanges } from "../ui/useDiscardChanges.tsx";
import { useMobile } from "./context.ts";
import { documentOsagoCoverage } from "./DocumentsPolicy.ts";
import { Glyph, MobileSheet } from "./ui.tsx";
import { DocumentInboxSheet } from "./DocumentInboxSheet.tsx";
import "./DocumentRings.css";

type DateKind = "osago" | "license";
export type DocumentsRequest = { kind: DateKind | "list" } | { kind: "inbox"; warrantyId?: string };
const kinds = {
  osago: { title: t("Documents.osago"), short: t("Documents.osago"), icon: "shield", tint: "teal" },
  license: { title: t("Documents.driverSLicense"), short: t("Documents.license"), icon: "license", tint: "violet" },
} as const;
const statuses = { expired: t("Documents.expired"), today: t("Documents.today"), soon: t("Documents.soon"), gap: t("R5Book.noCurrentPolicy") };
type Deadline = { status: keyof typeof statuses | null; remaining: number | null; text: string };
const dateFormat = new Intl.DateTimeFormat(locale, { day: "2-digit", month: "2-digit", year: "numeric", timeZone: "UTC" });

function expiry(date: string | null | undefined, unavailable = false): Deadline {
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

function DateEditor({ kind, date, canEdit, onClose, queryStatus }: { kind: DateKind; date: string | null; canEdit: boolean; onClose: () => void; queryStatus?: ReactNode }) {
  const { api, key, userId } = useCarScope();
  const { notify, isOnline } = useMobile();
  const id = useId();
  const hintId = id + "-hint";
  const errorId = id + "-error";
  const [value, setValue] = useState(date ?? "");
  const dirty = value !== (date ?? "");
  const { remaining, status } = expiry(canEdit ? value : date);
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
  useSheetTelegramBack(() => setConfirmClear(false), confirmClear);
  const { requestClose, discardDialog } = useDiscardChanges({ dirty, busy: mutation.isPending, onClose });
  async function save(next: string | null) {
    if (!canEdit || !isOnline || mutation.isPending) return;
    try {
      await mutation.mutateAsync(next);
    } catch { return; }
    onClose();
    notify(next ? t("Documents.expirySaved") : t("Documents.expiryCleared"));
  }
  const canSubmit = isOnline && !mutation.isPending && isValidIsoDate(value) && dirty;
  const footer = canEdit && date && <button type="button" className="btn-ghost mobile-doc-clear"
    disabled={!isOnline || mutation.isPending} onClick={() => setConfirmClear(true)}>{t("Documents.clearExpiry")}</button>;
  return <MobileSheet title={kinds[kind].title} className="mobile-documents-sheet" onClose={requestClose} footer={footer || undefined} busy={mutation.isPending}
    submitAction={canEdit && <button type="submit" className="btn-primary" form={id} disabled={!canSubmit}>{t("Documents.save")}</button>}>
    {queryStatus}
    {canEdit ? <form id={id} className="mobile-document-date grid grid-cols-1 gap-[6px]" onSubmit={event => { event.preventDefault(); if (canSubmit) void save(value); }}>
      <label htmlFor={id + "-expiry"}>
        <span>{t("Documents.expiryDate")}</span>
        <input id={id + "-expiry"} className="input" type="date" min="1950-01-01" max="2100-12-31" value={value}
          onChange={event => { setValue(event.target.value); setConfirmClear(false); if (mutation.isError) mutation.reset(); }} disabled={mutation.isPending} required
          aria-invalid={mutation.isError || undefined}
          aria-describedby={id + "-remaining " + hintId + (mutation.isError ? " " + errorId : "")} />
      </label>
      <p id={id + "-remaining"} className="mobile-expiry-countdown" data-status={status} role="status">{expiryHint(kind, remaining)}</p>
      <p id={hintId} role={!isOnline ? "status" : undefined}>{isOnline ? t("Documents.onlyTheExpiryDateIsSavedNoNumber")
        : dirty ? t("Documents.unsavedExpiryOffline") : t("Documents.saveExpiryOffline")}</p>
      {mutation.isError && <p id={errorId} className="mobile-document-error" role="alert">{t("Documents.couldnTSaveExpiry")}</p>}
    </form> : <p>{expiry(date, true).text} {expiryHint(kind, remaining)}</p>}
    {confirmClear && <AlertDialog title={t("Documents.confirmClearExpiry", { document: kinds[kind].title })}
      cancelLabel={t("Documents.keepExpiry")} confirmLabel={t("Documents.clearExpiry")}
      onCancel={() => setConfirmClear(false)} onConfirm={() => { setConfirmClear(false); void save(null); }} />}
    {discardDialog}
  </MobileSheet>;
}

function DeadlineRing({ kind, title, icon, info, onOpen, expiryKey }: {
  kind: DateKind | "plan"; title: string; icon: string; info: ReturnType<typeof expiry>;
  onOpen: (opener: HTMLButtonElement) => void; expiryKey?: DateKind;
}) {
  const { remaining, status, text } = info;
  const days = Math.max(0, Math.min(90, remaining ?? 0));
  return <button type="button" className="deadline-ring" data-kind={kind} data-status={status}
    data-document-expiry={expiryKey} onClick={event => onOpen(event.currentTarget)}>
    <span className="deadline-dial" aria-hidden="true">
      <svg viewBox="0 0 72 72" fill="none" stroke="currentColor" strokeWidth="7">
        <circle cx="36" cy="36" r="31" opacity={remaining === null ? .45 : .16} strokeDasharray={remaining === null ? "4 4" : undefined} />
        {days > 0 && <circle cx="36" cy="36" r="31" pathLength="90" strokeDasharray={days + " 90"}
          strokeLinecap="round" transform="rotate(-90 36 36)" />}
      </svg>
      <Glyph name={icon} />
    </span>
    <strong>{title}</strong>
    <span className="mobile-doc-card-date text-secondary text-caption tabular-nums">{text}</span>
    {status && <span className="deadline-status">{status === "soon" && remaining !== null ? relativeDays.format(remaining, "day") : statuses[status]}</span>}
  </button>;
}

type DocumentPanel = { kind: "list" } | { kind: "inbox"; warrantyId?: string } | { kind: "date"; dateKind: DateKind; fromList: boolean } | { kind: "policy"; policy: InsurancePolicy; fromList: boolean };

export function Documents({ records, passport, documents, request, clearRequest }: {
  records: ReturnType<typeof useMobileRecordsQuery>; passport: ReturnType<typeof useCarPassportQuery>; documents: MaintenanceItem[]; request: DocumentsRequest | null; clearRequest: () => void;
}) {
  const { sheets, forms, maintenance, isArchived } = useMobile();
  const { canWriteNonFuel, manageCar } = useGarageAccess();
  const [localPanel, setLocalPanel] = useState<DocumentPanel | null>(null);
  const policies = passport.data?.insurancePolicies;
  const recordsUnavailable = records.isError || records.isPaused;
  const recordsStatus = recordsUnavailable
    ? t(records.data ? "Documents.cachedExpiryRecords" : "Documents.unavailableExpiryRecords")
    : records.isPending ? t("App.loading") : null;
  const retryRecords = recordsUnavailable && <button type="button" className="btn-ghost min-h-tap"
    disabled={records.isFetching} aria-busy={records.isFetching} onClick={() => void records.refetch()}>{t("App.retry")}</button>;
  const recordsWarning = recordsStatus && <div>
    <p role={recordsUnavailable ? "alert" : "status"}>{recordsStatus}</p>{retryRecords}
  </div>;
  const policyStatus = passport.isError || passport.isPaused && !passport.data
    ? t("Documents.couldnTLoadPolicies") : passport.isPending ? t("App.loading") : null;
  const retryPolicies = policyStatus && !passport.isPending && <button type="button" className="btn-ghost min-h-tap"
    disabled={passport.isFetching} aria-busy={passport.isFetching} onClick={() => void passport.refetch()}>{t("App.retry")}</button>;
  const policiesByExpiry = [...(policies ?? [])].sort((a, b) => b.endDate.localeCompare(a.endDate) || b.id - a.id);
  const today = todayIso();
  const coverage = documentOsagoCoverage(policies, records.data?.osagoExpiry, today);
  const osago = coverage.primary;
  const dates = { osago: coverage.endDate, license: records.data?.licenseExpiry };
  const nextStart = coverage.afterGap
    ? t("Documents.nextPolicyStarts", { date: dateFormat.format(new Date(coverage.afterGap.startDate)) }) : undefined;
  function policyInfo(policy: InsurancePolicy) {
    return policy.startDate > today
      ? { text: t("Documents.startsOn", { date: dateFormat.format(new Date(policy.startDate)) }), status: null, remaining: null }
      : expiry(policy.endDate, true);
  }
  const canEdit = (kind: DateKind) => Boolean(records.data && canWriteNonFuel && !isArchived && (kind === "license" || manageCar && !policyStatus));
  function deadline(kind: DateKind): Deadline {
    if (kind === "osago" && policyStatus) return { text: policyStatus, remaining: null, status: null };
    if (kind === "osago" && nextStart) return { text: nextStart, remaining: null, status: "gap" };
    if (!records.data && recordsStatus && (kind === "license" || !osago)) {
      return { text: recordsStatus, remaining: null, status: null };
    }
    return kind === "osago" && osago ? policyInfo(osago) : expiry(dates[kind], !canEdit(kind));
  }
  const status = (value: ReturnType<typeof expiry>["status"]) => value && <span className={"mobile-doc-status flex-initial min-w-0 ms-auto text-content text-[length:var(--fs-11)] font-[number:var(--weight-semibold)] leading-[1.2] text-end whitespace-normal " + value}>{statuses[value]}</span>;
  const kindPanel = (kind: DateKind, fromList: boolean): DocumentPanel => kind === "osago" && osago ? { kind: "policy", policy: osago, fromList } : { kind: "date", dateKind: kind, fromList };
  const panel: DocumentPanel | null = !request
    ? localPanel?.kind === "date" ? kindPanel(localPanel.dateKind, localPanel.fromList) : localPanel
    : request.kind === "list" ? { kind: "list" } : request.kind === "inbox" ? request : kindPanel(request.kind, false);
  const policyExpiry = panel?.kind === "policy" ? policyInfo(panel.policy) : null;
  const nearest = documents.reduce<MaintenanceItem | undefined>((first, item) =>
    item.dueDate && isValidIsoDate(item.dueDate) && (!first?.dueDate || item.dueDate < first.dueDate) ? item : first, undefined);
  const setPanel = (next: DocumentPanel | null) => { clearRequest(); setLocalPanel(next); };
  const listOpener = useRef<HTMLButtonElement | null>(null);
  const returnRow = useRef<string | null>(null);
  const list = useRef<HTMLDivElement>(null);
  const listVisible = panel?.kind === "list" && !maintenance.maintenanceSheet;
  const directOpener = useRef<HTMLButtonElement>(null);
  const restorePassportFocus = useRef(false);
  useLayoutEffect(() => {
    if (!panel || !restorePassportFocus.current) return;
    const frame = requestAnimationFrame(() => {
      restorePassportFocus.current = false;
      document.querySelector<HTMLButtonElement>("[data-passport-return]")?.focus({ preventScroll: true });
    });
    return () => cancelAnimationFrame(frame);
  }, [panel?.kind]);
  useLayoutEffect(() => {
    if (!listVisible || !returnRow.current) return;
    const frame = requestAnimationFrame(() => {
      const row = list.current?.querySelector<HTMLButtonElement>(`[data-document-row="${returnRow.current}"]`);
      (row ?? list.current?.querySelector<HTMLButtonElement>("[data-passport-return]"))?.focus();
      returnRow.current = null;
    });
    return () => cancelAnimationFrame(frame);
  }, [listVisible]);
  function closeList() {
    const opener = listOpener.current;
    listOpener.current = null;
    setPanel(null);
    requestAnimationFrame(() => {
      if (opener?.isConnected) opener.focus({ preventScroll: true });
      else if (document.activeElement === document.body) directOpener.current?.focus({ preventScroll: true });
    });
  }
  const openKind = (kind: DateKind, fromList: boolean) => setPanel(kindPanel(kind, fromList));
  const closeDetail = () => {
    if (!panel || panel.kind === "list" || panel.kind === "inbox" || !panel.fromList) return closeList();
    returnRow.current = panel.kind === "date" ? panel.dateKind : `policy-${panel.policy.id}`;
    setPanel({ kind: "list" });
  };
  const passportAction = () => {
    if (!panel) return;
    setPanel(null);
    sheets.handleOpenCarSheet("passport", () => {
      restorePassportFocus.current = true;
      setPanel(panel);
    });
  };

  function row(title: string, text: string, icon: string, tint: string, value: ReturnType<typeof expiry>["status"], onOpen: () => void, rowKey?: string) {
    return <button className="r-row" type="button" data-document-row={rowKey} data-passport-return={rowKey === "vehicle-card" ? "" : undefined} onClick={onOpen}><span className={"op-ico tint-" + tint}><Glyph name={icon} /></span><div className="r-main"><div className="r-title">{title}</div>{text && <div className="r-meta">{text}</div>}</div>{status(value)}<Glyph name="chevron-right" className="sm chev" /></button>;
  }
  const dateRow = (kind: DateKind) => {
    const info = deadline(kind);
    return row(kinds[kind].title, info.text, kinds[kind].icon, kinds[kind].tint, info.status, () => openKind(kind, true), kind === "osago" && osago ? `policy-${osago.id}` : kind);
  };

  return <>
    <section className="auto-section mobile-documents" aria-labelledby="mobile-documents-title">
      <h2 className="sr-only" id="mobile-documents-title">{t("Documents.documents")}</h2>
      <div className="deadline-rings">
        {(["osago", "license"] as const).map(kind => {
          const policy = kind === "osago" ? osago : undefined;
          const future = policy && policy.startDate > today;
          const empty = !policy && !dates[kind] && canEdit(kind);
          const icon = future ? "clock" : empty ? "plus" : kinds[kind].icon;
          return <DeadlineRing key={kind} kind={kind} title={kinds[kind].short} icon={icon} info={deadline(kind)}
            expiryKey={policy ? undefined : kind}
            onOpen={opener => { listOpener.current = opener; openKind(kind, false); }} />;
        })}
        {nearest && <DeadlineRing kind="plan" title={nearest.title} icon="doc"
          info={expiry(nearest.dueDate, true)} onOpen={() => forms.openMaintenanceItem(nearest)} />}
        <button type="button" className="deadline-ring" ref={directOpener} data-documents="" aria-haspopup="dialog"
          onClick={event => { listOpener.current = event.currentTarget; setPanel({ kind: "list" }); }}>
          <span className="deadline-action"><Glyph name="checklist" /></span>
          <strong>{t("Documents.documents")}</strong>
        </button>
      </div>
    </section>
    {listVisible && <MobileSheet title={t("Documents.documents")} onClose={closeList} className="mobile-documents-sheet">
      <div ref={list} className="mobile-documents-list">
        <section><h3>{t("Documents.driver")}</h3><div className="r-list mobile-flat-list">{dateRow("license")}</div></section>
        <section><h3>{t("Documents.vehicle")}</h3><div className="r-list mobile-flat-list">
          {dateRow("osago")}
          {recordsWarning}
          {retryPolicies}
          {policiesByExpiry.filter(policy => policy.id !== osago?.id).map(policy => {
            const info = policyInfo(policy);
            return <Fragment key={"policy-" + policy.id}>{row(policyTitle(policy), [policy.company, info.text].filter(Boolean).join(" · "), "shield", "teal", info.status, () => setPanel({ kind: "policy", policy, fromList: true }), `policy-${policy.id}`)}</Fragment>;
          })}
          {documents.map(item => {
            const info = expiry(item.dueDate, true);
            return <Fragment key={"item-" + item.id}>{row(item.title, info.text, "doc", "violet", info.status, () => {
              returnRow.current = "item-" + item.id;
              forms.openMaintenanceItem(item);
            }, "item-" + item.id)}</Fragment>;
          })}
          {row(t("Documents.vehicleCard"), "", "car", "teal", null, passportAction, "vehicle-card")}
        </div></section>
      </div>
    </MobileSheet>}
    <DocumentInboxSheet open={panel?.kind === "inbox"} warrantyId={panel?.kind === "inbox" ? panel.warrantyId : undefined} close={closeList} />
    {panel?.kind === "date" && (panel.dateKind === "osago" && policyStatus || !records.data && recordsStatus
      ? <MobileSheet title={kinds[panel.dateKind].title} className="mobile-documents-sheet" onClose={closeDetail}>
          {panel.dateKind === "osago" && policyStatus && <>
            <p role={passport.isPending ? "status" : "alert"}>{policyStatus}</p>
            {retryPolicies}
          </>}
          {recordsWarning}
        </MobileSheet>
      : <DateEditor key={panel.dateKind} kind={panel.dateKind} date={dates[panel.dateKind] ?? null} canEdit={canEdit(panel.dateKind)}
          onClose={closeDetail} queryStatus={records.data && recordsUnavailable ? recordsWarning : null} />)}
    {panel?.kind === "policy" && policyExpiry && <MobileSheet title={policyTitle(panel.policy)} sub={panel.policy.company} className="mobile-documents-sheet" onClose={closeDetail}
      footer={<button type="button" className="btn-primary wide" data-passport-return="" onClick={passportAction}>{t("Documents.openVehicleCard")}</button>}>
      <div className="mobile-documents-list"><div className="r-list mobile-flat-list">
        {policyStatus && <div role="status">{policyStatus} {retryPolicies}</div>}
        {nextStart && panel.policy.id === osago?.id && <p className="home-note-text">{statuses.gap}. {nextStart}</p>}
        {panel.policy.policyNumber && <div className="r-row"><div className="r-main"><div className="r-title">{t("Documents.policyNumber")}</div><div className="r-meta">{panel.policy.policyNumber}</div></div></div>}
        <div className="r-row"><div className="r-main"><div className="r-title">{policyExpiry.text}</div>{panel.policy.startDate > today && <div className="r-meta">{expiry(panel.policy.endDate, true).text}</div>}{policyExpiry.remaining !== null && policyExpiry.remaining > 0 && <div className="r-meta">{expiryHint("osago", policyExpiry.remaining)}</div>}</div>{status(policyExpiry.status)}</div>
        {panel.policy.notes && <p className="home-note-text">{panel.policy.notes}</p>}
      </div></div>
    </MobileSheet>}
  </>;
}
