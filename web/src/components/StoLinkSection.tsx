import { t } from "../lib/i18n.ts";
import { zoneNames } from "../lib/service-map.ts";
import { useLayoutEffect, useRef, useState } from "react";
import { LinkRevokeButton } from "./LinkRevokeButton.tsx";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { StoLink } from "@shared/types";
import { getErrorMessage } from "../lib/api.ts";
import { useCarScope } from "../lib/car-scope.ts";
import { formatDateRu, todayIso } from "../lib/date.ts";
import { useGarageAccess } from "../lib/garage-access.tsx";
import { LOG_LABELS } from "../lib/maintenance-format.ts";
import { buildMasterBrief } from "../lib/master-brief.ts";
import { formatOdometerKm } from "../lib/money.ts";
import { partPositionLabel } from "../lib/parts.ts";
import { carOptions, queryKeys, usePartsPlanQuery, useRetrofitProjectsQuery, useServiceMapQuery, useSymptomsQuery } from "../lib/queries.ts";
import { findRecurrences } from "../lib/recurrence.ts";
import { retrofitStatuses } from "../lib/retrofits.ts";
import { shareLink } from "../lib/share-link.ts";
import { Icon } from "../ui/Icon.tsx";
import { CopyField, formatTokenDate } from "./TokenControls.tsx";

type Selection = {
  symptomIds: Set<number>;
  repairIds: Set<number>;
  retrofitIds: Set<number>;
  partIds: Set<string>;
};

type ToggleID<K extends keyof Selection> = Selection[K] extends Set<infer V> ? V : never;

const emptySelection: Selection = {
  symptomIds: new Set(),
  repairIds: new Set(),
  retrofitIds: new Set(),
  partIds: new Set(),
};

function symptomMediaLabel(contentType?: string) {
  if (!contentType) return "";
  if (contentType.startsWith("image/")) return t("StoLinkSection.photo");
  if (contentType.startsWith("video/")) return t("StoLinkSection.video");
  return t("StoLinkSection.audio");
}

function CheckGroup<T>({
  title, hint, options, onToggle,
}: {
  title: string;
  hint: string;
  options: { id: T; checked: boolean; title: string; meta: string }[];
  onToggle: (id: T) => void;
}) {
  return (
    <fieldset className="sto-link-group grid gap-1 min-w-0">
      <legend>{title}</legend>
      <p className="service-book-screen-note">{hint}</p>
      {options.length ? (
        <div className="sto-link-options grid gap-1">
          {options.map(option => (
            <label className="sto-link-option flex items-start gap-2.5 min-w-0" key={String(option.id)}>
              <input type="checkbox" checked={option.checked} onChange={() => onToggle(option.id)} />
              <span>
                <strong>{option.title}</strong>
                <small>{option.meta}</small>
              </span>
            </label>
          ))}
        </div>
      ) : <p className="service-book-screen-note">{t("StoLinkSection.nothingToSelectYet")}</p>}
    </fieldset>
  );
}

