import { ChoiceGroup } from "../../ui/ChoiceGroup.tsx";
import { Icon } from "../../ui/Icon.tsx";
import { Sheet } from "../../ui/Sheet.tsx";
import { useDiscardChanges } from "../../ui/useDiscardChanges.tsx";
import { displayCarName } from "../../lib/car-name.ts";
import { ledgerLabel } from "../../lib/money.ts";
import { t } from '../../lib/i18n.ts';
import { useLayoutEffect, useRef, useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import type {
  CarResponse, InstalledPart, PartCandidate, PartCandidateInput, PartInput, PartPosition, ServiceMapLog,
  ServiceZone, Warranty, WorkOrderLine,
} from "@shared/types";
import { getErrorMessage, isConnectionError } from "../../lib/api.ts";
import { useCarScope } from "../../lib/car-scope.ts";
import { formatDateRu, todayIso } from "../../lib/date.ts";
import { generateIdempotencyKey } from "../../lib/draft.ts";
import { useGarageAccess } from "../../lib/garage-access.tsx";
import { formatOdometerKm, kopecksToInputString, parseRublesToKopecks } from "../../lib/money.ts";
import { estimatePartWear, needsPartWearAttention, summarizePartWear } from "../../lib/part-wear.ts";
import { matchesPart, partHistories, partPositionKey, partPositionLabel } from "../../lib/parts.ts";
import { queryKeys, usePartsPlanQuery, usePartsQuery, useServiceMapQuery, useWarrantiesQuery } from "../../lib/queries.ts";
import { zoneIds, zoneNames } from "../../lib/service-map.ts";
import { AttachmentSection } from "../../features/expenses/AttachmentSection.tsx";
import { AutodocLink, ShopLink } from "../ShopLinks.tsx";
import { Warranties } from "../Warranties.tsx";
import { PartFitment } from "./PartFitment.tsx";
import { PartPositionFields } from "./PartPositionFields.tsx";
import { CopySku, PartSummary, type InstallationProps } from "./PartSummary.tsx";
import { PartsPlan } from "./PartsPlan.tsx";

type Editor = { zone: ServiceZone; initial?: InstalledPart; repeat?: boolean; candidate?: PartCandidate };

function positionOf({ zone, name, side, axle }: PartPosition): PartPosition {
  return { zone, name: name.trim(), side, axle };
}

function PositionFields({ position, onChange, busy }: {
  position: PartPosition; onChange: (value: PartPosition) => void; busy?: boolean;
}) {
  return <>
    <label>{t("Parts.system")}
      <select value={position.zone} disabled={busy} onChange={event => onChange({ ...position, zone: event.target.value as ServiceZone })}>
        {zoneIds.map(z => <option key={z} value={z}>{zoneNames[z]}</option>)}
      </select>
    </label>
    <label>{t("Parts.partAndPosition")}
      <input required pattern=".*\S.*" disabled={busy} maxLength={120} value={position.name} placeholder={t("Parts.forExampleCaliper")}
        onChange={event => onChange({ ...position, name: event.target.value })} />
    </label>
    <PartPositionFields value={position} onChange={patch => onChange({ ...position, ...patch })} disabled={busy} />
    <p className="own-note">{t("Parts.useTheSameNameSystemAxleAndSide")}</p>
  </>;
}

type Restock = Pick<PartCandidate, "name" | "sku">;

function NewPosition({ zone, restock, onSelect }: {
  zone: ServiceZone; restock?: Restock; onSelect: (position: PartPosition, sku?: string) => void;
}) {
  const [position, setPosition] = useState<PartPosition>({ zone, name: restock?.name ?? "" });
  const [sku, setSku] = useState(restock?.sku);
  return <form className="own-stack" onSubmit={event => {
    event.preventDefault();
    if (position.name.trim()) onSelect(positionOf(position), sku?.trim());
  }}>
    <h3 tabIndex={-1}>{t("Parts.findPartsForANewPosition")}</h3>
    <PositionFields position={position} onChange={setPosition} />
    {sku !== undefined && <>
      <label>{t("Parts.partNumber")}
        <input maxLength={80} value={sku} onChange={event => setSku(event.target.value)} placeholder={t("Parts.optional")} />
      </label>
      {sku && <div className="own-actions"><AutodocLink sku={sku} /></div>}
    </>}
    <button type="submit" className="own-primary">{t("Parts.findAPart")}</button>
  </form>;
}

export type InstallationEvents = {
  onDirty?: (dirty: boolean) => void;
  onBusy?: (busy: boolean) => void;
};

function PartEditor({ editor, logs, onClose, onDone, onVisit, onDirty, onBusy, inSheet }: InstallationEvents & {
  inSheet: boolean;
  onVisit: (work: WorkOrderLine) => void;
  editor: Editor;
  logs: ServiceMapLog[];
  onClose: () => void;
  onDone: (zone: ServiceZone, id?: string) => void;
}) {
  const { api, key } = useCarScope();
  const client = useQueryClient();
  const { initial, repeat, candidate } = editor;
  const source = initial ?? candidate;
  const editing = initial && !repeat;
  const [id] = useState(() => editing ? initial.id : generateIdempotencyKey());
  const [position, setPosition] = useState<PartPosition>(() => source ? positionOf(source) : { zone: editor.zone, name: "" });
  const { zone, name } = position;
  const [sku, setSku] = useState(source?.sku ?? "");
  const [manufacturer, setManufacturer] = useState(source?.manufacturer ?? "");
  const [price, setPrice] = useState(editing && initial.amountKopecks ? kopecksToInputString(initial.amountKopecks) : "");
  const [url, setUrl] = useState(source?.purchaseUrl ?? "");
  const [work, setWork] = useState(editing ? String(initial.serviceLogId) : logs.length ? "" : "new");
  const [confirm, setConfirm] = useState(false);
  const update = useMutation({
    networkMode: "always",
    mutationFn: (body: PartInput | null) => body ? api.savePart(id, body) : api.deletePart(id),
    onSuccess: async (_, body) => {
      await Promise.all([queryKeys.parts, queryKeys.serviceBook].map(target =>
        client.invalidateQueries({ queryKey: key(target) })));
      onDone(zone, body ? id : undefined);
    },
  });
  const busy = update.isPending;
  const fields = JSON.stringify([position, sku, manufacturer, price, url, work]);
  const [original] = useState(fields);
  const dirty = fields !== original;
  const { requestClose, discardDialog } = useDiscardChanges({ dirty, busy, onClose, telegram: inSheet });
  useLayoutEffect(() => {
    onDirty?.(dirty);
    return () => onDirty?.(false);
  }, [dirty, onDirty]);
  useLayoutEffect(() => {
    onBusy?.(busy);
    return () => onBusy?.(false);
  }, [busy, onBusy]);
  const amountKopecks = parseRublesToKopecks(price);
  const invalidPrice = price.trim() && amountKopecks === null;
  const newWork = work === "new";
  const selectedWork = logs.find(log => log.id === Number(work));
  const title = editing ? t("Parts.editPart") : candidate ? t("Parts.installationFromPlan") : repeat ? t("Parts.nextReplacement") : t("Parts.recordInstallation");
  const form = (
    <form className="own-stack" onSubmit={(event) => {
      event.preventDefault();
      if (busy || confirm || !name.trim() || !work || invalidPrice || !sku.trim()) return;
      const part = { ...positionOf(position), manufacturer: manufacturer.trim(), sku: sku.trim(), amountKopecks, purchaseUrl: url.trim() };
      if (newWork) {
        onVisit({ title: (t("Parts.install") + part.name).slice(0, 120), zones: [zone], parts: [part] });
      } else update.mutate({ ...part, serviceLogId: Number(work) });
    }}>
      {!inSheet && <h3>{title}</h3>}
      <PositionFields position={position} onChange={setPosition} busy={busy} />
      <label>{t("Parts.completedJob")}
        <select required disabled={busy} value={work} onChange={(e) => setWork(e.target.value)}>
          <option value="">{t("Parts.chooseAJob")}</option>
          {!editing && <option value="new">{t("Parts.addToAWorkshopVisit")}</option>}
          {logs.map(log => <option key={log.id} value={log.id}>
            {formatDateRu(log.doneDate, 0)} · {log.title}{log.odometerKm !== null ? " · " + formatOdometerKm(log.odometerKm) : ""}
          </option>)}
        </select>
      </label>
      {selectedWork && <p className="own-note">{selectedWork.title} · {formatDateRu(selectedWork.doneDate, 0)} · {
        selectedWork.odometerKm === null ? t("Parts.mileageUnknown") : formatOdometerKm(selectedWork.odometerKm)
      }</p>}
      <label>{t("Parts.manufacturer")}
        <input disabled={busy} maxLength={80} value={manufacturer} placeholder={t("Parts.optional")} onChange={event => {
          if (!editing && url === source?.purchaseUrl && event.target.value !== source.manufacturer) setUrl("");
          setManufacturer(event.target.value);
        }} />
      </label>
      <label>{t("Parts.partNumber")}
        <input required pattern=".*\S.*" disabled={busy} maxLength={80} value={sku} placeholder={t("Parts.partCode")} onChange={(e) => {
          if (!editing && url === source?.purchaseUrl && e.target.value !== source.sku) setUrl("");
          setSku(e.target.value);
        }} />
      </label>
      <label>{ledgerLabel(t("Parts.partPrice"))}
        <input disabled={busy} inputMode="decimal" value={price} placeholder={t("Parts.optional")} onChange={(e) => setPrice(e.target.value)} />
      </label>
      {invalidPrice && <p className="own-error">{t("Parts.enterAnAmountGreaterThanZeroWithUp")}</p>}
      <p className="own-note">{newWork ? t("Parts.chooseAPaymentForTheVisitThePart") : t("Parts.thePriceIsSavedForComparisonWithoutCreating")}</p>
      <label>{t("Parts.productLink")}
        <input type="url" disabled={busy} maxLength={2048} value={url} placeholder="https://" onChange={(e) => setUrl(e.target.value)} />
      </label>
      {update.isError && <p className="own-error" role="alert">{getErrorMessage(update.error)}</p>}
      {confirm && <p>{t("Parts.deleteThisInstallationTheJobExpensesAndDocuments")}</p>}
      <div className="own-actions">
        {confirm ? (
          <button type="button" className="own-danger" disabled={busy} onClick={() => update.mutate(null)}>{t("Parts.yesDelete")}</button>
        ) : (
          <button type="submit" className="own-primary" disabled={busy}>{newWork ? t("Parts.continueToVisit") : t("Parts.savePart")}</button>
        )}
        <button type="button" disabled={busy} onClick={() => confirm ? setConfirm(false) : requestClose()}>{t("Parts.cancel")}</button>
        {editing && !confirm && <button type="button" disabled={busy} className="own-danger" onClick={() => setConfirm(true)}>{t("Parts.deleteInstallation")}</button>}
      </div>
      {discardDialog}
    </form>
  );
  if (!inSheet) return form;
  return <Sheet open title={title} onClose={requestClose} formLayout dismissDisabled={busy}
    leftAction={<button type="button" className="sheet-nav-btn left" disabled={busy} onClick={requestClose}>{t("DraggableSheet.close")}</button>}>
    <div className="ownership">{form}</div>
  </Sheet>;
}

function Installation({ warranties, onEdit, ...summary }: InstallationProps & {
  warranties: Warranty[]; onEdit: (editor: Editor) => void;
}) {
  const { part, log, previous } = summary;
  const { api } = useCarScope();
  const { manageCar } = useGarageAccess();
  const [open, setOpen] = useState(false);
  const expense = log?.receipt?.expenseId ?? part.expenseId;
  const coverage = warranties.filter(w => "expenseId" in w ? w.expenseId === expense : w.serviceLogId === part.serviceLogId);
  return (
    <div className="own-stack">
      <PartSummary {...summary} />
      {coverage.map(w => <p key={w.id} className="own-note">
        {t("Parts.warrantyFor")}{w.title}{t("Parts.until")} {formatDateRu(w.endDate, 0)}{w.endKm !== null && t("Parts.or") + formatOdometerKm(w.endKm)}{w.expired && t("Parts.expired")}
      </p>)}
      <div className="own-actions">
        <ShopLink href={part.purchaseUrl}>{t("Parts.buyAgain")}</ShopLink>
        <AutodocLink sku={part.sku} brand={part.manufacturer} />
        <CopySku sku={part.sku} />
        <button type="button" aria-expanded={open} onClick={() => setOpen(!open)}>{t("Parts.warrantiesAndFiles")}</button>
        {manageCar && <>
          <button type="button" data-parts-origin={`edit-${part.id}`} onClick={() => onEdit({ zone: part.zone, initial: part })}>{t("Parts.edit")}</button>
          {!previous && <button type="button" data-parts-origin={`repeat-${part.id}`} onClick={() => onEdit({ zone: part.zone, initial: part, repeat: true })}>{t("Parts.nextReplacement")}</button>}
        </>}
      </div>
      {open && <>
        <Warranties source={{ target: { serviceLogId: part.serviceLogId }, title: part.name, date: part.doneDate, km: part.odometerKm }} />
        <AttachmentSection target={{ serviceLogId: part.serviceLogId }} label={t("Parts.jobPhotosAndReceipts")} />
        {expense !== null && <AttachmentSection target={{ expenseId: expense }} label={t("Parts.receiptsForLinkedExpense")} />}
        {log?.sharedAttachmentId && <a href={api.attachmentDownloadUrl(log.sharedAttachmentId)} download>{t("Parts.downloadSharedReceipt")}</a>}
      </>}
    </div>
  );
}

type View = "history" | "plan" | "new" | "restock" | { position: PartPosition; sku?: string };
type PlanChange = { remove: string } | { add: PartCandidateInput };

export function Parts({ car, zone, restock, focusPartId, onVisit, onOpenServiceLog, standalone = false, editInSheet = false, onDirty, onBusy }: InstallationEvents & {
  car: CarResponse; zone?: ServiceZone; focusPartId?: string; standalone?: boolean; editInSheet?: boolean;
  restock?: Restock;
  onVisit: (work: WorkOrderLine) => void; onOpenServiceLog: (log: ServiceMapLog) => void;
}) {
  const { manageCar, editor: familyEditor } = useGarageAccess();
  const { api, key } = useCarScope();
  const client = useQueryClient();
  const parts = usePartsQuery();
  const map = useServiceMapQuery();
  const warranties = useWarrantiesQuery();
  const [filter, setFilter] = useState<ServiceZone | "">(zone ?? "");
  const [editor, setEditor] = useState<Editor | null>(null);
  const [view, setView] = useState<View>(restock ? "restock" : "history");
  const [search, setSearch] = useState("");
  const [attentionOnly, setAttentionOnly] = useState(false);
  const [notice, setNotice] = useState("");
  const container = useRef<HTMLDivElement>(null);
  const previous = useRef({ view, editor });
  const origin = useRef<string | undefined>(undefined);
  const focusApplied = useRef(false);
  const queryKey = key(queryKeys.partsPlan);
  const plan = usePartsPlanQuery(!familyEditor);
  const updatePlan = useMutation({
    networkMode: "always", gcTime: 0,
    mutationFn: (change: PlanChange) => "add" in change
      ? api.savePartCandidate(generateIdempotencyKey(), change.add)
      : api.deletePartCandidate(change.remove),
    onSuccess: async (_, change) => {
      // The first GET may still be in flight when saving directly from history.
      await client.cancelQueries({ queryKey });
      await client.invalidateQueries({ queryKey });
      setView("plan");
      setNotice("add" in change ? t("Parts.partAddedToPurchasePlan") : t("Parts.partRemovedFromPurchasePlan"));
    },
  });
  useLayoutEffect(() => {
    const root = container.current;
    if (!root || updatePlan.isPending || (previous.current.view === view && previous.current.editor === editor)) return;
    previous.current = { view, editor };
    if (editor && editInSheet) return;
    if (!editor && (view === "plan" || view === "history")) {
      const opener = origin.current && root.querySelector<HTMLButtonElement>(`[data-parts-origin="${CSS.escape(origin.current)}"]`);
      origin.current = undefined;
      if (opener) {
        const details = opener.closest("details");
        if (details) details.open = true;
        opener.focus();
      } else if (!root.contains(document.activeElement)) {
        root.querySelector<HTMLElement>('.own-switch [aria-pressed="true"], select')?.focus();
      }
      return;
    }
    const heading = root.querySelector("h3");
    if (heading) {
      heading.tabIndex = -1;
      heading.focus({ preventScroll: true });
      heading.scrollIntoView({ block: "nearest" });
    }
  }, [view, editor, editInSheet, updatePlan.isPending]);

  useLayoutEffect(() => {
    if (focusApplied.current || !focusPartId || !parts.data) return;
    const target = parts.data.items.find(part => part.id === focusPartId);
    if (!target) return;
    focusApplied.current = true;
    setFilter(target.zone);
    setSearch(target.sku || target.name);
    setAttentionOnly(false);
    setView("history");
  }, [focusPartId, parts.data]);

  const query = [parts, map].find(q => q.isError && (!q.data || !isConnectionError(q.error)));
  if (query && !editor) return <p className="own-error" role="alert">{getErrorMessage(query.error)} <button type="button" onClick={() => void query.refetch()}>{t("Parts.retry")}</button></p>;
  if (!parts.data || !map.data) return <p role="status">{parts.isPaused || map.isPaused
    ? t("App.waitingForConnection") : t("Parts.loadingReplacementHistory")}</p>;
  const logs = map.data.logs.filter(log => log.kind !== "document");
  const byID = new Map(logs.map(log => [log.id, log]));
  const histories = partHistories(parts.data.items, car.odometerKm, car.odometerUpdatedAt);
  const today = todayIso();
  const needle = search.trim().toLowerCase();
  const matches = (part: InstalledPart) => partPositionLabel(part).toLowerCase().includes(needle)
    || matchesPart(part, needle, "") || matchesPart(part, "", needle);
  const scopedHistories = histories.filter(({ current, previous }) =>
    (!filter || current.zone === filter) && (matches(current) || previous.some(row => matches(row.part))));
  const { attentionCount } = summarizePartWear(scopedHistories, today);
  const attentionActive = attentionOnly && attentionCount > 0;
  const entries = attentionActive
    ? scopedHistories.filter(({ current, distanceKm }) => needsPartWearAttention(estimatePartWear(current, distanceKm, today).status))
    : scopedHistories;
  const edit = (value: Editor) => { setNotice(""); setEditor(value); };
  const shared = { warranties: warranties.data?.items ?? [], onEdit: edit, onOpenServiceLog };
  const busy = updatePlan.isPending;
  const saved = familyEditor ? [] : plan.data?.items ?? [];
  function navigate(next: View) {
    updatePlan.reset();
    setNotice("");
    setView(next);
  }
  const select = (item: PartPosition, sku?: string) => navigate({ position: positionOf(item), sku });

  return <div ref={container} className="parts-view own-stack [&_select]:text-ellipsis"
    onClickCapture={event => {
      const button = event.target instanceof Element && event.target.closest<HTMLButtonElement>("[data-parts-origin]");
      if (button) origin.current = button.dataset.partsOrigin;
    }}>
    {manageCar && editor && <PartEditor inSheet={editInSheet} onDirty={onDirty} onBusy={onBusy} onVisit={onVisit} editor={editor} logs={logs} onClose={() => setEditor(null)}
      onDone={(z, id) => {
        setEditor(null);
        navigate("history");
        setFilter(z);
        setSearch("");
        setAttentionOnly(false);
        setNotice(id ? t("Parts.partSaved") : t("Parts.installationDeleted"));
      }} />}
    {(!manageCar || !editor || editInSheet) && <>
      {!standalone && typeof view === "string" && <strong>{displayCarName(car.name)}</strong>}
      {view === "history" || view === "plan" ? !familyEditor && (
        <ChoiceGroup className="own-switch flex flex-wrap" label={t("Parts.carParts")} disabled={busy}
          choices={["history", "plan"]} value={view} onChange={navigate}>
          {item => item === "history" ? t("Parts.history") : <>{t("Parts.purchasePlan")}{saved.length > 0 && " · " + saved.length}</>}
        </ChoiceGroup>
      ) : <div className="own-row">
        <button type="button" disabled={busy} onClick={() => navigate("history")}><Icon name="back" size={16} /> {t("Parts.backToPositions")}</button>
        {!familyEditor && <button type="button" disabled={busy} onClick={() => navigate("plan")}>{t("Parts.purchasePlan")}</button>}
      </div>}
      {notice && <p className="own-note" role="status">{notice}</p>}
      {!familyEditor && plan.isError && <p className="own-error" role="alert">{t("Parts.purchasePlanUnavailable")}{" "}
        <button type="button" onClick={() => void plan.refetch()}>{t("Parts.retry")}</button>
      </p>}
      {updatePlan.isError && <p className="own-error" role="alert">{getErrorMessage(updatePlan.error)}</p>}
      {view === "plan" && !familyEditor && (plan.isPending ? <p role="status">{plan.isPaused ? t("App.waitingForConnection") : t("Parts.loadingPurchasePlan")}</p> : plan.data &&
        <PartsPlan standalone={standalone} items={saved} busy={busy} onSelect={select} onNew={() => navigate("new")}
          onInstall={candidate => edit({ zone: candidate.zone, candidate })}
          onRemove={manageCar ? remove => updatePlan.mutate({ remove }) : undefined} />)}
      {(view === "new" || view === "restock") && <NewPosition zone={filter || "engine"}
        restock={view === "restock" ? restock : undefined} onSelect={select} />}
      {typeof view === "object" && <PartFitment car={car} position={view.position} initialSku={view.sku} logs={byID}
        history={histories.find(item => partPositionKey(item.current) === partPositionKey(view.position))}
        onOpenServiceLog={onOpenServiceLog} busy={busy} saved={saved}
        onSave={manageCar ? add => updatePlan.mutate({ add }) : undefined} />}
      {view === "history" && <>
        <label>{t("Parts.carSystem")}
          <select value={filter} onChange={(e) => setFilter(e.target.value as ServiceZone | "")}>
            <option value="">{t("Parts.allSystems")}</option>
            {zoneIds.map(z => <option key={z} value={z}>{zoneNames[z]}</option>)}
          </select>
        </label>
        {parts.data.items.length > 0 && <input type="search" aria-label={t("Parts.searchParts")}
          placeholder={t("Parts.namePartNumberOrBrand")} value={search} onChange={(e) => setSearch(e.target.value)} />}
        {attentionCount > 0 && <div className="own-switch flex flex-wrap">
          <button type="button" aria-pressed={attentionActive} onClick={() => setAttentionOnly(!attentionActive)}>
            {t("Parts.needsAttention")} {attentionCount}
          </button>
        </div>}
        <div className="own-actions">
          <button type="button" data-parts-origin="new" className="own-primary" onClick={() => navigate("new")}>{manageCar ? t("Parts.planAPurchase") : t("Parts.findAPart")}</button>
          {manageCar && <button type="button" data-parts-origin="record" onClick={() => edit({ zone: filter || "engine" })}>{t("Parts.recordInstallation")}</button>}
        </div>
        {warranties.isError && <p className="own-error" role="alert">{t("Parts.warrantiesUnavailable")} <button type="button" onClick={() => void warranties.refetch()}>{t("Parts.retry")}</button></p>}
        {!entries.length && <p className="own-note">{needle || attentionActive ? t("Parts.noMatches") : t("Parts.onlyInstalledPartsAppearInHistory")}</p>}
        {entries.map(({ current, distanceKm, previous }) => (
          <article className="own-card own-stack" key={current.id} data-part-id={current.id} data-focused={current.id === focusPartId ? "" : undefined}>
            <header>
              <p className="own-note">{zoneNames[current.zone]}</p>
              <h3>{partPositionLabel(current)}</h3>
            </header>
            <button type="button" data-parts-origin={`select-${current.id}`} className="own-primary" onClick={() => select(current)}>{t("Parts.findAPart")}</button>
            <Installation {...shared} part={current} log={byID.get(current.serviceLogId)} distanceKm={distanceKm} />
            {previous.length > 0 && (
              <details open={!!needle && !matches(current)}>
                <summary>{t("Parts.previousInstallations")} {previous.length}</summary>
                <div className="own-stack">
                  {previous.map(row => <Installation key={row.part.id} {...shared} {...row} previous log={byID.get(row.part.serviceLogId)} />)}
                </div>
              </details>
            )}
          </article>
        ))}
      </>}
    </>}
  </div>;
}