function StoLinkBuilder({
  active, busy, onCancel, onCreated,
}: {
  active: boolean;
  busy: boolean;
  onCancel: () => void;
  onCreated: (link: StoLink) => void;
}) {
  const { api } = useCarScope();
  const symptoms = useSymptomsQuery();
  const map = useServiceMapQuery();
  const retrofits = useRetrofitProjectsQuery();
  const parts = usePartsPlanQuery(true);
  const [selection, setSelection] = useState<Selection>(emptySelection);
  const [expiresInDays, setExpiresInDays] = useState(7);
  const create = useMutation({
    mutationFn: () => api.createStoLink({
      symptomIds: [...selection.symptomIds],
      repairIds: [...selection.repairIds],
      retrofitIds: [...selection.retrofitIds],
      partIds: [...selection.partIds],
      expiresInDays,
    }),
    gcTime: 0, networkMode: "always",
    onSuccess: onCreated,
  });

  const queries = [symptoms, map, retrofits, parts];
  const failed = queries.filter(query => query.isError);
  if (failed.length) {
    return (
      <div className="sto-link-builder grid gap-3 min-w-0" role="alert">
        <p>{t("StoLinkSection.couldNotLoadRecordsForTheSelection")}{getErrorMessage(failed[0]!.error)}</p>
        <button type="button" className="service-book-btn" onClick={() => failed.forEach(query => void query.refetch())}>
          {t("StoLinkSection.retry")}
        </button>
        <button type="button" className="service-book-btn" onClick={onCancel}>{t("StoLinkSection.cancel")}</button>
      </div>
    );
  }
  if (!symptoms.data || !map.data || !retrofits.data || !parts.data) {
    return <p role="status" className="service-book-screen-note">{t("StoLinkSection.loadingRecordsForTheSelection")}</p>;
  }

  function toggleSet<T>(set: Set<T>, id: T) {
    const next = new Set(set);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    return next;
  }
  function toggle<K extends keyof Selection>(field: K, id: ToggleID<K>) {
    setSelection(current => ({ ...current, [field]: toggleSet(current[field] as Set<ToggleID<K>>, id) }));
    create.reset();
  }
  const total = selection.symptomIds.size + selection.repairIds.size + selection.retrofitIds.size + selection.partIds.size;
  const year = Number(todayIso().slice(0, 4));
  const logs = map.data.logs.filter(log => log.kind !== "document");

  return (
    <div className="sto-link-builder grid gap-3 min-w-0">
      <p className="service-book-screen-note">
        {t("R5Book.workshopScope")}
        {active && t("StoLinkSection.theNewLinkWillReplaceTheActiveOne")}
      </p>
      <CheckGroup
        title={t("StoLinkSection.symptoms")}
        hint={t("StoLinkSection.chooseSymptomsToShareWithTheMechanicThe")}
        options={symptoms.data.items.map(entry => ({
          id: entry.id,
          checked: selection.symptomIds.has(entry.id),
          title: entry.note,
          meta: [
            formatDateRu(entry.date, year),
            entry.odometerKm == null ? t("StoLinkSection.noOdometerReading") : formatOdometerKm(entry.odometerKm),
            symptomMediaLabel(entry.contentType),
          ].filter(Boolean).join(" · "),
        }))}
        onToggle={id => toggle("symptomIds", id)}
      />
      <CheckGroup
        title={t("StoLinkSection.relatedPastRepairs")}
        hint={t("StoLinkSection.chooseWorkThatCanHelpTheMechanicAvoid")}
        options={logs.map(log => ({
          id: log.id,
          checked: selection.repairIds.has(log.id),
          title: log.title,
          meta: [
            formatDateRu(log.doneDate, year),
            LOG_LABELS[log.kind],
            log.odometerKm == null ? null : formatOdometerKm(log.odometerKm),
          ].filter(Boolean).join(" · "),
        }))}
        onToggle={id => toggle("repairIds", id)}
      />
      <CheckGroup
        title={t("StoLinkSection.modificationsAndRetrofits")}
        hint={t("StoLinkSection.chooseProjectsThatChangeHowTheVehicleIs")}
        options={retrofits.data.items.map(project => ({
          id: project.id,
          checked: selection.retrofitIds.has(project.id),
          title: project.title,
          meta: [
            retrofitStatuses[project.status],
            project.items.length ? t("StoLinkSection.itemsLength", { length: project.items.length }) : null,
          ].filter(Boolean).join(" · "),
        }))}
        onToggle={id => toggle("retrofitIds", id)}
      />
      <CheckGroup
        title={t("StoLinkSection.purchasedParts")}
        hint={t("StoLinkSection.selectPartsFromYourPurchasePlanThatYou")}
        options={parts.data.items.map(item => ({
          id: item.id,
          checked: selection.partIds.has(item.id),
          title: item.name,
          meta: [
            zoneNames[item.zone],
            partPositionLabel(item),
            [item.manufacturer, item.sku].filter(Boolean).join(" · "),
          ].join(" · "),
        }))}
        onToggle={id => toggle("partIds", id)}
      />
      <div className="sto-link-expiry flex flex-wrap">
        <label>
          {t("StoLinkSection.expiresAfter")}
          <select value={expiresInDays} onChange={event => {
            setExpiresInDays(Number(event.target.value));
            create.reset();
          }}>
            <option value={1}>{t("StoLinkSection.1Day")}</option>
            <option value={3}>{t("StoLinkSection.3Days")}</option>
            <option value={7}>{t("StoLinkSection.7Days")}</option>
            <option value={14}>{t("StoLinkSection.14Days")}</option>
            <option value={30}>{t("StoLinkSection.30Days")}</option>
          </select>
        </label>
        <p className="service-book-screen-note">{t("StoLinkSection.theLinkAndMediaWillStopWorkingAfter")}</p>
      </div>
      {create.isError && <p className="service-book-screen-note" role="alert">{getErrorMessage(create.error)}</p>}
      <div className="service-book-toolbar-row flex flex-wrap items-center justify-between gap-2.5 min-w-0">
        <button type="button" className="service-book-btn primary" disabled={!total || create.isPending || busy}
          onClick={() => create.mutate()}>
          <Icon name="upload" size={18} />
          {create.isPending ? t("StoLinkSection.creatingLink") : active ? t("StoLinkSection.replaceMechanicLink") : t("StoLinkSection.createMechanicLink")}
        </button>
        <button type="button" className="service-book-btn" disabled={create.isPending || busy} onClick={onCancel}>{t("StoLinkSection.cancel")}</button>
      </div>
      {!total && <p className="service-book-screen-note">{t("StoLinkSection.selectAtLeastOneRecord")}</p>}
    </div>
  );
}

const briefCopied = t("StoLinkSection.briefCopiedYouCanPasteItIntoWhatsApp");

function MasterBriefAction({ stoUrl, includeParts, disabled }: {
  stoUrl?: string;
  includeParts: boolean;
  disabled?: boolean;
}) {
  const scope = useCarScope();
  const { api, key } = scope;
  const client = useQueryClient();
  const [feedback, setFeedback] = useState("");
  const brief = useMutation({
    networkMode: "always",
    gcTime: 0,
    mutationFn: async () => {
      const [car, passport, symptoms, map, issues, warranties, parts] = await Promise.all([
        client.fetchQuery(carOptions(scope)),
        client.fetchQuery({ queryKey: key(queryKeys.carPassport), queryFn: ({ signal }) => api.getCarPassport(signal) }),
        client.fetchQuery({ queryKey: key(queryKeys.symptoms), queryFn: ({ signal }) => api.getSymptoms(signal) }),
        client.fetchQuery({ queryKey: key(queryKeys.serviceMap), queryFn: ({ signal }) => api.getServiceMap(signal) }),
        client.fetchQuery({ queryKey: key([...queryKeys.issues, "all"]), queryFn: ({ signal }) => api.getIssues("all", signal) }),
        client.fetchQuery({ queryKey: key(queryKeys.warranties), queryFn: ({ signal }) => api.getWarranties(signal) }),
        includeParts
          ? client.fetchQuery({ queryKey: key(queryKeys.partsPlan), queryFn: ({ signal }) => api.getPartsPlan(signal) })
          : { items: [] },
      ]);
      const recentSymptoms = symptoms.items.filter(({ note }) => note.trim())
        .sort((left, right) => right.date.localeCompare(left.date) || right.id - left.id).slice(0, 8);
      const zones = new Map(map.assignments.map((entry) => [`${entry.target}:${entry.id}`, entry.zones]));
      const logs = map.logs.map((log) => ({
        ...log,
        zones: zones.get(`log:${log.id}`),
        expenseId: log.expenseId ?? log.receipt?.expenseId ?? null,
      }));
      const today = todayIso();
      return buildMasterBrief({
        carName: car.name, carSpec: car.spec, vin: passport.vin, plate: passport.plate,
        odometerKm: car.odometerKm > 0 ? car.odometerKm : null,
        symptoms: recentSymptoms,
        recurrences: recentSymptoms.map((symptom) => ({
          symptomNote: symptom.note,
          matches: findRecurrences({
            subject: symptom.note, date: symptom.date, odometerKm: symptom.odometerKm,
            zones: zones.get(`symptom:${symptom.id}`), today, currentOdometerKm: car.odometerKm,
          }, logs, issues.items, warranties.items),
        })),
        parts: parts.items, stoUrl,
      });
    },
  });

  return <div>
    <button type="button" className="service-book-btn" disabled={disabled || brief.isPending}
      onClick={() => { setFeedback(""); brief.mutate(); }}>
      {brief.isPending ? t("StoLinkSection.preparingBrief") : t("StoLinkSection.briefForTheMechanic")}
    </button>
    {brief.isError && <p role="alert" className="service-book-screen-note">{getErrorMessage(brief.error)}</p>}
    {feedback && <p role="status" className="service-book-screen-note">{feedback}</p>}
    {brief.data && !disabled && !brief.isPending && (
      <details open>
        <summary>{t("StoLinkSection.previewBrief")}</summary>
        <CopyField label={t("StoLinkSection.briefText")} value={brief.data} multiline copyLabel={t("StoLinkSection.copyBrief")}
          onFeedback={(message) => setFeedback(message === t("StoLinkSection.copied") ? briefCopied : message)} />
      </details>
    )}
  </div>;
}

export function StoLinkSection({ inMiniApp, isOffline }: { inMiniApp: boolean; isOffline: boolean }) {
  const { api, key } = useCarScope();
  const { manageCar, editor, readOnly } = useGarageAccess();
  const client = useQueryClient();
  const stateKey = key(queryKeys.stoLink);
  const state = useQuery({
    queryKey: stateKey,
    queryFn: ({ signal }) => api.getStoLink(signal),
    enabled: !editor, gcTime: 0, retry: false, networkMode: "always",
  });
  const [builderOpen, setBuilderOpen] = useState(false);
  const heading = useRef<HTMLHeadingElement>(null);
  const builderButton = useRef<HTMLButtonElement>(null);
  const builder = useRef<HTMLHeadingElement>(null);
  const wasEditing = useRef(false);
  useLayoutEffect(() => {
    if (builderOpen) builder.current?.focus();
    else if (wasEditing.current) builderButton.current?.focus();
    wasEditing.current = builderOpen;
  }, [builderOpen]);
  const [createdPath, setCreatedPath] = useState("");
  const [feedback, setFeedback] = useState("");
  const revoke = useMutation({
    mutationFn: api.revokeStoLink,
    gcTime: 0, networkMode: "always",
    onSuccess: () => {
      setCreatedPath("");
      setFeedback(t("StoLinkSection.mechanicAccessRevokedTheOldLinkIsUnavailable"));
      client.setQueryData(stateKey, { active: false });
      requestAnimationFrame(() => (builderButton.current ?? heading.current)?.focus());
    },
    onError: () => void state.refetch(),
  });
  const active = state.data?.active ?? false;
  const expiresAt = state.data?.expiresAt;
  if (editor) {
    return !readOnly && !isOffline
      ? <div className="sto-link-section grid gap-2 min-w-0"><MasterBriefAction includeParts={false} /></div>
      : null;
  }
  if (!state.data && !state.isError) return <p role="status" className="service-book-screen-note">{t("StoLinkSection.checkingMechanicLink")}</p>;
  if (!manageCar && !active) return null;

  function share(path: string) {
    void shareLink(window.location.origin + path, inMiniApp, t("StoLinkSection.mechanicBriefCheckIn"), t("StoLinkSection.mechanicLinkCopied")).then(setFeedback);
  }

  function created(link: StoLink) {
    setBuilderOpen(false);
    setCreatedPath(link.path);
    client.setQueryData(stateKey, { active: true, expiresAt: link.expiresAt });
    share(link.path);
  }

  return (
    <div className="sto-link-section grid gap-2 min-w-0">
      <div className="service-book-toolbar-row flex flex-wrap items-center justify-between gap-2.5 min-w-0">
        <div className="sto-link-heading grid gap-1 min-w-0">
          <h3 ref={heading} tabIndex={-1}>{t("StoLinkSection.mechanicLink")}</h3>
          <p className="service-book-screen-note">
            {t("R5Book.workshopIntro")}
          </p>
          {active && manageCar && <p className="service-book-screen-note">{t("R5Book.newSelection")}</p>}
        </div>
        {manageCar && !builderOpen && (
          <button type="button" ref={builderButton} className="service-book-btn" disabled={isOffline || revoke.isPending}
            onClick={() => { setBuilderOpen(true); setFeedback(""); revoke.reset(); }}>
            {active ? t("R5Book.replaceWorkshop") : t("StoLinkSection.createLink")}
          </button>
        )}
      </div>

      {manageCar && !isOffline && <MasterBriefAction key={createdPath}
        stoUrl={active && createdPath ? window.location.origin + createdPath : undefined}
        includeParts disabled={revoke.isPending || builderOpen} />}

      {state.isError && (
        <p className="service-book-screen-note" role="alert">
          {t("StoLinkSection.couldNotCheckTheMechanicLink")}{getErrorMessage(state.error)}{" "}
          <button type="button" className="section-action" onClick={() => void state.refetch()}>{t("StoLinkSection.retry")}</button>
        </p>
      )}

      {builderOpen && manageCar && <>
        <h4 ref={builder} tabIndex={-1} className="service-book-subheading scroll-mt-4">{t("StoLinkSection.selectionHeading")}</h4>
        <StoLinkBuilder active={active} busy={isOffline || revoke.isPending}
          onCancel={() => setBuilderOpen(false)} onCreated={created} />
      </>}

      {active && !builderOpen && (
        <div className="service-book-link grid gap-2 min-w-0">
          {createdPath ? (
            <CopyField label={t("StoLinkSection.mechanicLink")} value={window.location.origin + createdPath} onFeedback={setFeedback} />
          ) : (
            <p className="service-book-screen-note">
              {t("StoLinkSection.theLinkIsActive")}{expiresAt ? t("StoLinkSection.untilFormatTokenDate", { formatTokenDate: formatTokenDate(expiresAt) }) : ""}{t("StoLinkSection.creatingANewLinkDisablesTheCurrentOne")}
            </p>
          )}
          <div className="service-book-toolbar-row flex flex-wrap items-center justify-between gap-2.5 min-w-0">
            {createdPath && <a className="service-book-btn" href={createdPath} target="_blank" rel="noopener noreferrer">{t("StoLinkSection.openSelection")}</a>}
            <LinkRevokeButton disabled={isOffline || revoke.isPending} prompt={t("StoLinkSection.confirmRevoke")}
              label={revoke.isPending ? t("StoLinkSection.revoking") : t("StoLinkSection.revokeAccess")}
              onConfirm={() => revoke.mutate()} />
          </div>
        </div>
      )}
      {revoke.isError && <p className="service-book-screen-note" role="alert">{getErrorMessage(revoke.error)}</p>}
      {feedback && <p className="service-book-screen-note" role="status">{feedback}</p>}
    </div>
  );
}
